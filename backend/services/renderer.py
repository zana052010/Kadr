from __future__ import annotations

import json
import subprocess
import threading
import uuid
from collections import deque
from pathlib import Path
from typing import Any, Callable

from config import DATA_DIR, FFMPEG_BIN, FFPROBE_BIN, get_capabilities
from models import AspectMode, BannerConfig, BannerInterval, CameraKeyframe, Clip, FacecamRect, SplitCamMode
from services.cancel import CancelCheck, ProcRegistrar, check_cancelled, terminate_process
from services.subtitles import generate_ass_file
from services.vision import focus_x_to_crop_offset


def compute_split_layout(
    out_w: int,
    out_h: int,
    src_w: int,
    src_h: int,
    facecam: FacecamRect,
    split_ratio: float,
    split_cam_mode: SplitCamMode = "auto",
    divider_h: int = 4,
) -> tuple[int, int, float, bool]:
    """Compute exact (cam_h, game_h, eff_ratio, use_fit_backdrop) matching frontend `computeSplitLayout`.

    - 'auto': auto-sizes top pane height to the exact aspect ratio of the cropped webcam (clamped to 18%..56%)
      so 100% of the webcam fits edge-to-edge with zero zoom-crop and zero bars.
    - 'fit': uses manual split_ratio and fits 100% of the webcam over a blurred backdrop (zero crop).
    - 'cover': uses manual split_ratio and center-crops to fill.
    """
    fx = max(0.0, min(0.92, float(facecam.x)))
    fy = max(0.0, min(0.92, float(facecam.y)))
    fw = max(0.08, min(1.0 - fx, float(facecam.w)))
    fh = max(0.08, min(1.0 - fy, float(facecam.h)))

    cam_src_w = max(16.0, float(src_w) * fw)
    cam_src_h = max(16.0, float(src_h) * fh)
    cam_ar = cam_src_w / cam_src_h

    if split_cam_mode == "auto":
        ideal_ratio = (float(out_w) / cam_ar) / max(1.0, float(out_h))
        eff_ratio = max(0.18, min(0.56, ideal_ratio))
    else:
        eff_ratio = max(0.18, min(0.58, float(split_ratio)))

    cam_h = max(64, int(round(out_h * eff_ratio / 2.0)) * 2)
    game_h = max(64, out_h - cam_h - divider_h)
    if cam_h + divider_h + game_h != out_h:
        game_h = out_h - cam_h - divider_h

    pane_ar = float(out_w) / max(1.0, float(cam_h))
    if split_cam_mode == "fit":
        use_fit_backdrop = True
    elif split_cam_mode == "auto":
        # Only need blurred backdrop if ideal ratio hit the [0.18..0.56] clamp
        use_fit_backdrop = abs(pane_ar - cam_ar) / max(cam_ar, 1e-4) > 0.03
    else:
        use_fit_backdrop = False

    return cam_h, game_h, eff_ratio, use_fit_backdrop


def compute_split_game_crop_x(
    crop_offset_x: float,
    facecam: FacecamRect,
    src_w: int,
    src_h: int,
    game_ar: float,
) -> float:
    """Compute gameplay crop offset X that never duplicates the corner webcam by default."""
    src_ar = src_w / max(1.0, float(src_h))
    if src_ar <= game_ar + 1e-4:
        return 0.5
    vis = game_ar / src_ar
    max_left = max(1e-4, 1.0 - vis)
    cx = max(0.0, min(1.0, crop_offset_x))

    # Automatically avoid the webcam corner when using default centered gameplay framing
    if abs(cx - 0.5) < 0.02:
        left = 0.5 * max_left
        right = left + vis
        fc_center = facecam.x + facecam.w * 0.5
        if fc_center < 0.42:
            min_left = min(max_left, facecam.x + facecam.w)
            if left < min_left:
                left = min_left
        elif fc_center > 0.58:
            max_right = max(vis, facecam.x)
            if right > max_right:
                left = max(0.0, max_right - vis)
        return max(0.0, min(1.0, left / max_left))
    return cx


def compute_banner_intervals(banner: BannerConfig, clip_duration: float) -> list[BannerInterval]:
    """Deterministic banner schedule matching frontend `src/lib/schedule.ts`."""
    if not banner.enabled or not banner.banner_id or clip_duration <= 0.4:
        return []

    if banner.mode == "manual":
        out: list[BannerInterval] = []
        for iv in banner.manual_intervals:
            st = max(0.0, min(clip_duration, iv.start))
            en = max(st + 0.2, min(clip_duration, iv.end))
            if en > st + 0.15:
                out.append(BannerInterval(start=round(st, 3), end=round(en, 3)))
        out.sort(key=lambda x: x.start)
        return out

    count = int(banner.appearances)
    if count <= 0:
        return []

    pad_s = min(banner.pad_start, clip_duration * 0.25)
    pad_e = min(banner.pad_end, clip_duration * 0.25)
    usable = clip_duration - pad_s - pad_e
    if usable <= 0.5:
        pad_s, pad_e = 0.0, 0.0
        usable = clip_duration

    dur = banner.duration
    if count * dur > usable * 0.92:
        dur = max(0.5, (usable * 0.85) / count)

    gap = (usable - count * dur) / (count + 1)
    intervals: list[BannerInterval] = []
    for i in range(count):
        st = pad_s + gap * (i + 1) + dur * i
        en = min(clip_duration, st + dur)
        if en > st + 0.15:
            intervals.append(BannerInterval(start=round(st, 3), end=round(en, 3)))
    return intervals


def _target_dimensions(src_w: int, src_h: int, aspect_mode: AspectMode, quality: str) -> tuple[int, int]:
    compact = quality == "compact"
    if aspect_mode in ("9:16_crop", "9:16_blur", "9:16_split"):
        return (720, 1280) if compact else (1080, 1920)
    if aspect_mode == "1:1_crop":
        return (720, 720) if compact else (1080, 1080)

    w, h = src_w, src_h
    if compact and max(w, h) > 1280:
        scale = 1280.0 / max(w, h)
        w = int(round(w * scale))
        h = int(round(h * scale))
    w = max(2, (w // 2) * 2)
    h = max(2, (h // 2) * 2)
    return w, h


def _escape_ffmpeg_filter_path(path: Path) -> str:
    """Two-level escaping for FFmpeg filtergraph + filter option path arguments."""
    s = str(path.resolve()).replace("\\", "/")
    # Level 2 (filter option parser): escape \ : '
    s = s.replace("\\", r"\\").replace(":", r"\:").replace("'", r"\'")
    # Level 1 (filtergraph parser): escape \ ' , ; [ ]
    s = (
        s.replace("\\", r"\\")
        .replace("'", r"\'")
        .replace(",", r"\,")
        .replace(";", r"\;")
        .replace("[", r"\[")
        .replace("]", r"\]")
    )
    return s


def _normalize_hex_color(color: str) -> tuple[str, tuple[float, float, float]]:
    """Parse '#RRGGBB' (or fallback green) into ('0xRRGGBB', (r, g, b) in 0..1)."""
    raw = (color or "").strip().lstrip("#")
    if len(raw) == 3 and all(c in "0123456789abcdefABCDEF" for c in raw):
        raw = "".join(c * 2 for c in raw)
    if len(raw) != 6 or not all(c in "0123456789abcdefABCDEF" for c in raw):
        raw = "00FF00"
    r = int(raw[0:2], 16) / 255.0
    g = int(raw[2:4], 16) / 255.0
    b = int(raw[4:6], 16) / 255.0
    return f"0x{raw.upper()}", (r, g, b)


_CHROMA_COLOR_SPACE_MAP = {
    "bt709": "bt709",
    "bt470bg": "bt601",
    "smpte170m": "bt601",
    "fcc": "fcc",
    "smpte240m": "smpte240m",
    "bt2020nc": "bt2020",
    "bt2020c": "bt2020",
}


def _probe_banner_color_args(banner_path: Path, media_type: str) -> tuple[str | None, str | None]:
    """Match Chromium's YUV->RGB color matrix and range so FFmpeg colorkey sees the same pixels as preview."""
    if media_type != "video":
        return None, None
    try:
        out = subprocess.check_output(
            [
                FFPROBE_BIN,
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_streams",
                "-select_streams",
                "v:0",
                str(banner_path),
            ],
            text=True,
            timeout=5,
        )
        streams = json.loads(out).get("streams", [])
        if not streams:
            return None, None
        st = streams[0]
    except Exception:
        return None, None

    pix_fmt = (st.get("pix_fmt") or "").lower()
    if not pix_fmt.startswith(("yuv", "nv", "p01", "p21", "p41", "uyvy", "yuyv", "vyu")):
        return None, None

    height = int(st.get("height") or 0)
    cs = (st.get("color_space") or "").lower()
    prim = (st.get("color_primaries") or "").lower()
    trc = (st.get("color_transfer") or "").lower()
    rng = (st.get("color_range") or "").lower()

    in_range = "pc" if (rng == "pc" or pix_fmt.startswith("yuvj")) else "tv"

    # Chromium only honors stream colorspace when primaries, transfer, and matrix are all explicit;
    # otherwise it falls back to BT.709 for HD (height >= 720) and BT.601 for SD.
    has_full_vui = all(v and v != "unknown" for v in (cs, prim, trc))
    if has_full_vui and cs in _CHROMA_COLOR_SPACE_MAP:
        in_matrix = _CHROMA_COLOR_SPACE_MAP[cs]
    else:
        in_matrix = "bt709" if height >= 720 else "bt601"

    return in_matrix, in_range


def _build_banner_chroma_filters(banner: BannerConfig) -> list[str]:
    """Return FFmpeg colorkey (+ optional despill) filters for banner background removal."""
    if not banner.chroma_enabled:
        return []
    key_hex, (r, g, b) = _normalize_hex_color(banner.chroma_color)
    sim = max(0.005, min(0.85, float(banner.chroma_similarity)))
    blend = max(0.0, min(0.60, float(banner.chroma_blend)))
    ops = [f"colorkey=color={key_hex}:similarity={sim:.3f}:blend={blend:.3f}"]

    despill = max(0.0, min(1.0, float(banner.chroma_despill)))
    if despill > 0.01:
        if g > max(r, b) + 0.14:
            ops.append(f"despill=type=green:mix=0.5:green=-{despill:.3f}:blue=0")
        elif b > max(r, g) + 0.14:
            ops.append(f"despill=type=blue:mix=0.5:green=0:blue=-{despill:.3f}")
    return ops


def _build_dynamic_crop_x_ratio(
    camera_track: list[CameraKeyframe],
    src_w: int,
    src_h: int,
    target_aspect: float,
    fallback_x: float,
) -> str:
    """Build piecewise-linear FFmpeg expression in [0..1] for smooth per-frame crop panning."""
    if not camera_track:
        return f"{max(0.0, min(1.0, fallback_x)):.4f}"

    pts: list[tuple[float, float]] = []
    for kf in camera_track:
        cx = focus_x_to_crop_offset(kf.x, src_w, src_h, target_aspect)
        if pts and abs(kf.t - pts[-1][0]) < 0.04:
            pts[-1] = (kf.t, cx)
        else:
            pts.append((kf.t, cx))

    if len(pts) == 1:
        return f"{pts[0][1]:.4f}"

    # Check if essentially static (range < 0.015) -> return clean constant
    vals = [p[1] for p in pts]
    if max(vals) - min(vals) < 0.015:
        return f"{sum(vals) / len(vals):.4f}"

    expr = f"{pts[-1][1]:.4f}"
    for i in range(len(pts) - 2, -1, -1):
        t0, x0 = pts[i]
        t1, x1 = pts[i + 1]
        dt = max(0.02, t1 - t0)
        if abs(x1 - x0) < 0.005:
            seg = f"{x0:.4f}"
        else:
            seg = f"({x0:.4f}+({x1 - x0:.4f})*(t-{t0:.3f})/{dt:.3f})"
        expr = f"if(lt(t,{t1:.3f}),{seg},{expr})"

    # Clamp before first point
    if pts[0][0] > 0.02:
        expr = f"if(lt(t,{pts[0][0]:.3f}),{pts[0][1]:.4f},{expr})"
    return f"clip({expr},0,1)"


def _build_slide_y_expr(
    intervals: list[BannerInterval],
    target_y: str,
    offscreen_y: str,
    anim_dur: float,
) -> str:
    """Nested if() expression animating smooth slide-in and slide-out for each banner slot."""
    expr = target_y
    for iv in reversed(intervals):
        s = iv.start
        e = iv.end
        d = min(anim_dur, (e - s) * 0.35)
        if d <= 0.02:
            continue
        p_in = f"((t-{s:.3f})/{d:.3f})"
        ease_in = f"(1-pow(1-{p_in},3))"
        y_in = f"(({offscreen_y})+(({target_y})-({offscreen_y}))*{ease_in})"

        p_out = f"(({e:.3f}-t)/{d:.3f})"
        ease_out = f"(1-pow(1-{p_out},3))"
        y_out = f"(({offscreen_y})+(({target_y})-({offscreen_y}))*{ease_out})"

        expr = (
            f"if(between(t,{s:.3f},{s + d:.3f}),{y_in},"
            f"if(between(t,{e - d:.3f},{e:.3f}),{y_out},{expr}))"
        )
    return expr


def render_clip(
    *,
    video_path: Path,
    src_w: int,
    src_h: int,
    src_fps: float,
    clip: Clip,
    banner_asset: dict[str, Any] | None,
    output_path: Path,
    quality: str = "standard",
    encoder: str = "auto",
    progress_cb: Callable[[float, str], None] | None = None,
    cancel_check: CancelCheck | None = None,
    register_proc: ProcRegistrar | None = None,
) -> Path:
    check_cancelled(cancel_check)
    clip_dur = max(0.2, clip.end - clip.start)
    out_w, out_h = _target_dimensions(src_w, src_h, clip.aspect_mode, quality)
    fps = min(60.0, max(15.0, src_fps or 30.0))

    tmp_dir = DATA_DIR / "tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    ass_path: Path | None = None

    if clip.subtitle_style.enabled and clip.words:
        ass_path = tmp_dir / f"sub_{uuid.uuid4().hex[:10]}.ass"
        generate_ass_file(
            words=clip.words,
            style=clip.subtitle_style,
            clip_start=clip.start,
            clip_end=clip.end,
            out_w=out_w,
            out_h=out_h,
            ass_path=ass_path,
        )

    intervals = compute_banner_intervals(clip.banner, clip_dur) if banner_asset else []
    use_banner = bool(banner_asset and intervals and Path(banner_asset["file_path"]).exists())

    # Assemble FFmpeg inputs
    cmd: list[str] = [
        FFMPEG_BIN,
        "-hide_banner",
        "-y",
        "-ss",
        f"{clip.start:.3f}",
        "-t",
        f"{clip_dur:.3f}",
        "-i",
        str(video_path),
    ]

    if use_banner and banner_asset:
        bpath = str(banner_asset["file_path"])
        btype = banner_asset["media_type"]
        if btype == "image":
            cmd += ["-loop", "1", "-framerate", f"{fps:.3f}", "-t", f"{clip_dur:.3f}", "-i", bpath]
        elif btype == "gif":
            cmd += ["-ignore_loop", "0", "-t", f"{clip_dur:.3f}", "-i", bpath]
        else:
            cmd += ["-stream_loop", "-1", "-t", f"{clip_dur:.3f}", "-i", bpath]

    filters: list[str] = []

    # 1. Base video aspect formatting & smart camera tracking -> [vbase]
    static_crop_x = max(0.0, min(1.0, clip.crop_offset_x))

    if clip.aspect_mode in ("9:16_crop", "1:1_crop"):
        target_ar = out_w / float(out_h)
        if clip.smart_track and clip.camera_track:
            crop_x_ratio = _build_dynamic_crop_x_ratio(
                clip.camera_track, src_w, src_h, target_ar, static_crop_x
            )
            crop_x_expr = f"(iw-{out_w})*({crop_x_ratio})"
        else:
            crop_x_expr = f"(iw-{out_w})*{static_crop_x:.4f}"

        filters.append(
            f"[0:v]scale={out_w}:{out_h}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop=w={out_w}:h={out_h}:x='{crop_x_expr}':y='(ih-{out_h})/2',setsar=1[vbase]"
        )
    elif clip.aspect_mode == "9:16_split":
        # Stream / Gameplay Split-Screen: top webcam (full uncropped by default) + bottom gameplay
        divider_h = 4
        cam_mode: SplitCamMode = clip.split_cam_mode or "auto"
        cam_h, game_h, _, use_fit_backdrop = compute_split_layout(
            out_w=out_w,
            out_h=out_h,
            src_w=src_w,
            src_h=src_h,
            facecam=clip.facecam_rect,
            split_ratio=clip.split_ratio,
            split_cam_mode=cam_mode,
            divider_h=divider_h,
        )

        fc = clip.facecam_rect
        fx = max(0.0, min(0.92, fc.x))
        fy = max(0.0, min(0.92, fc.y))
        fw = max(0.08, min(1.0 - fx, fc.w))
        fh = max(0.08, min(1.0 - fy, fc.h))
        cam_crop = (
            f"crop=w='min(iw,max(16,iw*{fw:.4f}))':h='min(ih,max(16,ih*{fh:.4f}))':"
            f"x='min(iw-ow,iw*{fx:.4f})':y='min(ih-oh,ih*{fy:.4f})'"
        )

        filters.append("[0:v]split=2[vcam_in][vgame_in]")
        if cam_mode == "cover":
            filters.append(
                f"[vcam_in]{cam_crop},"
                f"scale={out_w}:{cam_h}:force_original_aspect_ratio=increase:flags=lanczos,"
                f"crop={out_w}:{cam_h}:(iw-{out_w})/2:(ih-{cam_h})/2,"
                f"pad={out_w}:{cam_h + divider_h}:0:0:color=black,setsar=1[vcam]"
            )
        elif use_fit_backdrop:
            # 100% of webcam visible inside top window over subtle darkened blurred backdrop
            filters.append(f"[vcam_in]{cam_crop},split=2[vc_bg_in][vc_fg_in]")
            filters.append(
                f"[vc_bg_in]scale={out_w}:{cam_h}:force_original_aspect_ratio=increase,"
                f"crop={out_w}:{cam_h},boxblur=20:5,eq=brightness=-0.20,setsar=1[vc_bg]"
            )
            filters.append(
                f"[vc_fg_in]scale={out_w}:{cam_h}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[vc_fg]"
            )
            filters.append(
                f"[vc_bg][vc_fg]overlay=(W-w)/2:(H-h)/2,"
                f"pad={out_w}:{cam_h + divider_h}:0:0:color=black,setsar=1[vcam]"
            )
        else:
            # Auto-matched aspect ratio: entire webcam fills top pane edge-to-edge with zero crop and zero bars
            filters.append(
                f"[vcam_in]{cam_crop},"
                f"scale={out_w}:{cam_h}:flags=lanczos,"
                f"pad={out_w}:{cam_h + divider_h}:0:0:color=black,setsar=1[vcam]"
            )

        if clip.split_game_mode == "fit":
            # Full 16:9 gameplay visible edge-to-edge over subtle darkened blur fill
            filters.append("[vgame_in]split=2[vg_bg_in][vg_fg_in]")
            filters.append(
                f"[vg_bg_in]scale={out_w}:{game_h}:force_original_aspect_ratio=increase,"
                f"crop={out_w}:{game_h},boxblur=24:6,eq=brightness=-0.18,setsar=1[vg_bg]"
            )
            filters.append(
                f"[vg_fg_in]scale={out_w}:{game_h}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[vg_fg]"
            )
            filters.append("[vg_bg][vg_fg]overlay=(W-w)/2:(H-h)/2[vgame]")
        else:
            # Fill bottom pane with central gameplay strictly avoiding the corner webcam
            game_ar = out_w / float(game_h)
            safe_game_x = compute_split_game_crop_x(static_crop_x, fc, src_w, src_h, game_ar)
            filters.append(
                f"[vgame_in]scale={out_w}:{game_h}:force_original_aspect_ratio=increase:flags=lanczos,"
                f"crop=w={out_w}:h={game_h}:x='(iw-{out_w})*{safe_game_x:.4f}':y='(ih-{game_h})/2',setsar=1[vgame]"
            )

        filters.append("[vcam][vgame]vstack=inputs=2[vbase]")
    elif clip.aspect_mode == "9:16_blur":
        filters.append("[0:v]split=2[vbg_in][vfg_in]")
        filters.append(
            f"[vbg_in]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,"
            f"crop={out_w}:{out_h},boxblur=24:6,eq=brightness=-0.12,setsar=1[vbg]"
        )
        filters.append(
            f"[vfg_in]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[vfg]"
        )
        filters.append("[vbg][vfg]overlay=(W-w)/2:(H-h)/2[vbase]")
    else:
        filters.append(f"[0:v]scale={out_w}:{out_h}:flags=lanczos,setsar=1[vbase]")

    current_label = "[vbase]"

    # 2. Subtitles burn-in (ASS)
    if ass_path and ass_path.exists():
        esc_ass = _escape_ffmpeg_filter_path(ass_path)
        filters.append(f"{current_label}ass=filename={esc_ass}[vsub]")
        current_label = "[vsub]"

    # 3. Multi-occurrence animated banner overlay
    if use_banner and banner_asset:
        target_bw = max(32, int(round(out_w * max(0.08, min(1.0, clip.banner.width)) / 2.0)) * 2)
        in_matrix, in_range = _probe_banner_color_args(
            Path(banner_asset["file_path"]), banner_asset["media_type"]
        )
        scale_opts = [f"w={target_bw}", "h=-2"]
        if in_matrix:
            scale_opts.append(f"in_color_matrix={in_matrix}")
        if in_range:
            scale_opts.append(f"in_range={in_range}")
        scale_algo = "bilinear" if clip.banner.chroma_enabled else "lanczos"
        scale_opts.append(f"flags={scale_algo}+accurate_rnd+full_chroma_int")
        b_chain = [f"[1:v]scale={':'.join(scale_opts)},format=rgba"]
        b_chain.extend(_build_banner_chroma_filters(clip.banner))
        if clip.banner.opacity < 0.995:
            b_chain.append(f"colorchannelmixer=aa={clip.banner.opacity:.3f}")

        bx = max(0.0, min(1.0, clip.banner.x))
        by = max(0.0, min(1.0, clip.banner.y))
        x_expr = f"(W*{bx:.4f}-w/2)"
        target_y_expr = f"(H*{by:.4f}-h/2)"

        if clip.banner.animation == "fade" and len(intervals) >= 1:
            if len(intervals) == 1:
                iv = intervals[0]
                d = min(clip.banner.fade_duration, (iv.end - iv.start) * 0.35)
                if d > 0.02:
                    b_chain.append(f"fade=t=in:st={iv.start:.3f}:d={d:.3f}:alpha=1")
                    b_chain.append(f"fade=t=out:st={iv.end - d:.3f}:d={d:.3f}:alpha=1")
                filters.append(",".join(b_chain) + "[vban0]")
                filters.append(
                    f"{current_label}[vban0]overlay="
                    f"x='{x_expr}':y='{target_y_expr}':"
                    f"enable='between(t,{iv.start:.3f},{iv.end:.3f})':"
                    f"eof_action=pass[vout]"
                )
                current_label = "[vout]"
            else:
                split_labels = "".join(f"[vban_src_{i}]" for i in range(len(intervals)))
                filters.append(",".join(b_chain) + f",split={len(intervals)}{split_labels}")
                for i, iv in enumerate(intervals):
                    d = min(clip.banner.fade_duration, (iv.end - iv.start) * 0.35)
                    fade_ops = []
                    if d > 0.02:
                        fade_ops.append(f"fade=t=in:st={iv.start:.3f}:d={d:.3f}:alpha=1")
                        fade_ops.append(f"fade=t=out:st={iv.end - d:.3f}:d={d:.3f}:alpha=1")
                    b_in = f"[vban_src_{i}]"
                    b_faded = f"[vban_f_{i}]"
                    if fade_ops:
                        filters.append(f"{b_in}{','.join(fade_ops)}{b_faded}")
                    else:
                        b_faded = b_in
                    next_lbl = "[vout]" if i == len(intervals) - 1 else f"[vov_{i}]"
                    filters.append(
                        f"{current_label}{b_faded}overlay="
                        f"x='{x_expr}':y='{target_y_expr}':"
                        f"enable='between(t,{iv.start:.3f},{iv.end:.3f})':"
                        f"eof_action=pass{next_lbl}"
                    )
                    current_label = next_lbl
        else:
            filters.append(",".join(b_chain) + "[vban]")
            if clip.banner.animation == "slide_top":
                y_expr = _build_slide_y_expr(intervals, target_y_expr, "(-h-16)", clip.banner.fade_duration)
            elif clip.banner.animation == "slide_bottom":
                y_expr = _build_slide_y_expr(intervals, target_y_expr, "(H+16)", clip.banner.fade_duration)
            else:
                y_expr = target_y_expr

            enable_expr = "+".join(f"between(t,{iv.start:.3f},{iv.end:.3f})" for iv in intervals)
            filters.append(
                f"{current_label}[vban]overlay="
                f"x='{x_expr}':y='{y_expr}':"
                f"enable='{enable_expr}':"
                f"eof_action=pass[vout]"
            )
            current_label = "[vout]"

    filter_complex = ";".join(filters)

    caps = get_capabilities()
    want_nvenc = (encoder == "nvenc") or (encoder == "auto" and caps.get("nvenc", False))

    def _run_encode(use_nvenc: bool) -> tuple[int, str]:
        enc_args: list[str]
        if use_nvenc:
            cq = {"high": "19", "standard": "23", "compact": "27"}.get(quality, "23")
            enc_args = ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", cq, "-pix_fmt", "yuv420p"]
        else:
            crf = {"high": "18", "standard": "21", "compact": "26"}.get(quality, "21")
            preset = "fast" if quality != "high" else "medium"
            enc_args = ["-c:v", "libx264", "-preset", preset, "-crf", crf, "-pix_fmt", "yuv420p"]

        full_cmd = (
            cmd
            + [
                "-loglevel",
                "warning",
                "-filter_complex",
                filter_complex,
                "-map",
                current_label,
                "-map",
                "0:a?",
                *enc_args,
                "-c:a",
                "aac",
                "-b:a",
                "160k",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
                "-nostats",
                str(output_path),
            ]
        )

        output_path.parent.mkdir(parents=True, exist_ok=True)
        proc = subprocess.Popen(
            full_cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if register_proc:
            register_proc(proc)
        assert proc.stdout is not None

        # Drain stderr concurrently to prevent OS pipe buffer deadlock on verbose FFmpeg logs
        stderr_tail: deque[str] = deque(maxlen=200)

        def _drain_stderr() -> None:
            if not proc.stderr:
                return
            try:
                for err_line in proc.stderr:
                    stderr_tail.append(err_line)
            except Exception:
                pass

        err_thread = threading.Thread(target=_drain_stderr, daemon=True)
        err_thread.start()
        try:
            for line in proc.stdout:
                if cancel_check is not None and cancel_check():
                    terminate_process(proc)
                    check_cancelled(cancel_check)
                line = line.strip()
                if line.startswith("out_time_us="):
                    val = line.split("=", 1)[1]
                    if val.isdigit():
                        sec_done = int(val) / 1_000_000.0
                        pct = min(99.0, max(0.0, (sec_done / clip_dur) * 100.0))
                        if progress_cb:
                            progress_cb(pct, f"Рендер ({'NVENC' if use_nvenc else 'CPU'})… {pct:.0f}%")
            proc.wait()
            err_thread.join(timeout=3.0)
            stderr_out = "".join(stderr_tail)
            check_cancelled(cancel_check)
            return proc.returncode, stderr_out
        finally:
            if register_proc:
                register_proc(None)

    try:
        rc, err = _run_encode(want_nvenc)
        if rc != 0 and want_nvenc:
            check_cancelled(cancel_check)
            if progress_cb:
                progress_cb(5.0, "Переключение на CPU (libx264)…")
            rc, err = _run_encode(False)
        if rc != 0:
            check_cancelled(cancel_check)
            tail = "\n".join(err.splitlines()[-12:])
            raise RuntimeError(f"Ошибка FFmpeg при рендере:\n{tail}")
        if progress_cb:
            progress_cb(100.0, "Рендер завершён")
        return output_path
    except Exception:
        if cancel_check is not None and cancel_check():
            output_path.unlink(missing_ok=True)
        raise
    finally:
        if ass_path and ass_path.exists():
            try:
                ass_path.unlink()
            except OSError:
                pass
