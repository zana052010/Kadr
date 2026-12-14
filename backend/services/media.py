from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path
from typing import Any, Callable

import numpy as np
from PIL import Image

from config import FFMPEG_BIN, FFPROBE_BIN
from services.cancel import CancelCheck, ProcRegistrar, check_cancelled


def probe_video(video_path: str | Path) -> dict[str, Any]:
    cmd = [
        FFPROBE_BIN,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(video_path),
    ]
    out = subprocess.check_output(cmd, text=True)
    data = json.loads(out)

    vstream = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), None)
    astream = next((s for s in data.get("streams", []) if s.get("codec_type") == "audio"), None)
    if not vstream:
        raise ValueError("Видеодорожка не найдена в файле")

    fmt = data.get("format", {})
    duration = float(fmt.get("duration") or vstream.get("duration") or 0.0)
    width = int(vstream.get("width") or 1920)
    height = int(vstream.get("height") or 1080)

    # Handle rotation metadata (e.g. phone vertical recordings)
    rotation = 0
    for sd in vstream.get("side_data_list", []):
        if "rotation" in sd:
            try:
                rotation = abs(int(round(float(sd["rotation"])))) % 360
            except (ValueError, TypeError):
                pass
    tags_rot = vstream.get("tags", {}).get("rotate")
    if tags_rot:
        try:
            rotation = abs(int(round(float(tags_rot)))) % 360
        except (ValueError, TypeError):
            pass
    if rotation in (90, 270):
        width, height = height, width

    fps_str = vstream.get("avg_frame_rate") or vstream.get("r_frame_rate") or "30/1"
    fps = 30.0
    if "/" in fps_str:
        num, den = fps_str.split("/", 1)
        if float(den) != 0:
            fps = float(num) / float(den)
    else:
        fps = float(fps_str)
    if not math.isfinite(fps) or fps <= 0 or fps > 240:
        fps = 30.0

    return {
        "duration": duration,
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "has_audio": astream is not None,
    }


def extract_thumbnail(video_path: str | Path, thumb_path: str | Path, duration: float) -> bool:
    at_sec = min(max(duration * 0.15, 0.5), max(duration - 0.5, 0.0))
    cmd = [
        FFMPEG_BIN,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        f"{at_sec:.3f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-vf",
        "scale=480:-2",
        "-q:v",
        "3",
        str(thumb_path),
    ]
    res = subprocess.run(cmd, capture_output=True)
    return res.returncode == 0 and Path(thumb_path).exists()


def extract_audio_rms(
    video_path: str | Path,
    bin_sec: float = 0.5,
    cancel_check: CancelCheck | None = None,
    register_proc: ProcRegistrar | None = None,
) -> np.ndarray:
    """Fast single-pass PCM extraction -> RMS energy per bin_sec."""
    check_cancelled(cancel_check)
    sr = 16000
    cmd = [
        FFMPEG_BIN,
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(video_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(sr),
        "-f",
        "s16le",
        "pipe:1",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if register_proc:
        register_proc(proc)
    try:
        stdout_data, _ = proc.communicate()
    finally:
        if register_proc:
            register_proc(None)
    check_cancelled(cancel_check)
    if proc.returncode != 0 or not stdout_data:
        return np.zeros(1, dtype=np.float32)

    samples = np.frombuffer(stdout_data, dtype=np.int16).astype(np.float32) / 32768.0
    samples_per_bin = max(1, int(sr * bin_sec))
    num_bins = max(1, int(math.ceil(len(samples) / samples_per_bin)))
    pad = num_bins * samples_per_bin - len(samples)
    if pad > 0:
        samples = np.pad(samples, (0, pad))
    frames = samples.reshape(num_bins, samples_per_bin)
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-10)
    return rms


def rms_to_waveform(rms: np.ndarray, num_buckets: int = 360) -> list[float]:
    if len(rms) == 0:
        return [0.0] * 32
    max_v = float(np.percentile(rms, 98)) if len(rms) > 5 else float(np.max(rms))
    if max_v <= 1e-6:
        max_v = 1.0
    norm = np.clip(rms / max_v, 0.0, 1.0)
    if len(norm) <= num_buckets:
        return [round(float(v), 3) for v in norm]
    indices = np.linspace(0, len(norm), num_buckets + 1, dtype=int)
    buckets = []
    for i in range(num_buckets):
        seg = norm[indices[i] : max(indices[i] + 1, indices[i + 1])]
        buckets.append(round(float(np.max(seg)), 3))
    return buckets


def probe_banner(file_path: str | Path) -> dict[str, Any]:
    path = Path(file_path)
    ext = path.suffix.lower()
    file_size = path.stat().st_size

    if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp"):
        with Image.open(path) as img:
            w, h = img.size
            is_animated = getattr(img, "is_animated", False) and getattr(img, "n_frames", 1) > 1
        return {
            "media_type": "gif" if is_animated else "image",
            "width": w,
            "height": h,
            "duration": 0.0,
            "file_size": file_size,
        }

    if ext == ".gif":
        with Image.open(path) as img:
            w, h = img.size
            frames = getattr(img, "n_frames", 1)
            dur_ms = 0
            try:
                for i in range(frames):
                    img.seek(i)
                    dur_ms += int(img.info.get("duration", 100))
            except Exception:
                dur_ms = frames * 100
        return {
            "media_type": "gif",
            "width": w,
            "height": h,
            "duration": round(dur_ms / 1000.0, 2),
            "file_size": file_size,
        }

    # Video banner (mp4 / webm / mov)
    info = probe_video(path)
    return {
        "media_type": "video",
        "width": info["width"],
        "height": info["height"],
        "duration": round(info["duration"], 2),
        "file_size": file_size,
    }


def download_video_url(
    url: str,
    dest_dir: Path,
    progress_cb: Callable[[float, str], None] | None = None,
    cancel_check: CancelCheck | None = None,
) -> tuple[Path, str]:
    import yt_dlp

    check_cancelled(cancel_check)
    dest_dir.mkdir(parents=True, exist_ok=True)
    out_template = str(dest_dir / "source.%(ext)s")

    def _hook(d: dict[str, Any]) -> None:
        check_cancelled(cancel_check)
        if not progress_cb:
            return
        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            pct = (downloaded / total * 100.0) if total > 0 else 0.0
            speed = d.get("_speed_str") or ""
            progress_cb(min(99.0, pct), f"Скачивание видео… {pct:.0f}% {speed}".strip())
        elif status == "finished":
            progress_cb(99.0, "Объединение дорожек видео и аудио…")

    ydl_opts: dict[str, Any] = {
        "format": "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4]/best[height<=1080]/best",
        "outtmpl": out_template,
        "merge_output_format": "mp4",
        "ffmpeg_location": str(Path(FFMPEG_BIN).parent) if "/" in FFMPEG_BIN or "\\" in FFMPEG_BIN else None,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "progress_hooks": [_hook],
    }
    if ydl_opts["ffmpeg_location"] is None:
        ydl_opts.pop("ffmpeg_location")

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=True)
        title = (info or {}).get("title") or "Видео по ссылке"

    # Find resulting video file
    mp4_candidate = dest_dir / "source.mp4"
    if mp4_candidate.exists():
        return mp4_candidate, title

    candidates = [p for p in dest_dir.glob("source.*") if p.suffix.lower() not in (".part", ".ytdl", ".jpg", ".webp")]
    if not candidates:
        raise RuntimeError("Не удалось найти скачанный видеофайл")
    return candidates[0], title
