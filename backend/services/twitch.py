from __future__ import annotations

import json
import math
import re
import shutil
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from config import FFMPEG_BIN, FFPROBE_BIN
from services.cancel import CancelCheck, ProcRegistrar, check_cancelled

TWITCH_GQL_URL = "https://gql.twitch.tv/gql"
TWITCH_PUBLIC_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko"
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

_VOD_RE = re.compile(
    r"(?:https?://)?(?:(?:www|m)\.)?twitch\.tv/(?:videos/(\d+)|[A-Za-z0-9_]+/video/(\d+))",
    re.IGNORECASE,
)
_CLIP_RE = re.compile(
    r"(?:https?://)?(?:clips\.twitch\.tv/([A-Za-z0-9_-]+)|(?:(?:www|m)\.)?twitch\.tv/[A-Za-z0-9_]+/clip/([A-Za-z0-9_-]+))",
    re.IGNORECASE,
)

# Emotes, laughter, clutch/hype expressions (RU + EN) for Twitch chat energy scoring
_HYPE_PATTERN = re.compile(
    r"(?:"
    r"\b(?:kekw|kek|lulw?|omegalul|icant|pog|poggers|pogchamp|pogcrazy|clutch|clip|insane|wtf|omg|holy|cinema|goat|rip|ez|gg|no\s*way|let'?s\s*go|w+|l+)\b"
    r"|(?:ахах|хаха|хпхп|ахаха|лол|ору+|ржу|жесть|клатч|клип|еба|ахуе|охуе|нихуя|пиздец|пздц|воу+|вау+|имба|легенда|красава|ура+|гг+|туда|сука|бля+)"
    r"|[!?]{3,}|\){3,}|\+{3,}"
    r")",
    re.IGNORECASE,
)


@dataclass
class ParsedTwitchUrl:
    kind: str  # "vod" | "clip"
    vod_id: str | None = None
    clip_slug: str | None = None
    start_hint: float | None = None


def parse_twitch_timestamp(raw: str | None) -> float | None:
    """Parse Twitch ?t=1h23m45s / 45m10s / 120s / 120 into seconds."""
    if not raw:
        return None
    s = raw.strip().lower()
    if s.isdigit():
        return float(int(s))
    m = re.fullmatch(r"(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?", s)
    if not m or not any(m.groups()):
        return None
    h = int(m.group(1) or 0)
    mn = int(m.group(2) or 0)
    sec = int(m.group(3) or 0)
    return float(h * 3600 + mn * 60 + sec)


def parse_twitch_url(url: str) -> ParsedTwitchUrl | None:
    raw = (url or "").strip()
    if not raw:
        return None
    parsed_qs = urllib.parse.parse_qs(urllib.parse.urlparse(raw).query)
    t_hint = parse_twitch_timestamp((parsed_qs.get("t") or [None])[0])

    m_vod = _VOD_RE.search(raw)
    if m_vod:
        vod_id = m_vod.group(1) or m_vod.group(2)
        return ParsedTwitchUrl(kind="vod", vod_id=vod_id, start_hint=t_hint)

    m_clip = _CLIP_RE.search(raw)
    if m_clip:
        slug = m_clip.group(1) or m_clip.group(2)
        return ParsedTwitchUrl(kind="clip", clip_slug=slug, start_hint=t_hint)

    return None


def fmt_hms(seconds: float) -> str:
    s = max(0, int(round(seconds)))
    h = s // 3600
    m = (s % 3600) // 60
    sec = s % 60
    if h > 0:
        return f"{h:02d}:{m:02d}:{sec:02d}"
    return f"{m:02d}:{sec:02d}"


def _gql_post(payload: Any, timeout: float = 16.0) -> Any:
    req = urllib.request.Request(
        TWITCH_GQL_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Client-ID": TWITCH_PUBLIC_CLIENT_ID,
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Twitch API HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Нет соединения с Twitch: {exc.reason}") from exc
    except TimeoutError as exc:
        raise RuntimeError("Таймаут запроса к Twitch") from exc


def fetch_twitch_vod_info(vod_id: str) -> dict[str, Any]:
    """Fetch VOD metadata via Twitch public GQL with yt-dlp fallback."""
    query = {
        "query": """
        query($id: ID!) {
          video(id: $id) {
            id
            title
            lengthSeconds
            viewCount
            createdAt
            previewThumbnailURL(width: 480, height: 270)
            owner {
              displayName
              login
            }
            game {
              displayName
            }
          }
        }
        """,
        "variables": {"id": vod_id},
    }
    try:
        data = _gql_post(query, timeout=12.0)
        video = (data.get("data") or {}).get("video")
        if video and int(video.get("lengthSeconds") or 0) > 0:
            owner = video.get("owner") or {}
            game = video.get("game") or {}
            return {
                "vod_id": str(video.get("id") or vod_id),
                "url": f"https://www.twitch.tv/videos/{vod_id}",
                "title": str(video.get("title") or f"Twitch VOD {vod_id}").strip(),
                "channel_name": str(owner.get("displayName") or owner.get("login") or "Twitch").strip(),
                "channel_login": str(owner.get("login") or "").strip(),
                "game_name": str(game.get("displayName") or "").strip(),
                "duration": float(video.get("lengthSeconds") or 0),
                "view_count": int(video.get("viewCount") or 0),
                "created_at": str(video.get("createdAt") or ""),
                "thumbnail_url": str(video.get("previewThumbnailURL") or ""),
            }
    except Exception:
        pass

    # Fallback via yt-dlp metadata extraction
    import yt_dlp

    url = f"https://www.twitch.tv/videos/{vod_id}"
    with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True}) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        raise ValueError("Не удалось получить данные о записи Twitch (возможно, VOD удалён или закрыт по подписке)")
    return {
        "vod_id": vod_id,
        "url": url,
        "title": str(info.get("title") or f"Twitch VOD {vod_id}").strip(),
        "channel_name": str(info.get("uploader") or info.get("channel") or "Twitch").strip(),
        "channel_login": str(info.get("uploader_id") or "").strip(),
        "game_name": "",
        "duration": float(info.get("duration") or 0.0),
        "view_count": int(info.get("view_count") or 0),
        "created_at": str(info.get("upload_date") or ""),
        "thumbnail_url": str(info.get("thumbnail") or ""),
    }


_CHAT_QUERY = """
query($videoID: ID!, $offset: Int!) {
  video(id: $videoID) {
    comments(contentOffsetSeconds: $offset) {
      edges {
        node {
          contentOffsetSeconds
          message {
            fragments {
              text
            }
          }
        }
      }
    }
  }
}
"""


def _fetch_chat_probes(
    vod_id: str,
    offsets: list[int],
    cancel_check: CancelCheck | None = None,
) -> dict[int, list[tuple[float, str]]]:
    """Batch-fetch Twitch VOD chat samples around each offset (30 probes per HTTP POST)."""
    out: dict[int, list[tuple[float, str]]] = {}
    batch_size = 30
    for i in range(0, len(offsets), batch_size):
        check_cancelled(cancel_check)
        chunk = offsets[i : i + batch_size]
        payload = [
            {"query": _CHAT_QUERY, "variables": {"videoID": vod_id, "offset": int(off)}}
            for off in chunk
        ]
        try:
            resp_list = _gql_post(payload, timeout=20.0)
        except Exception:
            continue
        if not isinstance(resp_list, list):
            continue
        for off, item in zip(chunk, resp_list):
            if not isinstance(item, dict):
                continue
            edges = (((item.get("data") or {}).get("video") or {}).get("comments") or {}).get("edges") or []
            msgs: list[tuple[float, str]] = []
            seen: set[tuple[int, str]] = set()
            for e in edges:
                node = (e or {}).get("node") or {}
                t_val = node.get("contentOffsetSeconds")
                if t_val is None:
                    continue
                t_f = float(t_val)
                frags = ((node.get("message") or {}).get("fragments")) or []
                txt = "".join(str(f.get("text") or "") for f in frags if isinstance(f, dict)).strip()
                txt = re.sub(r"\s+", " ", txt)
                if not txt:
                    continue
                key = (int(t_f), txt[:24].lower())
                if key in seen:
                    continue
                seen.add(key)
                msgs.append((t_f, txt))
            out[off] = msgs
    return out


def _is_hype_message(text: str) -> bool:
    if _HYPE_PATTERN.search(text):
        return True
    letters = [c for c in text if c.isalpha()]
    if len(letters) >= 5:
        upper_ratio = sum(1 for c in letters if c.isupper()) / len(letters)
        if upper_ratio >= 0.72:
            return True
    return False


def _score_probe_window(
    probe_offset: int,
    msgs: list[tuple[float, str]],
) -> dict[str, Any]:
    """Compute local message velocity, hype boost, exact burst peak time, and sample lines."""
    # Filter strictly to messages near this probe so sparse/dead regions don't leak faraway bursts
    local = [(t, txt) for t, txt in msgs if probe_offset - 50 <= t <= probe_offset + 95]
    if not local:
        return {
            "offset": probe_offset,
            "peak_time": float(probe_offset),
            "msg_count": 0,
            "msg_rate": 0.0,
            "raw_score": 0.0,
            "samples": [],
        }

    local.sort(key=lambda x: x[0])
    t_min = local[0][0]
    t_max = local[-1][0]
    span = max(8.0, t_max - t_min)

    # Also find the densest 16-second burst inside this probe to pinpoint exact reaction peak
    best_burst_count = 0
    best_burst_t = float(probe_offset)
    best_burst_msgs: list[str] = []
    n = len(local)
    r = 0
    for l in range(n):
        while r < n and local[r][0] - local[l][0] <= 16.0:
            r += 1
        cnt = r - l
        if cnt > best_burst_count:
            best_burst_count = cnt
            best_burst_t = (local[l][0] + local[r - 1][0]) * 0.5
            best_burst_msgs = [local[k][1] for k in range(l, r)]

    burst_rate = best_burst_count / 16.0
    avg_rate = n / span
    eff_rate = max(avg_rate, burst_rate * 0.85)

    hype_hits = sum(1 for txt in best_burst_msgs if _is_hype_message(txt))
    hype_ratio = hype_hits / max(1, len(best_burst_msgs))
    raw_score = eff_rate * (1.0 + 0.70 * min(1.5, hype_ratio * 2.0))

    # Pick 3 distinct expressive sample messages from the burst
    samples: list[str] = []
    seen_s: set[str] = set()
    ordered_burst = sorted(best_burst_msgs, key=lambda s: (1 if _is_hype_message(s) else 0, min(len(s), 48)), reverse=True)
    for s in ordered_burst:
        if len(s) < 2 or s.startswith("!"):
            continue
        clean = s[:56] + ("…" if len(s) > 56 else "")
        low = clean.lower()
        if low in seen_s:
            continue
        seen_s.add(low)
        samples.append(clean)
        if len(samples) >= 3:
            break

    return {
        "offset": probe_offset,
        "peak_time": round(best_burst_t, 1),
        "msg_count": n,
        "msg_rate": round(eff_rate, 2),
        "raw_score": raw_score,
        "samples": samples,
    }


def analyze_twitch_vod_chat(
    *,
    vod_id: str,
    duration: float,
    range_start: float = 0.0,
    range_end: float | None = None,
    max_peaks: int = 10,
    target_clip_duration: float = 45.0,
    progress_cb: Callable[[float, str], None] | None = None,
    cancel_check: CancelCheck | None = None,
) -> dict[str, Any]:
    """2-pass coarse-to-fine batched Twitch VOD chat hype scanner (~2–4 seconds even for 10h streams)."""
    check_cancelled(cancel_check)
    r_start = max(0.0, min(max(0.0, duration - 10.0), float(range_start)))
    r_end = duration if range_end is None else max(r_start + 10.0, min(duration, float(range_end)))
    span = max(10.0, r_end - r_start)

    # Pass 1: coarse evenly-spaced probes across the whole span (up to 90 probes = 3 HTTP POSTs)
    if span <= 900:
        n_probes = max(8, min(30, int(span // 30)))
    elif span <= 3600:
        n_probes = 60
    else:
        n_probes = 90

    step = span / max(1, n_probes)
    coarse_offsets = sorted({
        int(round(r_start + step * (i + 0.5)))
        for i in range(n_probes)
        if r_start + step * (i + 0.5) < r_end - 5
    })

    if progress_cb:
        progress_cb(15.0, f"Сканирование чата Twitch ({len(coarse_offsets)} точек)…")

    coarse_raw = _fetch_chat_probes(vod_id, coarse_offsets, cancel_check=cancel_check)
    scored: list[dict[str, Any]] = []
    total_msgs = 0
    for off in coarse_offsets:
        msgs = coarse_raw.get(off, [])
        total_msgs += len(msgs)
        scored.append(_score_probe_window(off, msgs))

    # Build 96-bucket normalized hype curve across [0 .. duration]
    num_buckets = 96
    curve_raw = [0.0] * num_buckets
    for item in scored:
        b = min(num_buckets - 1, max(0, int((item["offset"] / max(1.0, duration)) * num_buckets)))
        if item["raw_score"] > curve_raw[b]:
            curve_raw[b] = item["raw_score"]

    # Pass 2: refine around top 10 hotspots on long VODs (step > 90s)
    if step > 90.0 and total_msgs >= 15:
        check_cancelled(cancel_check)
        top_hotspots = sorted([s for s in scored if s["raw_score"] > 0], key=lambda x: x["raw_score"], reverse=True)[:10]
        refine_offsets_set: set[int] = set()
        delta = min(110, max(35, int(step * 0.32)))
        for hs in top_hotspots:
            for d in (-delta, delta):
                cand = int(round(hs["offset"] + d))
                if r_start + 5 <= cand <= r_end - 10 and cand not in coarse_raw:
                    refine_offsets_set.add(cand)
        refine_offsets = sorted(refine_offsets_set)[:30]
        if refine_offsets:
            if progress_cb:
                progress_cb(65.0, "Уточнение пиков активности чата…")
            refine_raw = _fetch_chat_probes(vod_id, refine_offsets, cancel_check=cancel_check)
            for off in refine_offsets:
                msgs = refine_raw.get(off, [])
                total_msgs += len(msgs)
                item = _score_probe_window(off, msgs)
                scored.append(item)
                b = min(num_buckets - 1, max(0, int((item["offset"] / max(1.0, duration)) * num_buckets)))
                if item["raw_score"] > curve_raw[b]:
                    curve_raw[b] = item["raw_score"]

    max_curve = max(curve_raw) if curve_raw else 0.0
    if max_curve > 1e-6:
        hype_curve = [round(min(1.0, v / max_curve), 3) for v in curve_raw]
    else:
        hype_curve = [0.0] * num_buckets

    # Non-maximum suppression to pick distinct peak windows
    positive = [s for s in scored if s["msg_count"] >= 3 and s["raw_score"] > 0.05]
    positive.sort(key=lambda x: x["raw_score"], reverse=True)

    win_dur = max(50.0, min(95.0, float(target_clip_duration) + 30.0))
    min_sep = max(win_dur * 1.15, 75.0)
    max_raw = positive[0]["raw_score"] if positive else 1.0

    peaks: list[dict[str, Any]] = []
    for item in positive:
        pt = float(item["peak_time"])
        if any(abs(pt - p["peak_time"]) < min_sep for p in peaks):
            continue
        # Chat reacts 5–15s AFTER the highlight happens -> bias window 68% before peak, 32% after
        w_start = max(r_start, pt - win_dur * 0.68)
        w_end = min(r_end, w_start + win_dur)
        w_start = max(r_start, w_end - win_dur)

        rel = item["raw_score"] / max(max_raw, 1e-5)
        score = int(round(max(55, min(99, 58 + rel * 41))))
        label = item["samples"][0] if item["samples"] else f"Пик чата · {fmt_hms(pt)}"

        peaks.append(
            {
                "id": f"pk_{int(round(pt))}",
                "peak_time": round(pt, 1),
                "start": round(w_start, 1),
                "end": round(w_end, 1),
                "score": score,
                "msg_rate": item["msg_rate"],
                "label": label,
                "sample_messages": item["samples"],
            }
        )
        if len(peaks) >= max_peaks:
            break

    if progress_cb:
        progress_cb(100.0, f"Найдено {len(peaks)} пиков активности чата")

    return {
        "has_chat": len(peaks) > 0,
        "total_sampled_messages": total_msgs,
        "hype_curve": hype_curve,
        "peaks": peaks,
    }


def inspect_twitch_vod(url: str, *, clip_count: int = 5, max_clip_duration: float = 55.0) -> dict[str, Any]:
    """Quick inspection endpoint for UI: metadata + chat hype peaks."""
    parsed = parse_twitch_url(url)
    if not parsed or parsed.kind != "vod" or not parsed.vod_id:
        raise ValueError("Укажите ссылку на запись стрима Twitch (twitch.tv/videos/...)")

    meta = fetch_twitch_vod_info(parsed.vod_id)
    duration = float(meta["duration"])
    chat = analyze_twitch_vod_chat(
        vod_id=meta["vod_id"],
        duration=duration,
        max_peaks=max(10, clip_count + 4),
        target_clip_duration=max_clip_duration,
    )

    if duration <= 900:
        rec_mode = "full"
    elif chat["has_chat"]:
        rec_mode = "chat_peaks"
    else:
        rec_mode = "range"

    return {
        **meta,
        "start_hint": parsed.start_hint,
        "has_chat": chat["has_chat"],
        "total_sampled_messages": chat["total_sampled_messages"],
        "hype_curve": chat["hype_curve"],
        "peaks": chat["peaks"],
        "recommended_mode": rec_mode,
    }


def _parse_hls_manifest(m3u8_url: str) -> list[dict[str, Any]]:
    req = urllib.request.Request(m3u8_url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20.0) as resp:
        text = resp.read().decode("utf-8", errors="replace")

    segments: list[dict[str, Any]] = []
    cur_t = 0.0
    pending_dur: float | None = None
    cur_init_url: str | None = None

    for raw_ln in text.splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        if ln.startswith("#EXT-X-MAP:"):
            m = re.search(r'URI="([^"]+)"', ln)
            if m:
                cur_init_url = urllib.parse.urljoin(m3u8_url, m.group(1))
        elif ln.startswith("#EXTINF:"):
            try:
                pending_dur = float(ln.split(":", 1)[1].split(",", 1)[0])
            except ValueError:
                pending_dur = 10.0
        elif not ln.startswith("#") and pending_dur is not None:
            seg_url = urllib.parse.urljoin(m3u8_url, ln)
            segments.append(
                {
                    "start": cur_t,
                    "end": cur_t + pending_dur,
                    "dur": pending_dur,
                    "url": seg_url,
                    "init_url": cur_init_url,
                }
            )
            cur_t += pending_dur
            pending_dur = None

    return segments


def _probe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [
            FFPROBE_BIN,
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            str(path),
        ],
        text=True,
    )
    data = json.loads(out)
    return float((data.get("format") or {}).get("duration") or 0.0)


def _download_bytes(url: str, timeout: float = 25.0) -> bytes:
    last_err: Exception | None = None
    for _ in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last_err = exc
    raise RuntimeError(f"Не удалось скачать сегмент Twitch: {last_err}")


def _merge_windows(windows: list[dict[str, Any]], gap_sec: float = 15.0) -> list[dict[str, Any]]:
    ordered = sorted(windows, key=lambda w: float(w["start"]))
    merged: list[dict[str, Any]] = []
    for w in ordered:
        st = float(w["start"])
        en = float(w["end"])
        if en <= st + 1.0:
            continue
        if merged and st <= merged[-1]["end"] + gap_sec:
            merged[-1]["end"] = max(merged[-1]["end"], en)
            if float(w.get("score") or 0) > float(merged[-1].get("score") or 0):
                merged[-1]["score"] = w.get("score")
                merged[-1]["label"] = w.get("label") or merged[-1].get("label")
                merged[-1]["peak_time"] = w.get("peak_time") or merged[-1].get("peak_time")
        else:
            merged.append(
                {
                    "start": st,
                    "end": en,
                    "peak_time": w.get("peak_time", (st + en) * 0.5),
                    "score": w.get("score", 85),
                    "label": w.get("label", ""),
                }
            )
    return merged


def download_twitch_vod_windows(
    *,
    url: str,
    dest_dir: Path,
    windows: list[dict[str, Any]],
    max_height: int = 1080,
    progress_cb: Callable[[float, str], None] | None = None,
    cancel_check: CancelCheck | None = None,
    register_proc: ProcRegistrar | None = None,
) -> tuple[Path, str, list[dict[str, Any]]]:
    """Download ONLY requested time windows from a Twitch HLS VOD in parallel and assemble a seamless source.mp4."""
    import yt_dlp

    check_cancelled(cancel_check)
    dest_dir.mkdir(parents=True, exist_ok=True)
    merged_windows = _merge_windows(windows)
    if not merged_windows:
        raise ValueError("Не заданы интервалы для скачивания Twitch VOD")

    if progress_cb:
        progress_cb(3.0, "Получение HLS-потока Twitch (до 1080p)…")

    with yt_dlp.YoutubeDL(
        {
            "format": f"best[height<={max_height}]/best",
            "quiet": True,
            "no_warnings": True,
        }
    ) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info or not info.get("url"):
        raise RuntimeError("Не удалось получить видеопоток Twitch VOD (возможно, запись доступна только подписчикам)")

    title = str(info.get("title") or "Twitch VOD").strip()
    m3u8_url = str(info["url"])
    check_cancelled(cancel_check)

    if progress_cb:
        progress_cb(8.0, "Чтение плейлиста записи стрима…")

    all_segs = _parse_hls_manifest(m3u8_url)
    if not all_segs:
        raise RuntimeError("Плейлист Twitch VOD пуст или имеет неподдерживаемый формат")

    # Map each window -> contiguous list of HLS segments
    window_plans: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
    unique_init_urls: set[str] = set()
    total_seg_count = 0
    for w in merged_windows:
        ws, we = float(w["start"]), float(w["end"])
        segs = [s for s in all_segs if s["end"] > ws and s["start"] < we]
        if not segs:
            continue
        for s in segs:
            if s["init_url"]:
                unique_init_urls.add(s["init_url"])
        window_plans.append((w, segs))
        total_seg_count += len(segs)

    if not window_plans or total_seg_count == 0:
        raise ValueError("Выбранные интервалы выходят за пределы длительности записи Twitch")

    work_dir = dest_dir / "_twitch_tmp"
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        # 1. Fetch fMP4 init segments (if present)
        init_cache: dict[str, bytes] = {}
        for iu in unique_init_urls:
            check_cancelled(cancel_check)
            init_cache[iu] = _download_bytes(iu, timeout=20.0)

        # 2. Download all needed segments concurrently
        seg_tasks: list[tuple[int, int, dict[str, Any]]] = []
        for w_idx, (_, segs) in enumerate(window_plans):
            for s_idx, seg in enumerate(segs):
                seg_tasks.append((w_idx, s_idx, seg))

        downloaded_bytes: dict[tuple[int, int], bytes] = {}
        done_cnt = 0

        def _fetch_one(task: tuple[int, int, dict[str, Any]]) -> tuple[int, int, bytes]:
            check_cancelled(cancel_check)
            w_i, s_i, seg = task
            data = _download_bytes(seg["url"], timeout=30.0)
            return w_i, s_i, data

        with ThreadPoolExecutor(max_workers=6) as pool:
            futures = [pool.submit(_fetch_one, t) for t in seg_tasks]
            for fut in as_completed(futures):
                check_cancelled(cancel_check)
                w_i, s_i, data = fut.result()
                downloaded_bytes[(w_i, s_i)] = data
                done_cnt += 1
                if progress_cb:
                    pct = 10.0 + (done_cnt / max(1, total_seg_count)) * 75.0
                    progress_cb(
                        pct,
                        f"Скачивание фрагментов Twitch: {done_cnt}/{total_seg_count} ({len(window_plans)} уч.)…",
                    )

        check_cancelled(cancel_check)
        if progress_cb:
            progress_cb(88.0, "Сборка видеофайла из фрагментов Twitch…")

        # 3. Remux each window into a clean timestamp-zeroed MP4 slice (handles fMP4 + TS + exact sub-trim for single range)
        single_window = len(window_plans) == 1
        slice_paths: list[Path] = []
        segment_map: list[dict[str, Any]] = []
        cursor_sec = 0.0

        for w_idx, (w_meta, segs) in enumerate(window_plans):
            check_cancelled(cancel_check)
            # Group contiguous segments sharing the same init_url (handles mid-stream discontinuities safely)
            sub_groups: list[tuple[str | None, list[bytes]]] = []
            for s_idx, seg in enumerate(segs):
                iu = seg["init_url"]
                chunk_data = downloaded_bytes[(w_idx, s_idx)]
                if sub_groups and sub_groups[-1][0] == iu:
                    sub_groups[-1][1].append(chunk_data)
                else:
                    sub_groups.append((iu, [chunk_data]))

            sub_mp4s: list[Path] = []
            for g_idx, (iu, blobs) in enumerate(sub_groups):
                is_fmp4 = bool(iu and init_cache.get(iu))
                raw_p = work_dir / f"w{w_idx:02d}_g{g_idx:02d}.{'mp4' if is_fmp4 else 'ts'}"
                with open(raw_p, "wb") as fh:
                    if is_fmp4 and iu:
                        fh.write(init_cache[iu])
                    for b in blobs:
                        fh.write(b)

                sub_out = work_dir / f"w{w_idx:02d}_g{g_idx:02d}_clean.mp4"
                cmd = [
                    FFMPEG_BIN,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-i",
                    str(raw_p),
                    "-c",
                    "copy",
                    *([] if is_fmp4 else ["-bsf:a", "aac_adtstoasc"]),
                    "-avoid_negative_ts",
                    "make_zero",
                    str(sub_out),
                ]
                proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
                if register_proc:
                    register_proc(proc)
                try:
                    _, err = proc.communicate()
                finally:
                    if register_proc:
                        register_proc(None)
                check_cancelled(cancel_check)
                if proc.returncode != 0:
                    raise RuntimeError(f"Ошибка сборки фрагмента Twitch: {err[:240]}")
                sub_mp4s.append(sub_out)
                raw_p.unlink(missing_ok=True)

            win_mp4 = work_dir / f"slice_{w_idx:02d}.mp4"
            if len(sub_mp4s) == 1:
                if single_window:
                    # Trim gently if single manual range was requested and excess > 8s
                    seg_start_t = float(segs[0]["start"])
                    seg_end_t = float(segs[-1]["end"])
                    req_s = float(w_meta["start"])
                    req_e = float(w_meta["end"])
                    trim_ss = max(0.0, req_s - seg_start_t)
                    trim_dur = max(1.0, req_e - req_s)
                    if trim_ss > 1.5 or (seg_end_t - req_e) > 2.5:
                        cmd = [
                            FFMPEG_BIN,
                            "-hide_banner",
                            "-loglevel",
                            "error",
                            "-y",
                            "-ss",
                            f"{trim_ss:.3f}",
                            "-i",
                            str(sub_mp4s[0]),
                            "-t",
                            f"{trim_dur:.3f}",
                            "-c",
                            "copy",
                            "-avoid_negative_ts",
                            "make_zero",
                            "-movflags",
                            "+faststart",
                            str(win_mp4),
                        ]
                        subprocess.run(cmd, check=True)
                    else:
                        shutil.move(str(sub_mp4s[0]), str(win_mp4))
                else:
                    shutil.move(str(sub_mp4s[0]), str(win_mp4))
            else:
                clist = work_dir / f"w{w_idx:02d}_concat.txt"
                clist.write_text(
                    "\n".join(f"file '{p.resolve().as_posix()}'" for p in sub_mp4s),
                    encoding="utf-8",
                )
                subprocess.run(
                    [
                        FFMPEG_BIN,
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-y",
                        "-f",
                        "concat",
                        "-safe",
                        "0",
                        "-i",
                        str(clist),
                        "-c",
                        "copy",
                        "-movflags",
                        "+faststart",
                        str(win_mp4),
                    ],
                    check=True,
                )

            dur_s = _probe_duration(win_mp4)
            actual_vod_start = float(w_meta["start"]) if single_window else float(segs[0]["start"])
            actual_vod_end = actual_vod_start + dur_s
            segment_map.append(
                {
                    "proj_start": round(cursor_sec, 3),
                    "proj_end": round(cursor_sec + dur_s, 3),
                    "vod_start": round(actual_vod_start, 2),
                    "vod_end": round(actual_vod_end, 2),
                    "peak_time": float(w_meta.get("peak_time", actual_vod_start + dur_s * 0.5)),
                    "score": int(w_meta.get("score") or 85),
                    "label": str(w_meta.get("label") or ""),
                }
            )
            cursor_sec += dur_s
            slice_paths.append(win_mp4)

        final_path = dest_dir / "source.mp4"
        if len(slice_paths) == 1:
            # Ensure faststart on final file
            subprocess.run(
                [
                    FFMPEG_BIN,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-i",
                    str(slice_paths[0]),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    str(final_path),
                ],
                check=True,
            )
        else:
            concat_all = work_dir / "concat_all.txt"
            concat_all.write_text(
                "\n".join(f"file '{p.resolve().as_posix()}'" for p in slice_paths),
                encoding="utf-8",
            )
            proc = subprocess.Popen(
                [
                    FFMPEG_BIN,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(concat_all),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    str(final_path),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
            if register_proc:
                register_proc(proc)
            try:
                _, err = proc.communicate()
            finally:
                if register_proc:
                    register_proc(None)
            check_cancelled(cancel_check)
            if proc.returncode != 0:
                raise RuntimeError(f"Ошибка объединения фрагментов Twitch: {err[:240]}")

        if progress_cb:
            progress_cb(100.0, f"Загружено {fmt_hms(cursor_sec)} из записи Twitch")

        return final_path, title, segment_map
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
