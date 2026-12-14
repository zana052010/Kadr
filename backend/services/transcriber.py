from __future__ import annotations

import subprocess
import threading
import uuid
from pathlib import Path
from typing import Callable

import numpy as np

from config import FFMPEG_BIN, get_capabilities
from models import WordToken
from services.cancel import CancelCheck, ProcRegistrar, check_cancelled, terminate_process

_MODEL_LOCK = threading.Lock()
_LOADED_MODELS: dict[tuple[str, str, str], object] = {}


def _decode_audio_16k(
    video_path: str | Path,
    cancel_check: CancelCheck | None = None,
    register_proc: ProcRegistrar | None = None,
) -> np.ndarray:
    """Decode audio to 16kHz mono float32 via FFmpeg (avoids PyAV version incompatibilities)."""
    check_cancelled(cancel_check)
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
        "16000",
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
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(stdout_data, dtype=np.int16).astype(np.float32) / 32768.0


def _get_whisper_model(model_size: str):
    caps = get_capabilities()
    device = caps["whisper_device"]
    compute_type = caps["whisper_compute"]
    key = (model_size, device, compute_type)

    with _MODEL_LOCK:
        if key not in _LOADED_MODELS:
            from faster_whisper import WhisperModel

            try:
                _LOADED_MODELS[key] = WhisperModel(model_size, device=device, compute_type=compute_type)
            except Exception:
                # Safe fallback to CPU int8 if CUDA runtime fails at load time
                fallback_key = (model_size, "cpu", "int8")
                if fallback_key not in _LOADED_MODELS:
                    _LOADED_MODELS[fallback_key] = WhisperModel(model_size, device="cpu", compute_type="int8")
                return _LOADED_MODELS[fallback_key]
        return _LOADED_MODELS[key]


def transcribe_video(
    video_path: str | Path,
    duration: float,
    language: str = "auto",
    model_size: str = "base",
    progress_cb: Callable[[float, str], None] | None = None,
    cancel_check: CancelCheck | None = None,
    register_proc: ProcRegistrar | None = None,
) -> tuple[str, list[WordToken]]:
    check_cancelled(cancel_check)
    if progress_cb:
        progress_cb(2.0, f"Загрузка модели Whisper ({model_size})…")

    model = _get_whisper_model(model_size)
    check_cancelled(cancel_check)
    lang_arg = None if not language or language == "auto" else language

    if progress_cb:
        progress_cb(8.0, "Декодирование аудиодорожки 16 кГц…")
    audio_np = _decode_audio_16k(video_path, cancel_check=cancel_check, register_proc=register_proc)
    if len(audio_np) == 0:
        return (lang_arg or "ru"), []

    if progress_cb:
        progress_cb(12.0, "Распознавание речи и таймкодов слов…")

    segments, info = model.transcribe(
        audio_np,
        language=lang_arg,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 400},
        beam_size=5,
    )

    detected_lang = getattr(info, "language", None) or (lang_arg or "ru")
    words: list[WordToken] = []
    total_dur = max(duration, 1.0)

    for seg in segments:
        check_cancelled(cancel_check)
        seg_words = getattr(seg, "words", None) or []
        if seg_words:
            for w in seg_words:
                txt = (w.word or "").strip()
                if not txt:
                    continue
                st = max(0.0, float(w.start))
                en = max(st + 0.04, float(w.end))
                words.append(
                    WordToken(
                        id=uuid.uuid4().hex[:10],
                        text=txt,
                        start=round(st, 3),
                        end=round(en, 3),
                        confidence=round(float(getattr(w, "probability", 1.0) or 1.0), 3),
                    )
                )
        else:
            raw_tokens = (seg.text or "").strip().split()
            if raw_tokens:
                seg_dur = max(0.1, float(seg.end) - float(seg.start))
                step = seg_dur / len(raw_tokens)
                for idx, tok in enumerate(raw_tokens):
                    st = float(seg.start) + idx * step
                    en = st + step
                    words.append(
                        WordToken(
                            id=uuid.uuid4().hex[:10],
                            text=tok,
                            start=round(st, 3),
                            end=round(en, 3),
                            confidence=1.0,
                        )
                    )

        if progress_cb:
            pct = 12.0 + min(87.0, (float(seg.end) / total_dur) * 87.0)
            progress_cb(pct, f"Распознано {int(seg.end)}с / {int(total_dur)}с ({detected_lang})")

    words.sort(key=lambda w: w.start)
    for i in range(1, len(words)):
        if words[i].start < words[i - 1].start:
            words[i].start = words[i - 1].start
        if words[i].end <= words[i].start:
            words[i].end = round(words[i].start + 0.05, 3)

    if progress_cb:
        progress_cb(100.0, f"Готово: {len(words)} слов ({detected_lang})")

    return detected_lang, words
