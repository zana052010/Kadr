from __future__ import annotations

import math
import re
import subprocess
import uuid
from pathlib import Path
from typing import Any, Callable

import numpy as np

from config import FFMPEG_BIN
from models import AspectMode, BannerConfig, Clip, ClipProfile, ClipScores, FacecamRect, SubtitleStyle, WordToken
from services.twitch import fmt_hms
from services.vision import VisionAnalysisResult, build_camera_track


def detect_scene_changes(video_path: str | Path, duration: float) -> list[float]:
    """Fallback low-res scene detection if VisionAnalysisResult wasn't passed."""
    sample_fps = 2.0 if duration <= 1200 else 1.0
    cmd = [
        FFMPEG_BIN,
        "-hide_banner",
        "-i",
        str(video_path),
        "-an",
        "-vf",
        f"fps={sample_fps},scale=320:-2,select='gt(scene,0.27)',showinfo",
        "-f",
        "null",
        "-",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        stderr = proc.stderr or ""
    except Exception:
        return []

    pts_matches = re.findall(r"pts_time:([0-9]+(?:\.[0-9]+)?)", stderr)
    return [float(x) for x in pts_matches]


def slice_words_for_clip(transcript: list[WordToken], start: float, end: float) -> list[WordToken]:
    result: list[WordToken] = []
    for w in transcript:
        if w.end > start + 0.02 and w.start < end - 0.02:
            result.append(
                WordToken(
                    id=uuid.uuid4().hex[:10],
                    text=w.text,
                    start=max(start, w.start),
                    end=min(end, max(w.end, max(start, w.start) + 0.04)),
                    confidence=w.confidence,
                )
            )
    return result


def _find_boundaries(transcript: list[WordToken], duration: float) -> list[float]:
    """Find natural sentence/pause boundaries so clips don't cut mid-phrase."""
    bounds = {0.0, round(duration, 2)}
    if not transcript:
        t = 0.0
        while t < duration:
            bounds.add(round(t, 2))
            t += 2.0
        return sorted(bounds)

    bounds.add(round(max(0.0, transcript[0].start - 0.25), 2))
    for i in range(len(transcript) - 1):
        cur = transcript[i]
        nxt = transcript[i + 1]
        gap = nxt.start - cur.end
        ends_sentence = cur.text.endswith((".", "!", "?", "…"))
        if ends_sentence or gap >= 0.42:
            split_t = cur.end + min(gap * 0.45, 0.22)
            bounds.add(round(min(duration, max(0.0, split_t)), 2))
    bounds.add(round(min(duration, transcript[-1].end + 0.35), 2))

    ordered = sorted(bounds)
    dense = [ordered[0]]
    for b in ordered[1:]:
        while b - dense[-1] > 8.0:
            dense.append(round(dense[-1] + 5.0, 2))
        dense.append(b)
    return dense


def _clip_title_from_words(words: list[WordToken], index: int) -> str:
    if not words:
        return f"Клип #{index:02d}"
    snippet = " ".join(w.text for w in words[:6]).strip()
    snippet = re.sub(r"\s+", " ", snippet)
    if len(snippet) > 42:
        snippet = snippet[:39].rstrip(" ,.;:") + "…"
    return snippet or f"Клип #{index:02d}"


def _find_containing_segment(
    st: float,
    en: float,
    compiled_segments: list[dict[str, Any]] | None,
) -> dict[str, Any] | None:
    if not compiled_segments or len(compiled_segments) <= 1:
        return None
    for seg in compiled_segments:
        if st >= float(seg["proj_start"]) - 0.15 and en <= float(seg["proj_end"]) + 0.15:
            return seg
    return None


def _clip_title_with_vod_time(
    base_title: str,
    st: float,
    en: float,
    compiled_segments: list[dict[str, Any]] | None,
) -> str:
    if not compiled_segments:
        return base_title
    mid = (st + en) * 0.5
    for seg in compiled_segments:
        ps = float(seg["proj_start"])
        pe = float(seg["proj_end"])
        if ps - 0.2 <= mid <= pe + 0.2:
            vod_t = float(seg["vod_start"]) + max(0.0, st - ps)
            tag = f"[{fmt_hms(vod_t)}]"
            if base_title.startswith("["):
                return base_title
            combined = f"{tag} {base_title}"
            return combined[:48] + ("…" if len(combined) > 48 else "")
    return base_title


def generate_heuristic_clips(
    *,
    project_id: str,
    video_path: str | Path,
    duration: float,
    audio_rms: np.ndarray,
    transcript: list[WordToken],
    vision: VisionAnalysisResult | None = None,
    min_duration: float = 20.0,
    max_duration: float = 55.0,
    clip_count: int = 5,
    aspect_mode: AspectMode = "9:16_crop",
    clip_profile: ClipProfile = "auto",
    default_style: SubtitleStyle | None = None,
    default_banner: BannerConfig | None = None,
    compiled_segments: list[dict[str, Any]] | None = None,
    progress_cb: Callable[[float, str], None] | None = None,
) -> list[Clip]:
    style = default_style or SubtitleStyle()
    banner = default_banner or BannerConfig()
    bin_sec = 0.5
    num_bins = max(1, int(math.ceil(duration / bin_sec)))
    vision_frames = vision.frames if vision else []
    facecam_rect = (vision.detected_facecam if vision and vision.detected_facecam else FacecamRect())

    # If the source video is already short, return 1 full clip
    if duration <= max(min_duration + 3.0, 12.0):
        clip_words = slice_words_for_clip(transcript, 0.0, duration)
        cam_track = build_camera_track(vision_frames, 0.0, duration)
        return [
            Clip(
                id=uuid.uuid4().hex[:12],
                project_id=project_id,
                title=_clip_title_from_words(clip_words, 1),
                start=0.0,
                end=round(duration, 2),
                selected=True,
                scores=ClipScores(total=92, audio=90, speech=92, vision=88, scenes=88),
                aspect_mode=aspect_mode,
                smart_track=True,
                camera_track=cam_track,
                facecam_rect=facecam_rect.model_copy(deep=True),
                words=clip_words,
                subtitle_style=style.model_copy(deep=True),
                banner=banner.model_copy(deep=True),
            )
        ]

    if vision is not None:
        scenes = vision.scene_times
    else:
        if progress_cb:
            progress_cb(15.0, "Анализ смен сцен и динамики…")
        scenes = detect_scene_changes(video_path, duration)

    if progress_cb:
        progress_cb(55.0, "Расчёт рейтинга моментов (звук + речь + картинка + сцены)…")

    # 1. Audio energy signal per bin [0..1]
    if len(audio_rms) < num_bins:
        rms_padded = np.pad(audio_rms, (0, num_bins - len(audio_rms)))
    else:
        rms_padded = audio_rms[:num_bins]
    p95 = float(np.percentile(rms_padded, 95)) if len(rms_padded) > 5 else float(np.max(rms_padded))
    p10 = float(np.percentile(rms_padded, 10)) if len(rms_padded) > 5 else 0.0
    denom = max(p95 - p10, 1e-5)
    audio_curve = np.clip((rms_padded - p10) / denom, 0.0, 1.0)
    mean_audio = float(np.mean(audio_curve))
    peak_curve = np.clip((audio_curve - mean_audio) * 1.8, 0.0, 1.0)
    audio_signal = np.clip(0.65 * audio_curve + 0.35 * peak_curve, 0.0, 1.0)

    # 2. Speech density + punctuation hooks per bin [0..1]
    word_counts = np.zeros(num_bins, dtype=np.float32)
    hook_counts = np.zeros(num_bins, dtype=np.float32)
    for w in transcript:
        b = min(num_bins - 1, max(0, int(w.start / bin_sec)))
        word_counts[b] += 1.0
        if w.text.endswith(("!", "?")):
            hook_counts[b] += 1.0
    speech_signal = np.clip(word_counts / 1.8, 0.0, 1.0)
    hook_signal = np.clip(hook_counts, 0.0, 1.0)

    # 3. Visual action & flash signal per bin [0..1]
    if vision is not None and len(vision.motion_bins) > 0:
        mb = vision.motion_bins[:num_bins]
        fb = vision.flash_bins[:num_bins]
        if len(mb) < num_bins:
            mb = np.pad(mb, (0, num_bins - len(mb)))
            fb = np.pad(fb, (0, num_bins - len(fb)))
        vis_raw = np.clip(0.68 * mb + 0.32 * fb, 0.0, 1.0)
        vp95 = float(np.percentile(vis_raw, 95)) if len(vis_raw) > 5 else float(np.max(vis_raw))
        vis_norm = np.clip(vis_raw / max(vp95, 0.25), 0.0, 1.0)
        vis_peaks = np.clip((vis_norm - float(np.mean(vis_norm))) * 1.8, 0.0, 1.0)
        vision_signal = np.clip(0.60 * vis_norm + 0.40 * vis_peaks, 0.0, 1.0)
    else:
        vision_signal = np.full(num_bins, 0.5, dtype=np.float32)

    # 4. Scene density per bin
    scene_bins = np.zeros(num_bins, dtype=np.float32)
    for sc_t in scenes:
        b = min(num_bins - 1, max(0, int(sc_t / bin_sec)))
        scene_bins[b] += 1.0

    # Prefix sums for O(1) window scoring
    ps_audio = np.concatenate([[0.0], np.cumsum(audio_signal)])
    ps_speech = np.concatenate([[0.0], np.cumsum(speech_signal)])
    ps_hook = np.concatenate([[0.0], np.cumsum(hook_signal)])
    ps_vision = np.concatenate([[0.0], np.cumsum(vision_signal)])
    ps_scene = np.concatenate([[0.0], np.cumsum(scene_bins)])

    bounds = _find_boundaries(transcript, duration)
    multi_seg = bool(compiled_segments and len(compiled_segments) > 1)
    if multi_seg and compiled_segments:
        extra = set(bounds)
        for seg in compiled_segments:
            extra.add(round(max(0.0, float(seg["proj_start"])), 2))
            extra.add(round(min(duration, float(seg["proj_end"])), 2))
        bounds = sorted(extra)

    eff_min = max(6.0, min(min_duration, duration * 0.7))
    if multi_seg and compiled_segments:
        min_seg_len = min(max(6.0, float(s["proj_end"]) - float(s["proj_start"])) for s in compiled_segments)
        eff_min = max(6.0, min(eff_min, min_seg_len * 0.75))
    eff_max = max(eff_min + 4.0, min(max_duration, duration))
    target_dur = (eff_min + eff_max) * 0.5

    has_speech = len(transcript) > 0
    # Candidate tuple: (raw_score, st, en, audio_pct, speech_pct, vision_pct, scene_pct)
    candidates: list[tuple[float, float, float, int, int, int, int]] = []
    n_bounds = len(bounds)
    for i in range(n_bounds):
        st = bounds[i]
        if duration - st < eff_min:
            break
        for j in range(i + 1, n_bounds):
            en = bounds[j]
            d = en - st
            if d < eff_min:
                continue
            if d > eff_max:
                break
            seg_info = _find_containing_segment(st, en, compiled_segments) if multi_seg else None
            if multi_seg and seg_info is None:
                continue

            b0 = min(num_bins - 1, max(0, int(st / bin_sec)))
            b1 = min(num_bins, max(b0 + 1, int(math.ceil(en / bin_sec))))
            span = max(1, b1 - b0)

            avg_audio = float((ps_audio[b1] - ps_audio[b0]) / span)
            avg_speech = float((ps_speech[b1] - ps_speech[b0]) / span)
            avg_vision = float((ps_vision[b1] - ps_vision[b0]) / span)
            hook_rate = float(min(1.0, (ps_hook[b1] - ps_hook[b0]) / max(1.0, d / 12.0)))

            hook_b1 = min(b1, b0 + max(1, int(3.0 / bin_sec)))
            opening_energy = float((ps_audio[hook_b1] - ps_audio[b0]) / max(1, hook_b1 - b0))
            opening_vision = float((ps_vision[hook_b1] - ps_vision[b0]) / max(1, hook_b1 - b0))

            cuts_per_sec = float((ps_scene[b1] - ps_scene[b0]) / max(1.0, d))
            scene_norm = min(1.0, cuts_per_sec / 0.25)
            dur_fit = 1.0 - min(0.25, abs(d - target_dur) / max(target_dur, 1.0) * 0.35)

            if clip_profile == "gameplay":
                raw_score = (
                    0.36 * avg_vision
                    + 0.28 * avg_audio
                    + 0.14 * opening_vision
                    + 0.12 * scene_norm
                    + 0.10 * (avg_speech if has_speech else opening_energy)
                ) * dur_fit
            elif clip_profile == "podcast":
                raw_score = (
                    0.34 * (avg_speech if has_speech else avg_audio)
                    + 0.30 * avg_audio
                    + 0.14 * opening_energy
                    + 0.12 * avg_vision
                    + 0.10 * hook_rate
                ) * dur_fit
            else:
                if has_speech:
                    raw_score = (
                        0.28 * avg_audio
                        + 0.24 * avg_speech
                        + 0.24 * avg_vision
                        + 0.10 * max(opening_energy, opening_vision)
                        + 0.08 * scene_norm
                        + 0.06 * hook_rate
                    ) * dur_fit
                else:
                    raw_score = (
                        0.42 * avg_vision
                        + 0.34 * avg_audio
                        + 0.14 * opening_vision
                        + 0.10 * scene_norm
                    ) * dur_fit

            if seg_info is not None:
                # Subtle boost from Twitch chat hype score of this VOD window
                chat_boost = 0.85 + 0.30 * (float(seg_info.get("score") or 80) / 100.0)
                raw_score *= chat_boost

            audio_pct = int(round(min(99, max(35, avg_audio * 100))))
            speech_pct = int(round(min(99, max(30, avg_speech * 100)))) if has_speech else 45
            vision_pct = int(round(min(99, max(35, avg_vision * 100))))
            scene_pct = int(round(min(99, max(35, scene_norm * 100))))
            candidates.append((raw_score, st, en, audio_pct, speech_pct, vision_pct, scene_pct))

    if not candidates:
        if multi_seg and compiled_segments:
            for seg in compiled_segments[:clip_count]:
                s0 = round(max(0.0, float(seg["proj_start"])), 2)
                s1 = round(min(duration, float(seg["proj_end"])), 2)
                if s1 > s0 + 2.0:
                    sc = float(seg.get("score") or 80) / 100.0
                    candidates.append((sc, s0, min(s1, s0 + eff_max), 78, 75, 80, 75))
        if not candidates:
            step = max(eff_min, duration / max(1, clip_count))
            t = 0.0
            while t < duration - 3.0 and len(candidates) < clip_count:
                en = min(duration, t + min(eff_max, step))
                candidates.append((0.75, round(t, 2), round(en, 2), 75, 75, 75, 70))
                t = en

    candidates.sort(key=lambda x: x[0], reverse=True)
    max_raw = max(candidates[0][0], 1e-5)

    chosen: list[tuple[int, float, float, int, int, int, int]] = []
    for raw_s, st, en, a_pct, sp_pct, vis_pct, sc_pct in candidates:
        overlaps = False
        for _, cst, cen, _, _, _, _ in chosen:
            inter = max(0.0, min(en, cen) - max(st, cst))
            min_len = min(en - st, cen - cst)
            if min_len > 0 and (inter / min_len) > 0.15:
                overlaps = True
                break
        if overlaps:
            continue
        rel = raw_s / max_raw
        total_pct = int(round(64 + rel * 34))
        chosen.append((min(99, max(55, total_pct)), st, en, a_pct, sp_pct, vis_pct, sc_pct))
        if len(chosen) >= max(1, clip_count):
            break

    clips: list[Clip] = []
    for idx, (tot, st, en, a_pct, sp_pct, vis_pct, sc_pct) in enumerate(chosen, start=1):
        clip_words = slice_words_for_clip(transcript, st, en)
        cam_track = build_camera_track(vision_frames, st, en)
        base_title = _clip_title_from_words(clip_words, idx)
        title = _clip_title_with_vod_time(base_title, st, en, compiled_segments)
        clips.append(
            Clip(
                id=uuid.uuid4().hex[:12],
                project_id=project_id,
                title=title,
                start=round(st, 2),
                end=round(en, 2),
                selected=True,
                scores=ClipScores(total=tot, audio=a_pct, speech=sp_pct, vision=vis_pct, scenes=sc_pct),
                aspect_mode=aspect_mode,
                smart_track=True,
                camera_track=cam_track,
                facecam_rect=facecam_rect.model_copy(deep=True),
                words=clip_words,
                subtitle_style=style.model_copy(deep=True),
                banner=banner.model_copy(deep=True),
            )
        )

    if progress_cb:
        progress_cb(100.0, f"Найдено {len(clips)} лучших клипов")

    return clips


def build_clips_from_ai_selections(
    *,
    project_id: str,
    selections: list[dict],
    duration: float,
    audio_rms: np.ndarray,
    transcript: list[WordToken],
    vision: VisionAnalysisResult | None = None,
    aspect_mode: AspectMode = "9:16_crop",
    default_style: SubtitleStyle | None = None,
    default_banner: BannerConfig | None = None,
    compiled_segments: list[dict[str, Any]] | None = None,
) -> list[Clip]:
    """Hydrate LLM-picked intervals with real audio/speech/vision scores, word tokens, and camera tracks."""
    style = default_style or SubtitleStyle()
    banner = default_banner or BannerConfig()
    bin_sec = 0.5
    num_bins = max(1, int(math.ceil(duration / bin_sec)))
    vision_frames = vision.frames if vision else []
    facecam_rect = vision.detected_facecam if (vision and vision.detected_facecam) else FacecamRect()

    rms_max = float(np.percentile(audio_rms, 95)) if len(audio_rms) > 5 else max(float(np.max(audio_rms)) if len(audio_rms) else 1.0, 1e-5)
    mot_bins = vision.motion_bins if (vision is not None and len(vision.motion_bins) > 0) else np.full(num_bins, 0.5, dtype=np.float32)
    mot_max = float(np.percentile(mot_bins, 95)) if len(mot_bins) > 5 else 0.5
    scenes = vision.scene_times if vision is not None else []

    clips: list[Clip] = []
    for idx, sel in enumerate(selections, start=1):
        st = round(max(0.0, min(duration - 1.0, float(sel["start"]))), 2)
        en = round(max(st + 1.0, min(duration, float(sel["end"]))), 2)
        d = max(1.0, en - st)
        b0 = min(num_bins - 1, max(0, int(st / bin_sec)))
        b1 = min(num_bins, max(b0 + 1, int(math.ceil(en / bin_sec))))

        a_slice = audio_rms[b0 : min(len(audio_rms), b1)]
        a_pct = int(round(min(99, max(35, (float(np.mean(a_slice)) / max(rms_max, 1e-5)) * 100)))) if len(a_slice) else 70

        m_slice = mot_bins[b0 : min(len(mot_bins), b1)]
        v_pct = int(round(min(99, max(35, (float(np.mean(m_slice)) / max(mot_max, 0.25)) * 100)))) if len(m_slice) else 70

        clip_words = slice_words_for_clip(transcript, st, en)
        wps = len(clip_words) / d
        sp_pct = int(round(min(99, max(35, (wps / 3.0) * 100))))

        sc_cnt = sum(1 for sc in scenes if st <= sc <= en)
        sc_pct = int(round(min(99, max(35, ((sc_cnt / d) / 0.25) * 100))))

        title = (sel.get("title") or "").strip() or _clip_title_from_words(clip_words, idx)
        title = _clip_title_with_vod_time(title, st, en, compiled_segments)
        total = max(55, min(99, int(sel.get("score") or 88)))
        reason = (sel.get("reason") or "").strip() or None

        clips.append(
            Clip(
                id=uuid.uuid4().hex[:12],
                project_id=project_id,
                title=title,
                start=st,
                end=en,
                selected=True,
                scores=ClipScores(total=total, audio=a_pct, speech=sp_pct, vision=v_pct, scenes=sc_pct),
                picked_by="ai",
                ai_reason=reason,
                aspect_mode=aspect_mode,
                smart_track=True,
                camera_track=build_camera_track(vision_frames, st, en),
                facecam_rect=facecam_rect.model_copy(deep=True),
                words=clip_words,
                subtitle_style=style.model_copy(deep=True),
                banner=banner.model_copy(deep=True),
            )
        )
    return clips
