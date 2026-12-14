from __future__ import annotations

import math
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import cv2
import numpy as np

from config import BACKEND_ROOT, DATA_DIR, FFMPEG_BIN
from models import CameraKeyframe, FacecamRect
from services.cancel import CancelCheck, ProcRegistrar, check_cancelled, terminate_process

YUNET_PATH = BACKEND_ROOT / "assets" / "face_detection_yunet_2023mar.onnx"
YUNET_FALLBACK_PATH = DATA_DIR / "models" / "face_detection_yunet_2023mar.onnx"
YUNET_URL = "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"

_YUNET_LOCK = threading.Lock()
_YUNET_DETECTOR: Any = None
_YUNET_SIZE: tuple[int, int] = (0, 0)


def _get_yunet_detector_locked(width: int, height: int):
    """Load OpenCV YuNet ONNX face detector (caller MUST hold _YUNET_LOCK)."""
    global _YUNET_DETECTOR, _YUNET_SIZE
    model_path = YUNET_PATH if YUNET_PATH.exists() else YUNET_FALLBACK_PATH
    if not model_path.exists():
        try:
            import urllib.request

            model_path.parent.mkdir(parents=True, exist_ok=True)
            urllib.request.urlretrieve(YUNET_URL, str(model_path))
        except Exception:
            return None

    if not hasattr(cv2, "FaceDetectorYN"):
        return None

    if _YUNET_DETECTOR is None:
        _YUNET_DETECTOR = cv2.FaceDetectorYN.create(
            str(model_path),
            "",
            (width, height),
            score_threshold=0.58,
            nms_threshold=0.32,
            top_k=12,
        )
        _YUNET_SIZE = (width, height)
    elif _YUNET_SIZE != (width, height):
        _YUNET_DETECTOR.setInputSize((width, height))
        _YUNET_SIZE = (width, height)
    return _YUNET_DETECTOR


@dataclass
class VisionAnalysisResult:
    frames: list[dict[str, Any]]
    motion_bins: np.ndarray
    flash_bins: np.ndarray
    scene_times: list[float]
    motion_curve: list[float]
    detected_facecam: FacecamRect | None
    face_ratio: float


def _detect_faces(bgr: np.ndarray) -> list[tuple[int, int, int, int, tuple[int, int, int, int] | None]]:
    """Return list of (x, y, w, h, mouth_roi_or_none) using OpenCV YuNet (thread-safe)."""
    h, w = bgr.shape[:2]
    with _YUNET_LOCK:
        det = _get_yunet_detector_locked(w, h)
        if det is None:
            return []
        try:
            _, raw_faces = det.detect(bgr)
        except Exception:
            return []
    if raw_faces is None or len(raw_faces) == 0:
        return []

    out: list[tuple[int, int, int, int, tuple[int, int, int, int] | None]] = []
    for row in raw_faces:
        fx = max(0, int(round(float(row[0]))))
        fy = max(0, int(round(float(row[1]))))
        fw = max(8, int(round(float(row[2]))))
        fh = max(8, int(round(float(row[3]))))
        if fx + fw > w:
            fw = max(8, w - fx)
        if fy + fh > h:
            fh = max(8, h - fy)
        # Extract exact mouth ROI from YuNet landmarks [10..13]
        mouth_roi: tuple[int, int, int, int] | None = None
        if len(row) >= 14:
            mr_x, mr_y, ml_x, ml_y = float(row[10]), float(row[11]), float(row[12]), float(row[13])
            pad_x = max(4, int(fw * 0.14))
            pad_y = max(4, int(fh * 0.14))
            mx0 = max(0, int(min(mr_x, ml_x)) - pad_x)
            mx1 = min(w, int(max(mr_x, ml_x)) + pad_x)
            my0 = max(0, int(min(mr_y, ml_y)) - pad_y)
            my1 = min(h, int(max(mr_y, ml_y)) + pad_y)
            if mx1 > mx0 and my1 > my0:
                mouth_roi = (mx0, my0, mx1, my1)
        out.append((fx, fy, fw, fh, mouth_roi))
    return out


def _refine_edge_line(
    grad_map: np.ndarray,
    axis: str,
    search_start: int,
    search_end: int,
    ortho_start: int,
    ortho_end: int,
) -> int | None:
    """Find a strong stationary straight webcam border line along x ('v') or y ('h')."""
    h, w = grad_map.shape[:2]
    if axis == "v":
        s0 = max(1, min(w - 2, search_start))
        s1 = max(s0 + 1, min(w - 1, search_end))
        o0 = max(0, min(h - 2, ortho_start))
        o1 = max(o0 + 4, min(h, ortho_end))
        profile = np.mean(grad_map[o0:o1, s0:s1], axis=0)
    else:
        s0 = max(1, min(h - 2, search_start))
        s1 = max(s0 + 1, min(h - 1, search_end))
        o0 = max(0, min(w - 2, ortho_start))
        o1 = max(o0 + 4, min(w, ortho_end))
        profile = np.mean(grad_map[s0:s1, o0:o1], axis=1)

    if len(profile) < 3:
        return None
    best_rel = int(np.argmax(profile))
    peak = float(profile[best_rel])
    med = float(np.median(profile))
    if peak >= max(16.0, med * 2.15):
        return s0 + best_rel
    return None


def _detect_facecam_from_samples(
    face_observations: list[tuple[float, float, float, float]],
    total_frames: int,
    mean_gx: np.ndarray | None = None,
    mean_gy: np.ndarray | None = None,
) -> FacecamRect | None:
    """Detect a persistent streamer webcam (corner OR side-middle) and snap to stationary box edges."""
    if total_frames < 4 or len(face_observations) < max(3, int(total_frames * 0.18)):
        return None

    # Candidate edge clusters: 4 corners + middle-left / middle-right
    zones: dict[str, list[tuple[float, float, float, float]]] = {
        "tl": [],
        "tr": [],
        "bl": [],
        "br": [],
        "ml": [],
        "mr": [],
    }
    for cx, cy, fw, fh in face_observations:
        if fw > 0.28:
            continue
        if cx <= 0.32 and cy <= 0.40:
            zones["tl"].append((cx, cy, fw, fh))
        elif cx >= 0.68 and cy <= 0.40:
            zones["tr"].append((cx, cy, fw, fh))
        elif cx <= 0.32 and cy >= 0.60:
            zones["bl"].append((cx, cy, fw, fh))
        elif cx >= 0.68 and cy >= 0.60:
            zones["br"].append((cx, cy, fw, fh))
        elif cx <= 0.32:
            zones["ml"].append((cx, cy, fw, fh))
        elif cx >= 0.68:
            zones["mr"].append((cx, cy, fw, fh))

    best_key = max(zones, key=lambda k: len(zones[k]))
    pts = zones[best_key]
    if len(pts) < max(3, int(total_frames * 0.20)):
        return None

    cxs = np.array([p[0] for p in pts])
    cys = np.array([p[1] for p in pts])
    fws = np.array([p[2] for p in pts])
    fhs = np.array([p[3] for p in pts])

    # Verify it stays stationary (webcam box doesn't wander across screen)
    if float(np.std(cxs)) > 0.08 or float(np.std(cys)) > 0.09:
        return None

    med_cx = float(np.median(cxs))
    med_cy = float(np.median(cys))
    med_fw = float(np.median(fws))
    med_fh = float(np.median(fhs))

    # Generous initial box framing full head + shoulders + typical 16:9 webcam overlay
    cam_w = min(0.38, max(0.20, med_fw * 2.65))
    cam_h = min(0.42, max(0.22, med_fh * 2.25))

    x0 = max(0.0, min(1.0 - cam_w, med_cx - cam_w * 0.5))
    y0 = max(0.0, min(1.0 - cam_h, med_cy - cam_h * 0.44))
    x1 = min(1.0, x0 + cam_w)
    y1 = min(1.0, y0 + cam_h)

    # Refine edges against time-averaged stationary webcam border lines when available
    if mean_gx is not None and mean_gy is not None:
        gh, gw = mean_gx.shape[:2]
        face_l = int((med_cx - med_fw * 0.65) * gw)
        face_r = int((med_cx + med_fw * 0.65) * gw)
        face_t = int((med_cy - med_fh * 0.65) * gh)
        face_b = int((med_cy + med_fh * 0.65) * gh)

        oy0 = max(0, int(y0 * gh))
        oy1 = min(gh, int(y1 * gh))
        ox0 = max(0, int(x0 * gw))
        ox1 = min(gw, int(x1 * gw))

        is_left = best_key in ("tl", "bl", "ml")
        if is_left:
            found_r = _refine_edge_line(mean_gx, "v", face_r + 2, int(min(0.48, med_cx + 0.28) * gw), oy0, oy1)
            if found_r is not None:
                x1 = found_r / float(gw)
            found_l = _refine_edge_line(mean_gx, "v", 1, max(2, face_l - 2), oy0, oy1)
            if found_l is not None and (found_l / float(gw)) > 0.02:
                x0 = found_l / float(gw)
        else:
            found_l = _refine_edge_line(mean_gx, "v", int(max(0.52, med_cx - 0.28) * gw), face_l - 2, oy0, oy1)
            if found_l is not None:
                x0 = found_l / float(gw)
            found_r = _refine_edge_line(mean_gx, "v", min(gw - 2, face_r + 2), gw - 1, oy0, oy1)
            if found_r is not None and (found_r / float(gw)) < 0.98:
                x1 = found_r / float(gw)

        ox0 = max(0, int(x0 * gw))
        ox1 = min(gw, int(x1 * gw))
        found_t = _refine_edge_line(mean_gy, "h", int(max(0.0, med_cy - 0.26) * gh), max(2, face_t - 2), ox0, ox1)
        if found_t is not None and (found_t / float(gh)) > 0.02:
            y0 = found_t / float(gh)
        found_b = _refine_edge_line(mean_gy, "h", min(gh - 2, face_b + 2), int(min(1.0, med_cy + 0.28) * gh), ox0, ox1)
        if found_b is not None and (found_b / float(gh)) < 0.98:
            y1 = found_b / float(gh)

    if x0 < 0.03:
        x0 = 0.0
    if x1 > 0.97:
        x1 = 1.0
    if y0 < 0.03:
        y0 = 0.0
    if y1 > 0.97:
        y1 = 1.0

    cam_w = max(0.14, min(0.48, x1 - x0))
    cam_h = max(0.14, min(0.50, y1 - y0))
    x0 = max(0.0, min(1.0 - cam_w, x0))
    y0 = max(0.0, min(1.0 - cam_h, y0))

    return FacecamRect(
        x=round(x0, 3),
        y=round(y0, 3),
        w=round(cam_w, 3),
        h=round(cam_h, 3),
    )


def analyze_video_vision(
    video_path: str | Path,
    src_w: int,
    src_h: int,
    duration: float,
    progress_cb: Callable[[float, str], None] | None = None,
    cancel_check: CancelCheck | None = None,
    register_proc: ProcRegistrar | None = None,
) -> VisionAnalysisResult:
    """Single-pass fast local CV analysis: face tracking, motion/action peaks, flashes, scenes, facecam."""
    check_cancelled(cancel_check)
    bin_sec = 0.5
    num_bins = max(1, int(math.ceil(duration / bin_sec)))
    sample_fps = 2.0 if duration <= 1200 else 1.0

    # Target downscaled analysis size (even height)
    an_w = 384
    an_h = max(64, int(round(an_w * (src_h / max(1, src_w)) / 2.0)) * 2)
    frame_bytes = an_w * an_h * 3

    cmd = [
        FFMPEG_BIN,
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(video_path),
        "-an",
        "-vf",
        f"fps={sample_fps},scale={an_w}:{an_h}:flags=fast_bilinear",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "pipe:1",
    ]

    if progress_cb:
        progress_cb(5.0, "Анализ картинки: лица, движение и экшен на экране…")

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert proc.stdout is not None
    if register_proc:
        register_proc(proc)

    frames: list[dict[str, Any]] = []
    motion_bins = np.zeros(num_bins, dtype=np.float32)
    flash_bins = np.zeros(num_bins, dtype=np.float32)
    bin_counts = np.zeros(num_bins, dtype=np.float32)
    scene_times: list[float] = []
    face_observations: list[tuple[float, float, float, float]] = []

    prev_gray: np.ndarray | None = None
    prev_hist: np.ndarray | None = None
    prev_mean_lum: float = 0.0
    last_focus_x: float = 0.5
    last_focus_y: float = 0.45
    last_face_t: float = -10.0
    active_speaker_x: float | None = None
    face_frames_count = 0

    expected_frames = max(1, int(duration * sample_fps))
    idx = 0
    grad_stride = max(1, expected_frames // 55)
    acc_gx = np.zeros((an_h, an_w), dtype=np.float32)
    acc_gy = np.zeros((an_h, an_w), dtype=np.float32)
    grad_count = 0

    # Precompute coordinate grids for fast motion centroid
    xs_grid = np.linspace(0.0, 1.0, an_w, dtype=np.float32)[None, :]
    ys_grid = np.linspace(0.0, 1.0, an_h, dtype=np.float32)[:, None]

    try:
        while True:
            check_cancelled(cancel_check)
            raw = proc.stdout.read(frame_bytes)
            if len(raw) < frame_bytes:
                break

            t_sec = round(idx / sample_fps, 3)
            bgr = np.frombuffer(raw, dtype=np.uint8).reshape((an_h, an_w, 3))
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            if idx % grad_stride == 0 and grad_count < 60:
                acc_gx += np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
                acc_gy += np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
                grad_count += 1
            hist = cv2.calcHist([gray], [0], None, [32], [0, 256])
            cv2.normalize(hist, hist)
            mean_lum = float(np.mean(gray))

            motion_score = 0.0
            flash_score = 0.0
            motion_cx = 0.5
            motion_cy = 0.5
            motion_box: list[float] | None = None
            has_motion = False
            diff: np.ndarray | None = None

            if prev_gray is not None and prev_hist is not None:
                diff = cv2.absdiff(gray, prev_gray)
                mean_diff = float(np.mean(diff))
                high_mask = diff > 22
                high_frac = float(np.mean(high_mask))

                # Motion intensity [0..1] (sensitive to both local action & full-screen action)
                motion_score = min(1.0, (mean_diff / 22.0) * 0.50 + (high_frac / 0.22) * 0.50)

                # Flash / dramatic brightness or frame impact spike [0..1]
                lum_jump = abs(mean_lum - prev_mean_lum) / 42.0
                hist_corr = float(cv2.compareHist(prev_hist, hist, cv2.HISTCMP_CORREL))
                cut_strength = max(0.0, 1.0 - max(0.0, hist_corr))
                flash_score = min(1.0, lum_jump * 0.65 + cut_strength * 0.65)

                if cut_strength > 0.32 or (high_frac > 0.55 and mean_diff > 32.0):
                    if not scene_times or (t_sec - scene_times[-1]) >= 0.8:
                        scene_times.append(t_sec)

                # Motion center of mass + bounding box around active region
                if high_frac > 0.005:
                    weights = np.where(high_mask, diff.astype(np.float32), 0.0)
                    w_sum = float(np.sum(weights))
                    if w_sum > 200.0:
                        has_motion = True
                        motion_cx = float(np.sum(weights * xs_grid) / w_sum)
                        motion_cy = float(np.sum(weights * ys_grid) / w_sum)
                        ys_m, xs_m = np.nonzero(high_mask)
                        if len(xs_m) >= 12:
                            x0 = float(np.percentile(xs_m, 10)) / an_w
                            x1 = float(np.percentile(xs_m, 90)) / an_w
                            y0 = float(np.percentile(ys_m, 10)) / an_h
                            y1 = float(np.percentile(ys_m, 90)) / an_h
                            bw = max(0.08, min(0.55, x1 - x0))
                            bh = max(0.08, min(0.65, y1 - y0))
                            motion_box = [
                                round(max(0.0, min(1.0 - bw, motion_cx - bw * 0.5)), 4),
                                round(max(0.0, min(1.0 - bh, motion_cy - bh * 0.5)), 4),
                                round(bw, 4),
                                round(bh, 4),
                            ]

            # Face detection & active speaker scoring (YuNet + exact mouth landmarks)
            faces = _detect_faces(bgr)
            chosen_box: list[float] | None = None
            target_kind = "center"
            focus_x = last_focus_x
            focus_y = last_focus_y

            if faces:
                face_frames_count += 1
                best_face = None
                best_face_score = -1.0

                for fx, fy, fw, fh, mouth_roi in faces:
                    n_cx = (fx + fw * 0.5) / an_w
                    n_cy = (fy + fh * 0.5) / an_h
                    n_fw = fw / an_w
                    n_fh = fh / an_h
                    face_observations.append((n_cx, n_cy, n_fw, n_fh))

                    # Exact mouth-landmark motion picks active speaker in multi-person podcasts
                    mouth_act = 0.0
                    if diff is not None:
                        if mouth_roi is not None:
                            mx0, my0, mx1, my1 = mouth_roi
                        else:
                            my0 = min(an_h - 1, fy + int(fh * 0.45))
                            my1 = min(an_h, fy + fh)
                            mx0 = max(0, fx)
                            mx1 = min(an_w, fx + fw)
                        if my1 > my0 and mx1 > mx0:
                            mouth_act = min(1.0, float(np.mean(diff[my0:my1, mx0:mx1])) / 16.0)

                    area_score = min(1.0, (n_fw * n_fh) / 0.05)
                    sticky = 0.14 if (active_speaker_x is not None and abs(n_cx - active_speaker_x) < 0.16) else 0.0
                    fscore = 0.58 * mouth_act + 0.32 * area_score + sticky

                    if fscore > best_face_score:
                        best_face_score = fscore
                        best_face = (fx, fy, fw, fh, n_cx, n_cy, n_fw, n_fh)

                if best_face is not None:
                    _, _, _, _, n_cx, n_cy, n_fw, n_fh = best_face
                    focus_x = n_cx
                    focus_y = n_cy
                    active_speaker_x = n_cx
                    last_face_t = t_sec
                    target_kind = "face"
                    chosen_box = [
                        round(best_face[0] / an_w, 4),
                        round(best_face[1] / an_h, 4),
                        round(n_fw, 4),
                        round(n_fh, 4),
                    ]
            else:
                # No face visible -> track active motion or hold recent face briefly
                if has_motion and (t_sec - last_face_t) > 1.0:
                    focus_x = motion_cx
                    focus_y = motion_cy
                    chosen_box = motion_box
                    target_kind = "motion"
                elif (t_sec - last_face_t) > 3.5:
                    focus_x = last_focus_x * 0.85 + 0.5 * 0.15
                    focus_y = 0.45
                    target_kind = "center"

            last_focus_x = focus_x
            last_focus_y = focus_y

            # Accumulate into 0.5s bins
            b_idx = min(num_bins - 1, max(0, int(t_sec / bin_sec)))
            motion_bins[b_idx] += motion_score
            flash_bins[b_idx] += flash_score
            bin_counts[b_idx] += 1.0

            frames.append(
                {
                    "t": t_sec,
                    "x": round(max(0.0, min(1.0, focus_x)), 4),
                    "y": round(max(0.0, min(1.0, focus_y)), 4),
                    "target": target_kind,
                    "box": chosen_box,
                    "m": round(motion_score, 3),
                }
            )

            prev_gray = gray
            prev_hist = hist
            prev_mean_lum = mean_lum
            idx += 1

            if progress_cb and idx % 16 == 0:
                pct = 8.0 + min(88.0, (idx / expected_frames) * 88.0)
                progress_cb(pct, f"Компьютерное зрение: {int(t_sec)}с / {int(duration)}с")
    finally:
        if register_proc:
            register_proc(None)
        if cancel_check is not None and cancel_check():
            terminate_process(proc)
        try:
            proc.stdout.close()
        except Exception:
            pass
        proc.wait()

    # Average bins
    nonzero = bin_counts > 0
    motion_bins[nonzero] /= bin_counts[nonzero]
    flash_bins[nonzero] /= bin_counts[nonzero]

    # Combine motion + flash into clean normalized timeline curve (360 buckets)
    combined = np.clip(0.72 * motion_bins + 0.28 * flash_bins, 0.0, 1.0)
    p96 = float(np.percentile(combined, 96)) if len(combined) > 5 else float(np.max(combined) if len(combined) else 1.0)
    scale_v = max(p96, 0.25)
    norm_comb = np.clip(combined / scale_v, 0.0, 1.0)

    num_buckets = 360
    if len(norm_comb) <= num_buckets:
        motion_curve = [round(float(v), 3) for v in norm_comb]
    else:
        idxs = np.linspace(0, len(norm_comb), num_buckets + 1, dtype=int)
        motion_curve = [
            round(float(np.max(norm_comb[idxs[i] : max(idxs[i] + 1, idxs[i + 1])])), 3)
            for i in range(num_buckets)
        ]

    mean_gx = (acc_gx / grad_count) if grad_count >= 4 else None
    mean_gy = (acc_gy / grad_count) if grad_count >= 4 else None
    detected_facecam = _detect_facecam_from_samples(face_observations, max(1, idx), mean_gx=mean_gx, mean_gy=mean_gy)
    face_ratio = face_frames_count / max(1, idx)

    if progress_cb:
        cam_note = " · обнаружена веб-камера" if detected_facecam else ""
        progress_cb(100.0, f"Зрение готово ({idx} кадров{cam_note})")

    return VisionAnalysisResult(
        frames=frames,
        motion_bins=motion_bins,
        flash_bins=flash_bins,
        scene_times=scene_times,
        motion_curve=motion_curve,
        detected_facecam=detected_facecam,
        face_ratio=face_ratio,
    )


def _rdp_simplify(points: list[tuple[float, float]], eps: float) -> list[int]:
    """Return indices of key points preserving smooth motion with minimal FFmpeg expression length."""
    if len(points) <= 2:
        return list(range(len(points)))

    t0, x0 = points[0]
    t1, x1 = points[-1]
    dt = max(1e-5, t1 - t0)

    max_err = -1.0
    max_idx = 0
    for i in range(1, len(points) - 1):
        ti, xi = points[i]
        interp = x0 + (x1 - x0) * ((ti - t0) / dt)
        err = abs(xi - interp)
        if err > max_err:
            max_err = err
            max_idx = i

    if max_err > eps:
        left = _rdp_simplify(points[: max_idx + 1], eps)
        right = _rdp_simplify(points[max_idx:], eps)
        return left[:-1] + [max_idx + r for r in right]
    return [0, len(points) - 1]


def build_camera_track(
    vision_frames: list[dict[str, Any]],
    clip_start: float,
    clip_end: float,
    max_keyframes: int = 24,
) -> list[CameraKeyframe]:
    """Convert raw vision samples inside [clip_start, clip_end] into a smooth camera track."""
    clip_dur = max(0.2, clip_end - clip_start)
    sliced = [f for f in vision_frames if clip_start - 0.5 <= float(f.get("t", 0)) <= clip_end + 0.5]
    if not sliced:
        return [
            CameraKeyframe(t=0.0, x=0.5, y=0.45, target="center", box=None),
            CameraKeyframe(t=round(clip_dur, 2), x=0.5, y=0.45, target="center", box=None),
        ]

    # Snap initial neutral frame to first locked target so camera starts on-subject
    if len(sliced) >= 2 and sliced[0].get("target") == "center" and sliced[1].get("target") != "center":
        sliced[0] = {**sliced[0], "x": sliced[1]["x"], "y": sliced[1]["y"], "target": sliced[1]["target"], "box": sliced[1].get("box")}

    # Step 1: Smooth with deadzone + instant director-cut on multi-speaker switch (> 0.24 jump on confident face)
    smoothed: list[dict[str, Any]] = []
    cur_x = float(sliced[0]["x"])
    cur_y = float(sliced[0].get("y", 0.45))

    for f in sliced:
        rel_t = max(0.0, min(clip_dur, float(f["t"]) - clip_start))
        raw_x = float(f["x"])
        raw_y = float(f.get("y", 0.45))
        tgt = str(f.get("target", "center"))
        jump = abs(raw_x - cur_x)

        if tgt == "face" and jump > 0.24:
            cur_x = raw_x
            cur_y = raw_y
        elif jump > 0.025:
            alpha = 0.45 if tgt == "face" else 0.38
            cur_x = cur_x + (raw_x - cur_x) * alpha
            cur_y = cur_y + (raw_y - cur_y) * alpha

        smoothed.append(
            {
                "t": round(rel_t, 2),
                "x": round(max(0.05, min(0.95, cur_x)), 4),
                "y": round(max(0.05, min(0.95, cur_y)), 4),
                "target": tgt,
                "box": f.get("box"),
            }
        )

    # Deduplicate same timestamp
    dedup: list[dict[str, Any]] = []
    for item in smoothed:
        if dedup and abs(dedup[-1]["t"] - item["t"]) < 0.05:
            dedup[-1] = item
        else:
            dedup.append(item)

    if len(dedup) > max_keyframes:
        # Preserve detection HUD boxes while simplifying camera path cleanly
        pts = [(d["t"], d["x"]) for d in dedup]
        eps = 0.014
        keep = _rdp_simplify(pts, eps)
        while len(keep) > max_keyframes and eps < 0.12:
            eps *= 1.35
            keep = _rdp_simplify(pts, eps)
        dedup = [dedup[i] for i in keep]

    # Ensure start=0 and end=clip_dur endpoints exist
    if dedup[0]["t"] > 0.05:
        dedup.insert(0, {**dedup[0], "t": 0.0})
    if dedup[-1]["t"] < clip_dur - 0.05:
        dedup.append({**dedup[-1], "t": round(clip_dur, 2)})

    return [
        CameraKeyframe(
            t=float(d["t"]),
            x=float(d["x"]),
            y=float(d["y"]),
            target=d["target"],
            box=d.get("box"),
        )
        for d in dedup
    ]


def focus_x_to_crop_offset(focus_x: float, src_w: int, src_h: int, target_aspect: float) -> float:
    """Map normalized subject X [0..1] on source frame -> normalized crop offset X [0..1]."""
    src_ar = src_w / max(1.0, float(src_h))
    if src_ar <= target_aspect + 1e-4:
        return 0.5
    vis = target_aspect / src_ar
    denom = max(1e-4, 1.0 - vis)
    offset = (focus_x - vis * 0.5) / denom
    return max(0.0, min(1.0, offset))
