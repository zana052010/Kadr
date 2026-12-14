from __future__ import annotations

import json
import math
import re
import time
import urllib.error
import urllib.request
from typing import Any, Callable

import numpy as np

from models import AiModelInfo, AiSettings, ClipProfile, WordToken
from services.cancel import CancelCheck, check_cancelled
from services.twitch import fmt_hms

_MODELS_CACHE: dict[tuple[str, bool], tuple[float, list[AiModelInfo]]] = {}
_MODELS_CACHE_TTL = 180.0

CURATED_FALLBACK_MODELS: dict[str, list[dict[str, Any]]] = {
    "openrouter": [
        {"id": "openrouter/free", "name": "Free Models Router (auto)", "context_length": 200000, "is_free": True, "prompt_price_per_m": 0.0},
        {"id": "google/gemma-4-31b-it:free", "name": "Google: Gemma 4 31B (free)", "context_length": 262144, "is_free": True, "prompt_price_per_m": 0.0},
        {"id": "nvidia/nemotron-3.5-lightning:free", "name": "NVIDIA: Nemotron 3.5 Lightning (free)", "context_length": 1000000, "is_free": True, "prompt_price_per_m": 0.0},
        {"id": "meta/muse-ember-1.1:free", "name": "Meta: Muse Ember 1.1 (free)", "context_length": 1048576, "is_free": True, "prompt_price_per_m": 0.0},
        {"id": "deepseek/deepseek-v4.1-flash", "name": "DeepSeek: V4.1 Flash", "context_length": 1048576, "is_free": False, "prompt_price_per_m": 0.05},
        {"id": "google/gemini-4-hydrogen", "name": "Google: Gemini 4 Hydrogen", "context_length": 1048576, "is_free": False, "prompt_price_per_m": 1.5},
        {"id": "google/gemini-4-neon", "name": "Google: Gemini 4 Neon", "context_length": 1048576, "is_free": False, "prompt_price_per_m": 3.0},
        {"id": "openai/gpt-6.3-astra", "name": "OpenAI: GPT-6.3 Astra", "context_length": 1050000, "is_free": False, "prompt_price_per_m": 8.0},
        {"id": "anthropic/claude-fable-5.2", "name": "Anthropic: Claude Fable 5.2", "context_length": 1000000, "is_free": False, "prompt_price_per_m": 8.0},
        {"id": "x-ai/grok-4.7", "name": "xAI: Grok 4.7", "context_length": 500000, "is_free": False, "prompt_price_per_m": 2.0},
    ],
    "openai": [
        {"id": "gpt-6.2-sol", "name": "OpenAI GPT-6.2 Sol (Balanced)", "context_length": 1050000, "is_free": False},
        {"id": "gpt-6.1-terra", "name": "OpenAI GPT-6.1 Terra (Fast)", "context_length": 1050000, "is_free": False},
        {"id": "gpt-6-luna", "name": "OpenAI GPT-6 Luna (Economical)", "context_length": 1050000, "is_free": False},
        {"id": "gpt-6.3-astra", "name": "OpenAI GPT-6.3 Astra (Flagship)", "context_length": 1050000, "is_free": False},
    ],
    "gemini": [
        {"id": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen", "context_length": 1048576, "is_free": False},
        {"id": "gemini-3.8-flash", "name": "Gemini 3.8 Flash (Fast)", "context_length": 1048576, "is_free": False},
        {"id": "gemini-3.5-flash-lite", "name": "Gemini 3.5 Flash Lite", "context_length": 1048576, "is_free": False},
        {"id": "gemini-4-neon", "name": "Gemini 4 Neon", "context_length": 1048576, "is_free": False},
    ],
    "deepseek": [
        {"id": "deepseek-flash", "name": "DeepSeek V4.1 Flash", "context_length": 1048576, "is_free": False},
        {"id": "deepseek-v4-pro", "name": "DeepSeek V4 Pro", "context_length": 1048576, "is_free": False},
        {"id": "deepseek-chat", "name": "DeepSeek Chat (alias)", "context_length": 128000, "is_free": False},
    ],
    "groq": [
        {"id": "meta-llama/llama-4-maverick-17b-128e-instruct", "name": "Llama 4 Maverick", "context_length": 131072, "is_free": False},
        {"id": "meta-llama/llama-4-scout-17b-16e-instruct", "name": "Llama 4 Scout", "context_length": 131072, "is_free": False},
        {"id": "llama-3.3-70b-versatile", "name": "Llama 3.3 70B Versatile", "context_length": 131072, "is_free": False},
        {"id": "openai/gpt-oss-20b", "name": "OpenAI GPT-OSS 20B", "context_length": 131072, "is_free": False},
    ],
    "xai": [
        {"id": "grok-4.7", "name": "xAI Grok 4.7", "context_length": 500000, "is_free": False},
        {"id": "grok-4.6", "name": "xAI Grok 4.6", "context_length": 500000, "is_free": False},
    ],
    "ollama": [
        {"id": "qwen3:8b", "name": "Qwen 3 8B (Local)", "context_length": 131072, "is_free": True, "prompt_price_per_m": 0.0},
        {"id": "gemma4:12b", "name": "Gemma 4 12B (Local)", "context_length": 131072, "is_free": True, "prompt_price_per_m": 0.0},
        {"id": "llama4:scout", "name": "Llama 4 Scout (Local)", "context_length": 131072, "is_free": True, "prompt_price_per_m": 0.0},
    ],
}


def _normalize_models_url(base_url: str) -> str:
    url = (base_url or "https://openrouter.ai/api/v1").strip().rstrip("/")
    if url.endswith("/chat/completions"):
        url = url[: -len("/chat/completions")]
    if url.endswith("/models"):
        return url
    return f"{url}/models"


def _parse_price_per_m(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        f = float(val)
        if not math.isfinite(f) or f < 0:
            return None
        return round(f * 1_000_000.0, 4)
    except (ValueError, TypeError):
        return None


def fetch_provider_models(settings: AiSettings, *, force_refresh: bool = False) -> dict[str, Any]:
    """Synchronize live model catalog from OpenAI-compatible GET /models endpoint."""
    models_url = _normalize_models_url(settings.base_url)
    api_key = (settings.api_key or "").strip()
    is_openrouter = "openrouter.ai" in models_url.lower()
    is_local = _is_local_url(models_url)
    cache_key = (models_url, bool(api_key))

    now = time.time()
    if not force_refresh and cache_key in _MODELS_CACHE:
        ts, cached = _MODELS_CACHE[cache_key]
        if now - ts < _MODELS_CACHE_TTL:
            return {
                "ok": True,
                "source": "live",
                "count": len(cached),
                "models": [m.model_dump() for m in cached],
            }

    # Providers other than OpenRouter/local typically require an API key for GET /models
    if not api_key and not is_openrouter and not is_local:
        fallback = [
            AiModelInfo(**item)
            for item in CURATED_FALLBACK_MODELS.get(settings.provider_preset, CURATED_FALLBACK_MODELS["openrouter"])
        ]
        return {
            "ok": True,
            "source": "curated",
            "count": len(fallback),
            "note": "Показан базовый список. Введите API-ключ и нажмите «Обновить» для полной синхронизации.",
            "models": [m.model_dump() for m in fallback],
        }

    headers = {
        "Accept": "application/json",
        "User-Agent": "KADR-Studio/1.2",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(models_url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=20.0) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
        data = json.loads(raw)
        raw_list = data.get("data") or data.get("models") or []
        if not isinstance(raw_list, list):
            raise ValueError("Неожиданный формат ответа /models")

        parsed: list[AiModelInfo] = []
        seen: set[str] = set()
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            mid = str(item.get("id") or item.get("name") or "").strip()
            if not mid or mid in seen:
                continue
            # Filter out non-chat / audio / image / embedding generators and batch/tee duplicates
            arch = item.get("architecture") or {}
            out_mods = arch.get("output_modalities")
            if isinstance(out_mods, list) and out_mods and "text" not in out_mods:
                continue
            low_id = mid.lower()
            if (
                mid.startswith("~")
                or low_id.endswith(":batch")
                or low_id.endswith(":tee")
                or any(k in low_id for k in ("lyria", "embedding", "whisper", "tts-", "dall-e", "imagen", "flux"))
            ):
                continue

            seen.add(mid)
            mname = str(item.get("name") or mid).strip()
            ctx = int(
                item.get("context_length")
                or (item.get("top_provider") or {}).get("context_length")
                or item.get("input_token_limit")
                or 0
            )
            pricing = item.get("pricing") or {}
            p_in = _parse_price_per_m(pricing.get("prompt"))
            p_out = _parse_price_per_m(pricing.get("completion"))

            is_free = (
                is_local
                or ":free" in mid.lower()
                or mid.lower() == "openrouter/free"
                or "(free)" in mname.lower()
                or (p_in is not None and p_in == 0.0 and (p_out is None or p_out == 0.0))
            )
            created = int(item.get("created") or 0)
            parsed.append(
                AiModelInfo(
                    id=mid,
                    name=mname,
                    context_length=ctx,
                    is_free=is_free,
                    prompt_price_per_m=p_in,
                    completion_price_per_m=p_out,
                    created=created,
                )
            )

        # Sort newest first (keep openrouter/free pinned right near top if present)
        parsed.sort(key=lambda m: (1 if m.id == "openrouter/free" else 0, m.created, m.context_length), reverse=True)
        _MODELS_CACHE[cache_key] = (now, parsed)
        return {
            "ok": True,
            "source": "live",
            "count": len(parsed),
            "models": [m.model_dump() for m in parsed],
        }
    except Exception as exc:
        fallback = [
            AiModelInfo(**item)
            for item in CURATED_FALLBACK_MODELS.get(settings.provider_preset, CURATED_FALLBACK_MODELS["openrouter"])
        ]
        return {
            "ok": False,
            "source": "curated",
            "count": len(fallback),
            "error": str(exc),
            "note": f"Не удалось синхронизировать с API ({exc}) — показан резервный список.",
            "models": [m.model_dump() for m in fallback],
        }


def _normalize_chat_url(base_url: str) -> str:
    url = (base_url or "https://api.openai.com/v1").strip().rstrip("/")
    if url.endswith("/chat/completions"):
        return url
    return f"{url}/chat/completions"


def _is_local_url(base_url: str) -> bool:
    low = (base_url or "").lower()
    return any(h in low for h in ("localhost", "127.0.0.1", "0.0.0.0", "host.docker.internal"))


def _http_chat_completion(
    settings: AiSettings,
    messages: list[dict[str, str]],
    *,
    max_tokens: int = 4096,
    timeout: float = 85.0,
    prefer_json: bool = False,
) -> tuple[str, int]:
    endpoint = _normalize_chat_url(settings.base_url)
    api_key = (settings.api_key or "").strip()
    if not api_key and not _is_local_url(endpoint):
        raise ValueError("API-ключ не задан в настройках")

    def _send(use_json_mode: bool) -> tuple[str, int]:
        body: dict[str, Any] = {
            "model": settings.model.strip(),
            "messages": messages,
            "temperature": settings.temperature,
            "max_tokens": max_tokens,
        }
        if use_json_mode:
            body["response_format"] = {"type": "json_object"}
        if "openrouter.ai" in endpoint.lower():
            # Cap reasoning budget on OpenRouter thinking models so content isn't starved
            body["reasoning"] = {"effort": "low"}

        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "KADR-Studio/1.2",
        }
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        if "openrouter.ai" in endpoint.lower():
            headers["HTTP-Referer"] = "https://kadr.local"
            headers["X-Title"] = "KADR Studio"

        req = urllib.request.Request(
            endpoint,
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )

        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as e:
            err_body = ""
            try:
                err_body = e.read().decode("utf-8", errors="replace")[:500]
            except Exception:
                pass
            # If provider rejected response_format / reasoning with HTTP 400/422, retry plain
            if use_json_mode and e.code in (400, 422):
                return _send(False)
            detail = err_body
            try:
                parsed = json.loads(err_body)
                detail = parsed.get("error", {}).get("message") or parsed.get("message") or err_body
            except Exception:
                pass
            raise RuntimeError(f"HTTP {e.code}: {detail or e.reason}") from e
        except urllib.error.URLError as e:
            raise RuntimeError(f"Сетевая ошибка ({endpoint}): {e.reason}") from e
        except TimeoutError as e:
            raise RuntimeError("Таймаут ожидания ответа нейросети") from e

        latency_ms = int((time.time() - t0) * 1000)
        data = json.loads(raw)
        choices = data.get("choices") or []
        if not choices:
            raise RuntimeError(f"Пустой ответ модели: {raw[:240]}")

        msg = choices[0].get("message") or {}
        content = msg.get("content") or ""
        if isinstance(content, list):
            content = "".join(
                part.get("text", "") for part in content if isinstance(part, dict)
            )
        content_str = str(content).strip()
        if not content_str:
            # Some reasoning models place output inside reasoning / reasoning_content
            fallback_reasoning = msg.get("reasoning") or msg.get("reasoning_content") or ""
            content_str = str(fallback_reasoning).strip()
        return content_str, latency_ms

    return _send(prefer_json)


def test_llm_connection(settings: AiSettings) -> dict[str, Any]:
    if not settings.model.strip():
        return {"ok": False, "error": "Укажите имя модели"}
    try:
        reply, latency_ms = _http_chat_completion(
            settings,
            [
                {"role": "system", "content": "Reply with OK only."},
                {"role": "user", "content": "OK?"},
            ],
            max_tokens=16,
            timeout=25.0,
        )
        return {
            "ok": True,
            "latency_ms": latency_ms,
            "model": settings.model,
            "reply": reply[:60],
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def _fmt_sec(sec: float) -> str:
    sec = max(0.0, sec)
    m = int(sec // 60)
    s = sec % 60
    return f"{m:02d}:{s:04.1f}"


def _parse_time_val(val: Any) -> float | None:
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else None
    if isinstance(val, str):
        s = val.strip()
        try:
            return float(s.replace(",", "."))
        except ValueError:
            pass
        parts = s.split(":")
        try:
            if len(parts) == 2:
                return int(parts[0]) * 60 + float(parts[1].replace(",", "."))
            if len(parts) == 3:
                return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2].replace(",", "."))
        except ValueError:
            return None
    return None


def _build_timestamped_lines(
    transcript: list[WordToken],
    audio_rms: np.ndarray | None = None,
    motion_bins: np.ndarray | None = None,
) -> list[tuple[float, float, str]]:
    """Group transcript words into compact sentence-level timestamped lines for LLM context."""
    if not transcript:
        return []

    audio_hi = float(np.percentile(audio_rms, 85)) if (audio_rms is not None and len(audio_rms) > 5) else 999.0
    motion_hi = float(np.percentile(motion_bins, 85)) if (motion_bins is not None and len(motion_bins) > 5) else 999.0

    lines: list[tuple[float, float, str]] = []
    cur: list[WordToken] = []

    def _flush() -> None:
        if not cur:
            return
        st = cur[0].start
        en = cur[-1].end
        text = " ".join(w.text for w in cur).strip()
        tags: list[str] = []
        b0 = max(0, int(st / 0.5))
        b1 = max(b0 + 1, int(math.ceil(en / 0.5)))
        if audio_rms is not None and b0 < len(audio_rms):
            if float(np.max(audio_rms[b0 : min(len(audio_rms), b1)])) >= audio_hi:
                tags.append("громко/эмоция")
        if motion_bins is not None and b0 < len(motion_bins):
            if float(np.max(motion_bins[b0 : min(len(motion_bins), b1)])) >= motion_hi:
                tags.append("экшен")
        tag_str = f" [{' · '.join(tags)}]" if tags else ""
        lines.append((st, en, f"[{st:.1f}-{en:.1f}] {text}{tag_str}"))

    for w in transcript:
        if cur:
            prev = cur[-1]
            pause = w.start - prev.end
            ended = prev.text.rstrip().endswith((".", "!", "?", "…"))
            if len(cur) >= 18 or pause >= 0.75 or (ended and len(cur) >= 5):
                _flush()
                cur = []
        cur.append(w)
    _flush()
    return lines


def _is_clip_dict(obj: Any) -> bool:
    if not isinstance(obj, dict):
        return False
    has_s = any(k in obj for k in ("start", "start_time", "start_sec", "start_seconds", "from", "begin"))
    has_e = any(k in obj for k in ("end", "end_time", "end_sec", "end_seconds", "to", "finish"))
    return has_s and has_e


def _extract_from_parsed(parsed: Any) -> list[dict[str, Any]]:
    if isinstance(parsed, dict):
        for key in ("clips", "moments", "highlights", "segments", "items", "results", "data"):
            val = parsed.get(key)
            if isinstance(val, list):
                found = [x for x in val if _is_clip_dict(x)]
                if found:
                    return found
        # Single clip object returned directly
        if _is_clip_dict(parsed):
            return [parsed]
        # Any nested list of clip dicts
        for val in parsed.values():
            if isinstance(val, list):
                found = [x for x in val if _is_clip_dict(x)]
                if found:
                    return found
    if isinstance(parsed, list):
        found = [x for x in parsed if _is_clip_dict(x)]
        if found:
            return found
    return []


def _extract_json_clips(raw_text: str) -> list[dict[str, Any]]:
    """Resiliently parse clip list from LLM responses (handles <think>, fences, prose, trailing commas, truncation)."""
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("Модель вернула пустой ответ")

    # 1. Strip <think>...</think> blocks emitted by reasoning models
    text_no_think = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()
    if text_no_think:
        text = text_no_think

    # 2. Gather candidate JSON strings (fenced blocks first, then cleaned full text)
    candidates: list[str] = []
    for m in re.finditer(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE):
        candidates.append(m.group(1).strip())
    candidates.append(text)

    decoder = json.JSONDecoder()
    for cand in candidates:
        # Remove trailing commas before } or ]
        clean = re.sub(r",\s*([}\]])", r"\1", cand)
        try:
            items = _extract_from_parsed(json.loads(clean))
            if items:
                return items
        except json.JSONDecodeError:
            pass

        # Scan every '{' or '[' with raw_decode (survives prose before/after AND truncated arrays!)
        salvaged: list[dict[str, Any]] = []
        pos = 0
        n = len(clean)
        while pos < n:
            idx_obj = clean.find("{", pos)
            idx_arr = clean.find("[", pos)
            starts = [i for i in (idx_obj, idx_arr) if i != -1]
            if not starts:
                break
            st = min(starts)
            try:
                obj, end_pos = decoder.raw_decode(clean, st)
                found = _extract_from_parsed(obj)
                if found:
                    if len(found) > 1 or (isinstance(obj, dict) and not _is_clip_dict(obj)):
                        return found
                    salvaged.extend(found)
                pos = max(st + 1, end_pos)
            except json.JSONDecodeError:
                pos = st + 1
        if salvaged:
            return salvaged

    preview = re.sub(r"\s+", " ", text)[:100]
    raise ValueError(f"Модель вернула ответ не в формате JSON (начало: «{preview}»)")


def _snap_to_words(transcript: list[WordToken], start: float, end: float, duration: float) -> tuple[float, float]:
    """Snap LLM timestamps to clean WordToken edges so clips never cut mid-word."""
    if not transcript:
        return round(max(0.0, start), 2), round(min(duration, end), 2)

    # Nearest word start <= start + 1.2s
    best_s = start
    min_ds = 999.0
    for w in transcript:
        d = abs(w.start - start)
        if d < min_ds and d <= 2.5:
            min_ds = d
            best_s = max(0.0, w.start - 0.12)

    best_e = end
    min_de = 999.0
    for w in transcript:
        d = abs(w.end - end)
        if d < min_de and d <= 2.5:
            min_de = d
            best_e = min(duration, w.end + 0.18)

    if best_e <= best_s + 2.0:
        best_s = max(0.0, min(duration - 3.0, start))
        best_e = min(duration, max(best_s + 3.0, end))

    return round(best_s, 2), round(best_e, 2)


def select_clips_with_llm(
    *,
    transcript: list[WordToken],
    duration: float,
    min_duration: float,
    max_duration: float,
    clip_count: int,
    clip_profile: ClipProfile,
    settings: AiSettings,
    audio_rms: np.ndarray | None = None,
    motion_bins: np.ndarray | None = None,
    custom_prompt: str | None = None,
    compiled_segments: list[dict[str, Any]] | None = None,
    progress_cb: Callable[[float, str], None] | None = None,
    cancel_check: CancelCheck | None = None,
) -> list[dict[str, Any]]:
    """Ask an OpenAI-compatible LLM to pick the highest-retention clips from the transcript."""
    check_cancelled(cancel_check)
    if not transcript:
        raise ValueError("Нет расшифровки речи — ИИ-анализ текста невозможен")

    lines = _build_timestamped_lines(transcript, audio_rms=audio_rms, motion_bins=motion_bins)
    if not lines:
        raise ValueError("Пустая расшифровка речи")

    multi_seg = bool(compiled_segments and len(compiled_segments) > 1)
    if multi_seg and compiled_segments:
        annotated: list[tuple[float, float, str]] = []
        last_seg_idx = -1
        for st, en, txt in lines:
            mid = (st + en) * 0.5
            seg_idx = next(
                (
                    i
                    for i, s in enumerate(compiled_segments)
                    if float(s["proj_start"]) - 0.2 <= mid <= float(s["proj_end"]) + 0.2
                ),
                -1,
            )
            if seg_idx != -1 and seg_idx != last_seg_idx:
                s = compiled_segments[seg_idx]
                vod_lbl = fmt_hms(float(s.get("vod_start") or 0))
                annotated.append(
                    (
                        float(s["proj_start"]),
                        float(s["proj_start"]),
                        f"=== ФРАГМЕНТ #{seg_idx + 1} (стрим {vod_lbl}, границы {float(s['proj_start']):.1f}-{float(s['proj_end']):.1f}с) ===",
                    )
                )
                last_seg_idx = seg_idx
            annotated.append((st, en, txt))
        lines = annotated

    # Split very long transcripts into chunks <= ~24,000 chars so any model context fits cleanly
    max_chars = 24000
    chunks: list[list[tuple[float, float, str]]] = []
    cur_chunk: list[tuple[float, float, str]] = []
    cur_len = 0
    for item in lines:
        ln_len = len(item[2]) + 1
        if cur_chunk and cur_len + ln_len > max_chars:
            chunks.append(cur_chunk)
            # Keep 3-line overlap so clips crossing chunk borders aren't missed
            cur_chunk = cur_chunk[-3:]
            cur_len = sum(len(x[2]) + 1 for x in cur_chunk)
        cur_chunk.append(item)
        cur_len += ln_len
    if cur_chunk:
        chunks.append(cur_chunk)

    profile_hint = {
        "podcast": "Видео — подкаст/интервью. Ищи острые мысли, инсайты, истории, споры, сильные советы и эмоциональные моменты.",
        "gameplay": "Видео — геймплей/стрим. Ищи эмоциональные реакции, клатчи, смешные фейлы, резкие повороты и моменты с пометкой [экшен] или [громко/эмоция].",
        "auto": "Ищи самые цепляющие, эмоциональные, полезные или неожиданные моменты, которые удержат зрителя в Shorts / Reels / TikTok.",
    }.get(clip_profile, "")

    extra_user = f"\nДополнительное пожелание пользователя: {custom_prompt.strip()}" if (custom_prompt and custom_prompt.strip()) else ""

    seg_rule = (
        "\n6. ВАЖНО: видео состоит из нескольких несвязанных фрагментов стрима (разделены === ФРАГМЕНТ ===). "
        "Каждый клип должен целиком лежать ВНУТРИ одного фрагмента и НЕ пересекать границы между ними."
        if multi_seg
        else ""
    )

    system_prompt = (
        "Ты — профессиональный режиссёр монтажа коротких вертикальных видео (Shorts, Reels, TikTok).\n"
        "Твоя задача: по расшифровке видео с таймкодами в секундах [start-end] выбрать самые интересные, "
        "виральные и самодостаточные фрагменты.\n"
        "Правила отбора:\n"
        "1. Сильный хук в первых 2–3 секундах (вопрос, яркое утверждение, эмоция, конфликт или интрига).\n"
        "2. Законченная мысль — не обрывай клип на полуслове.\n"
        "3. Фрагменты НЕ должны пересекаться между собой.\n"
        "4. Длительность каждого клипа строго в заданном диапазоне (в секундах).\n"
        "5. Верни ТОЛЬКО валидный JSON без лишнего текста в формате:\n"
        '{"clips": [{"start": 12.4, "end": 48.2, "title": "Короткий цепляющий заголовок до 42 символов", "score": 94, "reason": "1 короткая фраза почему момент зацепит зрителя"}]}'
        + seg_rule
    )

    per_chunk_count = max(2, int(math.ceil(clip_count / len(chunks))) + (1 if len(chunks) > 1 else 0))
    raw_picks: list[dict[str, Any]] = []

    for c_idx, chunk in enumerate(chunks):
        check_cancelled(cancel_check)
        if progress_cb:
            pct = 10.0 + (c_idx / len(chunks)) * 75.0
            part_lbl = f" (часть {c_idx + 1}/{len(chunks)})" if len(chunks) > 1 else ""
            progress_cb(pct, f"ИИ ({settings.model}) анализирует смысл расшифровки{part_lbl}…")

        transcript_text = "\n".join(x[2] for x in chunk)
        user_prompt = (
            f"{profile_hint}{extra_user}\n"
            f"Общая длительность видео: {duration:.1f} сек ({_fmt_sec(duration)}).\n"
            f"Выбери до {per_chunk_count} лучших непересекающихся фрагментов длительностью от {int(min_duration)} до {int(max_duration)} секунд каждый.\n"
            f"Используй секунды из квадратных скобок [start-end] точно.\n\n"
            f"РАСШИФРОВКА:\n{transcript_text}"
        )

        items: list[dict[str, Any]] = []
        last_err: Exception | None = None
        for attempt in range(2):
            check_cancelled(cancel_check)
            try:
                reply, _ = _http_chat_completion(
                    settings,
                    [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    max_tokens=4096,
                    prefer_json=(attempt == 0),
                )
                items = _extract_json_clips(reply)
                if items:
                    last_err = None
                    break
            except Exception as exc:
                last_err = exc
                if progress_cb and attempt == 0:
                    progress_cb(pct + 4.0, f"Повторный запрос к ИИ ({settings.model})…")
        if last_err is not None and not items:
            raise last_err
        raw_picks.extend(items)

    if progress_cb:
        progress_cb(90.0, "Привязка границ ИИ-клипов к таймкодам слов…")

    # Validate, snap to word edges, deduplicate & NMS
    normalized: list[dict[str, Any]] = []
    for item in raw_picks:
        st_raw = next((item[k] for k in ("start", "start_time", "start_sec", "start_seconds", "from", "begin") if k in item), None)
        en_raw = next((item[k] for k in ("end", "end_time", "end_sec", "end_seconds", "to", "finish") if k in item), None)
        st = _parse_time_val(st_raw)
        en = _parse_time_val(en_raw)
        if st is None or en is None:
            continue
        st = max(0.0, min(duration - 2.0, st))
        en = max(st + 2.0, min(duration, en))

        # Gently clamp overly long clips while allowing reasonable LLM flexibility
        if en - st > max_duration + 12.0:
            en = min(duration, st + max_duration)
        if en - st < max(5.0, min_duration * 0.45):
            en = min(duration, st + min_duration)

        st, en = _snap_to_words(transcript, st, en, duration)
        if multi_seg and compiled_segments:
            # Clamp interval strictly inside the single compiled segment with largest overlap
            best_seg = max(
                compiled_segments,
                key=lambda s: max(0.0, min(en, float(s["proj_end"])) - max(st, float(s["proj_start"]))),
            )
            st = round(max(float(best_seg["proj_start"]), st), 2)
            en = round(min(float(best_seg["proj_end"]), en), 2)
        if en - st < 4.0:
            continue

        raw_score = item.get("score") or item.get("rating") or item.get("virality") or 85
        try:
            score = int(round(float(raw_score)))
            if score <= 10:
                score *= 10
        except Exception:
            score = 85
        score = max(55, min(99, score))

        title = str(item.get("title") or item.get("headline") or item.get("name") or item.get("hook") or "").strip()[:48]
        reason = str(item.get("reason") or item.get("why") or item.get("explanation") or item.get("description") or "").strip()[:140]
        normalized.append(
            {
                "start": st,
                "end": en,
                "score": score,
                "title": title,
                "reason": reason,
            }
        )

    if not normalized:
        raise ValueError("Нейросеть не вернула валидных интервалов")

    normalized.sort(key=lambda x: x["score"], reverse=True)
    chosen: list[dict[str, Any]] = []
    for cand in normalized:
        overlaps = False
        for c in chosen:
            inter = max(0.0, min(cand["end"], c["end"]) - max(cand["start"], c["start"]))
            min_len = min(cand["end"] - cand["start"], c["end"] - c["start"])
            if min_len > 0 and (inter / min_len) > 0.2:
                overlaps = True
                break
        if not overlaps:
            chosen.append(cand)
        if len(chosen) >= max(1, clip_count):
            break

    return chosen
