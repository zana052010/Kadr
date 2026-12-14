from __future__ import annotations

import ctypes
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("KADR_DATA_DIR", str(BACKEND_ROOT / "data"))).resolve()
PROJECTS_DIR = DATA_DIR / "projects"
BANNERS_DIR = DATA_DIR / "banners"
EXPORTS_DIR = DATA_DIR / "exports"
DB_PATH = DATA_DIR / "kadr.db"

for _d in (DATA_DIR, PROJECTS_DIR, BANNERS_DIR, EXPORTS_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def find_binary(name: str) -> str | None:
    """Find an executable cross-platform (Linux & Windows)."""
    found = shutil.which(name)
    if found:
        return found

    exe_name = f"{name}.exe" if platform.system() == "Windows" else name
    venv_dir = Path(sys.executable).resolve().parent
    candidate = venv_dir / exe_name
    if candidate.exists():
        return str(candidate)

    if platform.system() == "Windows":
        for extra in (
            Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Links" / exe_name,
            Path("C:/ffmpeg/bin") / exe_name,
            Path("C:/ProgramData/chocolatey/bin") / exe_name,
        ):
            if extra.exists():
                return str(extra)
    return None


FFMPEG_BIN = find_binary("ffmpeg") or "ffmpeg"
FFPROBE_BIN = find_binary("ffprobe") or "ffprobe"


def _check_nvenc() -> bool:
    """Verify h264_nvenc actually works on this machine (not just listed)."""
    if not shutil.which(FFMPEG_BIN) and not Path(FFMPEG_BIN).exists():
        return False
    try:
        res = subprocess.run(
            [
                FFMPEG_BIN,
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.05",
                "-frames:v",
                "1",
                "-c:v",
                "h264_nvenc",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            timeout=6,
        )
        return res.returncode == 0
    except Exception:
        return False


def _check_whisper_cuda() -> tuple[str, str]:
    """Safely detect whether ctranslate2 CUDA + cublas/cudnn libs are usable."""
    try:
        import ctranslate2

        if ctranslate2.get_cuda_device_count() > 0:
            # Verify CUDA shared libs load before committing to CUDA
            lib_names = (
                ["cublas64_12.dll", "cudnn_ops64_9.dll"]
                if platform.system() == "Windows"
                else ["libcublas.so.12", "libcudnn_ops.so.9"]
            )
            ok = True
            for lib in lib_names:
                try:
                    ctypes.CDLL(lib)
                except OSError:
                    ok = False
                    break
            if ok:
                return "cuda", "float16"
    except Exception:
        pass
    return "cpu", "int8"


def list_system_fonts() -> list[str]:
    """Return available system font families with Cyrillic-friendly defaults first."""
    priority = [
        "DejaVu Sans",
        "Liberation Sans",
        "Inter",
        "Montserrat",
        "Roboto",
        "Noto Sans",
        "Adwaita Sans",
        "Arial",
        "Segoe UI",
        "Impact",
        "DejaVu Sans Mono",
        "Liberation Mono",
    ]
    discovered: set[str] = set()
    if platform.system() != "Windows" and shutil.which("fc-list"):
        try:
            out = subprocess.check_output(
                ["fc-list", ":lang=ru", "family"],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=4,
            )
            for line in out.splitlines():
                for part in line.split(","):
                    name = part.strip()
                    if name and not name.startswith("."):
                        discovered.add(name)
        except Exception:
            pass
    elif platform.system() == "Windows":
        discovered.update(["Arial", "Segoe UI", "Tahoma", "Verdana", "Impact", "Consolas", "Calibri"])

    ordered: list[str] = []
    for p in priority:
        if p in discovered or not discovered:
            ordered.append(p)
    for f in sorted(discovered):
        if f not in ordered:
            ordered.append(f)
    return ordered[:60] if ordered else priority


_CAPS_CACHE: dict[str, Any] | None = None


def get_capabilities() -> dict[str, Any]:
    global _CAPS_CACHE
    if _CAPS_CACHE is not None:
        return _CAPS_CACHE

    ffmpeg_ok = bool(find_binary("ffmpeg"))
    ffprobe_ok = bool(find_binary("ffprobe"))
    nvenc_ok = _check_nvenc() if ffmpeg_ok else False
    whisper_device, whisper_compute = _check_whisper_cuda()

    ytdlp_ok = False
    try:
        import yt_dlp  # noqa: F401

        ytdlp_ok = True
    except Exception:
        pass

    whisper_ok = False
    try:
        import faster_whisper  # noqa: F401

        whisper_ok = True
    except Exception:
        pass

    _CAPS_CACHE = {
        "platform": platform.system().lower(),
        "ffmpeg": ffmpeg_ok,
        "ffprobe": ffprobe_ok,
        "nvenc": nvenc_ok,
        "yt_dlp": ytdlp_ok,
        "whisper": whisper_ok,
        "whisper_device": whisper_device,
        "whisper_compute": whisper_compute,
        "default_export_dir": str(EXPORTS_DIR),
        "fonts": list_system_fonts(),
    }
    return _CAPS_CACHE
