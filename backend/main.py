from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import re
import shutil
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import (
    FastAPI,
    File,
    Form,
    HTTPException,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

import database as db
from config import BANNERS_DIR, EXPORTS_DIR, PROJECTS_DIR, get_capabilities
from models import (
    AiModelsRequest,
    AiSettings,
    AiSettingsPublic,
    AiSettingsUpdate,
    ApplyFacecamAllRequest,
    AspectMode,
    BannerAsset,
    BannerConfig,
    Clip,
    ClipEngine,
    ClipProfile,
    ClipScores,
    CreateClipRequest,
    CreatePresetRequest,
    ExportRequest,
    FacecamRect,
    ImportLocalPathRequest,
    ImportUrlRequest,
    JobState,
    ProjectDetail,
    ProjectSummary,
    ReclipRequest,
    SubtitlePreset,
    SubtitleStyle,
    TikTokAccountPublic,
    TikTokAppSettings,
    TikTokAppSettingsPublic,
    TikTokAppSettingsUpdate,
    TikTokEnqueueRequest,
    TikTokGenerateCaptionRequest,
    TikTokOAuthExchangeRequest,
    TikTokPostItem,
    TwitchInspectRequest,
    TwitchInspectResponse,
    UpdateClipRequest,
)
from services.cancel import JobCancelledError, terminate_process
from services.clipper import (
    build_clips_from_ai_selections,
    generate_heuristic_clips,
    slice_words_for_clip,
)
from services.llm_clipper import fetch_provider_models, select_clips_with_llm, test_llm_connection
from services.media import (
    download_video_url,
    extract_audio_rms,
    extract_thumbnail,
    probe_banner,
    probe_video,
    rms_to_waveform,
)
from services.renderer import render_clip
from services.tiktok import (
    generate_tiktok_caption,
    oauth_manager as tiktok_oauth,
    refresh_account_info as refresh_tiktok_account_info,
    tiktok_scheduler,
)
from services.transcriber import transcribe_video
from services.twitch import (
    analyze_twitch_vod_chat,
    download_twitch_vod_windows,
    fetch_twitch_vod_info,
    fmt_hms,
    inspect_twitch_vod,
    parse_twitch_url,
)
from services.vision import analyze_video_vision, build_camera_track


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, JobState] = {}
        self._cancel_events: dict[str, threading.Event] = {}
        self._active_procs: dict[str, Any] = {}
        self._lock = threading.Lock()
        self._sockets: set[WebSocket] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def create(self, kind: str, message: str = "В очереди…", project_id: str | None = None) -> JobState:
        ts = db.now_iso()
        job = JobState(
            id=uuid.uuid4().hex[:12],
            kind=kind,  # type: ignore[arg-type]
            status="queued",
            stage="queue",
            progress=0.0,
            message=message,
            project_id=project_id,
            created_at=ts,
            updated_at=ts,
        )
        with self._lock:
            self._jobs[job.id] = job
            self._cancel_events[job.id] = threading.Event()
        self._broadcast(job)
        return job

    def is_cancelled(self, job_id: str) -> bool:
        ev = self._cancel_events.get(job_id)
        return bool(ev and ev.is_set())

    def register_process(self, job_id: str, proc: Any) -> None:
        proc_to_kill = None
        with self._lock:
            if proc is None:
                self._active_procs.pop(job_id, None)
            else:
                ev = self._cancel_events.get(job_id)
                already_cancelled = bool(ev and ev.is_set())
                if already_cancelled:
                    proc_to_kill = proc
                else:
                    self._active_procs[job_id] = proc
        if proc_to_kill is not None:
            terminate_process(proc_to_kill)

    def cancel(self, job_id: str) -> JobState | None:
        proc_to_kill = None
        snap = None
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if job.status in ("completed", "failed", "cancelled"):
                return job.model_copy(deep=True)
            ev = self._cancel_events.get(job_id)
            if ev:
                ev.set()
            proc_to_kill = self._active_procs.pop(job_id, None)
            job.status = "cancelled"
            job.stage = "cancelled"
            job.message = "Прервано пользователем"
            job.updated_at = db.now_iso()
            snap = job.model_copy(deep=True)
        if proc_to_kill is not None:
            terminate_process(proc_to_kill)
        if snap is not None:
            self._broadcast(snap)
        return snap

    def update(
        self,
        job_id: str,
        *,
        status: str | None = None,
        stage: str | None = None,
        progress: float | None = None,
        message: str | None = None,
        project_id: str | None = None,
        result: dict | None = None,
        error: str | None = None,
    ) -> JobState | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            # Never overwrite a cancelled job with stale running/completed updates
            if job.status == "cancelled" and status != "cancelled":
                return job.model_copy(deep=True)
            if status is not None:
                job.status = status  # type: ignore[assignment]
            if stage is not None:
                job.stage = stage
            if progress is not None:
                job.progress = round(max(0.0, min(100.0, progress)), 1)
            if message is not None:
                job.message = message
            if project_id is not None:
                job.project_id = project_id
            if result is not None:
                job.result = result
            if error is not None:
                job.error = error
            job.updated_at = db.now_iso()
            snap = job.model_copy(deep=True)
        self._broadcast(snap)
        return snap

    def get(self, job_id: str) -> JobState | None:
        with self._lock:
            j = self._jobs.get(job_id)
            return j.model_copy(deep=True) if j else None

    def list_all(self) -> list[JobState]:
        with self._lock:
            return sorted(
                [j.model_copy(deep=True) for j in self._jobs.values()],
                key=lambda x: x.created_at,
                reverse=True,
            )[:40]

    def _broadcast(self, job: JobState) -> None:
        if not self._loop or not self._sockets:
            return
        payload = job.model_dump()

        async def _send_all() -> None:
            dead: list[WebSocket] = []
            for ws in list(self._sockets):
                try:
                    await ws.send_json({"type": "job_update", "job": payload})
                except Exception:
                    dead.append(ws)
            for ws in dead:
                self._sockets.discard(ws)

        try:
            asyncio.run_coroutine_threadsafe(_send_all(), self._loop)
        except Exception:
            pass

    async def register(self, ws: WebSocket) -> None:
        await ws.accept()
        self._sockets.add(ws)
        try:
            await ws.send_json({"type": "jobs_snapshot", "jobs": [j.model_dump() for j in self.list_all()]})
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            self._sockets.discard(ws)


jobs = JobManager()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    jobs.set_loop(asyncio.get_running_loop())
    tiktok_scheduler.start()
    try:
        yield
    finally:
        tiktok_scheduler.stop()
        tiktok_oauth.shutdown()


app = FastAPI(title="KADR Local Engine", version="1.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(https?://(127\.0\.0\.1|localhost)(:\d+)?|file://.*|null)$",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _sanitize_filename(name: str) -> str:
    cleaned = re.sub(r"[^\w\s\-\.\u0400-\u04FF]+", "_", name).strip(" ._")
    return (cleaned or "clip")[:80]


def _select_clips_hybrid(
    *,
    project_id: str,
    video_path: Path,
    duration: float,
    audio_rms,
    transcript,
    vision,
    min_duration: float,
    max_duration: float,
    clip_count: int,
    aspect_mode: AspectMode,
    clip_profile: ClipProfile,
    clip_engine: ClipEngine,
    ai_prompt: str | None,
    default_style: SubtitleStyle,
    default_banner: BannerConfig | None,
    progress_cb,
    cancel_check=None,
    compiled_segments: list[dict[str, Any]] | None = None,
) -> tuple[list[Clip], str | None]:
    """Use LLM when clip_engine='ai' with automatic graceful fallback to local heuristics."""
    fallback_note: str | None = None
    if clip_engine == "ai":
        ai_cfg = db.get_ai_settings()
        try:
            selections = select_clips_with_llm(
                transcript=transcript,
                duration=duration,
                min_duration=min_duration,
                max_duration=max_duration,
                clip_count=clip_count,
                clip_profile=clip_profile,
                settings=ai_cfg,
                audio_rms=audio_rms,
                motion_bins=vision.motion_bins if vision is not None else None,
                custom_prompt=ai_prompt,
                compiled_segments=compiled_segments,
                progress_cb=progress_cb,
                cancel_check=cancel_check,
            )
            clips = build_clips_from_ai_selections(
                project_id=project_id,
                selections=selections,
                duration=duration,
                audio_rms=audio_rms,
                transcript=transcript,
                vision=vision,
                aspect_mode=aspect_mode,
                default_style=default_style,
                default_banner=default_banner,
                compiled_segments=compiled_segments,
            )
            if clips:
                return clips, None
        except JobCancelledError:
            raise
        except Exception as exc:
            fallback_note = f"ИИ API недоступен ({exc}) — использован локальный анализ"
            if progress_cb:
                progress_cb(45.0, fallback_note)

    clips = generate_heuristic_clips(
        project_id=project_id,
        video_path=video_path,
        duration=duration,
        audio_rms=audio_rms,
        transcript=transcript,
        vision=vision,
        min_duration=min_duration,
        max_duration=max_duration,
        clip_count=clip_count,
        aspect_mode=aspect_mode,
        clip_profile=clip_profile,
        default_style=default_style,
        default_banner=default_banner,
        compiled_segments=compiled_segments,
        progress_cb=progress_cb,
    )
    return clips, fallback_note


def _run_import_pipeline(
    *,
    job_id: str,
    project_id: str,
    source_type: str,
    source_url: str | None,
    video_path: Path,
    title: str,
    language: str,
    whisper_model: str,
    min_clip_duration: float,
    max_clip_duration: float,
    clip_count: int,
    aspect_mode: AspectMode,
    clip_profile: ClipProfile = "auto",
    clip_engine: ClipEngine = "local",
    ai_prompt: str | None = None,
    compiled_segments: list[dict[str, Any]] | None = None,
    progress_offset: float = 0.0,
) -> None:
    proj_dir = PROJECTS_DIR / project_id
    proj_dir.mkdir(parents=True, exist_ok=True)
    rem = 100.0 - progress_offset
    c_check = lambda: jobs.is_cancelled(job_id)
    r_proc = lambda p: jobs.register_process(job_id, p)

    if c_check():
        raise JobCancelledError("Отменено пользователем")

    # 1. Probe metadata + thumbnail + audio RMS
    jobs.update(
        job_id,
        status="running",
        stage="probe",
        progress=progress_offset + rem * 0.04,
        message="Чтение метаданных и аудиодорожки…",
    )
    meta = probe_video(video_path)
    duration = meta["duration"]
    if duration <= 0.1:
        raise ValueError("Видеофайл повреждён или имеет нулевую длительность")

    if c_check():
        raise JobCancelledError("Отменено пользователем")

    thumb_path = proj_dir / "thumb.jpg"
    has_thumb = extract_thumbnail(video_path, thumb_path, duration)

    audio_rms = extract_audio_rms(video_path, bin_sec=0.5, cancel_check=c_check, register_proc=r_proc)
    waveform = rms_to_waveform(audio_rms, num_buckets=360)

    # 2. Local Whisper transcription
    detected_lang = language if language != "auto" else "ru"
    transcript = []
    if meta["has_audio"]:
        def _t_cb(pct: float, msg: str) -> None:
            jobs.update(
                job_id,
                stage="transcribe",
                progress=progress_offset + rem * (0.08 + 0.44 * (pct / 100.0)),
                message=msg,
            )

        detected_lang, transcript = transcribe_video(
            video_path=video_path,
            duration=duration,
            language=language,
            model_size=whisper_model,
            progress_cb=_t_cb,
            cancel_check=c_check,
            register_proc=r_proc,
        )
    else:
        jobs.update(
            job_id,
            stage="transcribe",
            progress=progress_offset + rem * 0.52,
            message="Аудиодорожка отсутствует — пропуск субтитров",
        )

    if c_check():
        raise JobCancelledError("Отменено пользователем")

    # 3. Local Computer Vision (faces, speaker tracking, motion/action peaks, streamer webcam)
    def _v_cb(pct: float, msg: str) -> None:
        jobs.update(
            job_id,
            stage="vision",
            progress=progress_offset + rem * (0.54 + 0.30 * (pct / 100.0)),
            message=msg,
        )

    vision = analyze_video_vision(
        video_path=video_path,
        src_w=meta["width"],
        src_h=meta["height"],
        duration=duration,
        progress_cb=_v_cb,
        cancel_check=c_check,
        register_proc=r_proc,
    )

    if c_check():
        raise JobCancelledError("Отменено пользователем")

    # 4. Heuristic + Visual Highlight Clipping
    def _c_cb(pct: float, msg: str) -> None:
        jobs.update(
            job_id,
            stage="clipping",
            progress=progress_offset + rem * (0.85 + 0.13 * (pct / 100.0)),
            message=msg,
        )

    presets = db.list_presets()
    default_style = presets[0].style if presets else SubtitleStyle()

    clips, fallback_note = _select_clips_hybrid(
        project_id=project_id,
        video_path=video_path,
        duration=duration,
        audio_rms=audio_rms,
        transcript=transcript,
        vision=vision,
        min_duration=min_clip_duration,
        max_duration=max_clip_duration,
        clip_count=clip_count,
        aspect_mode=aspect_mode,
        clip_profile=clip_profile,
        clip_engine=clip_engine,
        ai_prompt=ai_prompt,
        default_style=default_style,
        default_banner=None,
        progress_cb=_c_cb,
        cancel_check=c_check,
        compiled_segments=compiled_segments,
    )

    # 5. Save project
    db.save_project(
        project_id=project_id,
        title=title,
        source_type=source_type,
        source_url=source_url,
        video_path=str(video_path),
        thumb_path=str(thumb_path) if has_thumb else None,
        duration=duration,
        width=meta["width"],
        height=meta["height"],
        fps=meta["fps"],
        language=detected_lang,
        whisper_model=whisper_model,
        waveform=waveform,
        motion_curve=vision.motion_curve,
        vision_frames=vision.frames,
        detected_facecam=vision.detected_facecam,
        transcript=transcript,
        clips=clips,
    )

    cam_msg = " · веб-камера найдена" if vision.detected_facecam else ""
    ai_tag = " · ИИ" if (clips and clips[0].picked_by == "ai") else ""
    done_msg = f"Готово: {len(clips)} клип.{ai_tag}{cam_msg}"
    if fallback_note:
        done_msg = f"{done_msg} ({fallback_note})"

    jobs.update(
        job_id,
        status="completed",
        stage="done",
        progress=100.0,
        message=done_msg,
        project_id=project_id,
        result={"project_id": project_id, "clip_count": len(clips), "fallback": fallback_note},
    )


# ----------------- Health, Capabilities & AI Settings -----------------
@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "kadr-engine"}


@app.get("/api/capabilities")
def capabilities() -> dict[str, Any]:
    return get_capabilities()


def _merge_ai_settings(req: AiSettingsUpdate) -> AiSettings:
    existing = db.get_ai_settings()
    if req.clear_api_key:
        final_key = ""
    elif req.api_key is not None and req.api_key.strip() != "":
        final_key = req.api_key.strip()
    else:
        final_key = existing.api_key
    return AiSettings(
        provider_preset=req.provider_preset,
        base_url=req.base_url.strip() or "https://api.openai.com/v1",
        api_key=final_key,
        model=req.model.strip() or "gpt-4o-mini",
        temperature=req.temperature,
    )


@app.get("/api/settings/ai", response_model=AiSettingsPublic)
def get_ai_settings() -> AiSettingsPublic:
    return db.get_ai_settings_public()


@app.put("/api/settings/ai", response_model=AiSettingsPublic)
def update_ai_settings(req: AiSettingsUpdate) -> AiSettingsPublic:
    merged = _merge_ai_settings(req)
    return db.save_ai_settings(merged)


@app.post("/api/settings/ai/test")
def test_ai_settings(req: AiSettingsUpdate | None = None) -> dict[str, Any]:
    cfg = _merge_ai_settings(req) if req is not None else db.get_ai_settings()
    return test_llm_connection(cfg)


@app.post("/api/settings/ai/models")
def sync_ai_models(req: AiModelsRequest | None = None) -> dict[str, Any]:
    if req is not None:
        cfg = _merge_ai_settings(req)
        force = req.force_refresh
    else:
        cfg = db.get_ai_settings()
        force = False
    return fetch_provider_models(cfg, force_refresh=force)


# ----------------- WebSocket & Jobs -----------------
@app.websocket("/ws/jobs")
async def ws_jobs(ws: WebSocket) -> None:
    await jobs.register(ws)


@app.get("/api/jobs", response_model=list[JobState])
def list_jobs() -> list[JobState]:
    return jobs.list_all()


@app.get("/api/jobs/{job_id}", response_model=JobState)
def get_job(job_id: str) -> JobState:
    j = jobs.get(job_id)
    if not j:
        raise HTTPException(404, "Задача не найдена")
    return j


@app.post("/api/jobs/{job_id}/cancel", response_model=JobState)
def cancel_job(job_id: str) -> JobState:
    j = jobs.cancel(job_id)
    if not j:
        raise HTTPException(404, "Задача не найдена")
    return j


# ----------------- Twitch VOD Inspection -----------------
@app.post("/api/twitch/inspect", response_model=TwitchInspectResponse)
def inspect_twitch_endpoint(req: TwitchInspectRequest) -> TwitchInspectResponse:
    try:
        data = inspect_twitch_vod(
            req.url.strip(),
            clip_count=req.clip_count,
            max_clip_duration=req.max_clip_duration,
        )
        return TwitchInspectResponse(**data)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(400, f"Не удалось проанализировать Twitch VOD: {exc}") from exc


# ----------------- Projects -----------------
@app.get("/api/projects", response_model=list[ProjectSummary])
def list_projects() -> list[ProjectSummary]:
    return db.list_projects()


@app.get("/api/projects/{project_id}", response_model=ProjectDetail)
def get_project(project_id: str) -> ProjectDetail:
    proj = db.get_project_detail(project_id)
    if not proj:
        raise HTTPException(404, "Проект не найден")
    return proj


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str) -> dict[str, Any]:
    raw = db.delete_project(project_id)
    if not raw:
        raise HTTPException(404, "Проект не найден")
    proj_dir = PROJECTS_DIR / project_id
    if proj_dir.exists():
        shutil.rmtree(proj_dir, ignore_errors=True)
    return {"deleted": True, "id": project_id}


@app.post("/api/projects/from-url", response_model=JobState)
def import_from_url(req: ImportUrlRequest) -> JobState:
    url = req.url.strip()
    if not url:
        raise HTTPException(400, "Укажите ссылку на видео")

    project_id = uuid.uuid4().hex[:12]
    parsed_tw = parse_twitch_url(url)
    init_msg = "Подключение к Twitch VOD…" if (parsed_tw and parsed_tw.kind == "vod") else "Подключение к источнику…"
    job = jobs.create("import_url", init_msg, project_id=project_id)

    def _worker() -> None:
        try:
            proj_dir = PROJECTS_DIR / project_id
            c_check = lambda: jobs.is_cancelled(job.id)
            r_proc = lambda p: jobs.register_process(job.id, p)
            compiled_segments: list[dict[str, Any]] | None = None

            if parsed_tw and parsed_tw.kind == "vod" and parsed_tw.vod_id:
                jobs.update(job.id, status="running", stage="twitch", progress=2.0, message="Чтение данных Twitch VOD…")
                vod_meta = fetch_twitch_vod_info(parsed_tw.vod_id)
                vod_dur = float(vod_meta["duration"])
                dl_title = vod_meta["title"]
                channel_tag = vod_meta.get("channel_name") or ""
                if channel_tag and channel_tag.lower() not in dl_title.lower():
                    dl_title = f"{channel_tag}: {dl_title}"

                eff_mode = req.twitch_mode
                if eff_mode == "auto":
                    if req.selected_peaks:
                        eff_mode = "chat_peaks"
                    elif req.range_start is not None or req.range_end is not None:
                        eff_mode = "range"
                    elif vod_dur <= 900:
                        eff_mode = "full"
                    else:
                        eff_mode = "chat_peaks"

                windows: list[dict[str, Any]] = []
                if eff_mode == "range":
                    rs = max(0.0, float(req.range_start if req.range_start is not None else (parsed_tw.start_hint or 0.0)))
                    re_default = min(vod_dur, rs + 1800.0)
                    re_val = min(vod_dur, float(req.range_end if req.range_end is not None else re_default))
                    if re_val <= rs + 5.0:
                        re_val = min(vod_dur, rs + max(60.0, req.max_clip_duration + 15.0))
                    windows = [{"start": rs, "end": re_val, "score": 85, "label": f"{fmt_hms(rs)}–{fmt_hms(re_val)}"}]
                elif eff_mode == "full":
                    windows = [{"start": 0.0, "end": vod_dur, "score": 85, "label": "Весь стрим"}]
                else:
                    # Smart Twitch Chat Peaks mode
                    if req.selected_peaks:
                        windows = [
                            {
                                "start": max(0.0, min(vod_dur - 5.0, float(p.start))),
                                "end": min(vod_dur, float(p.end)),
                                "peak_time": p.peak_time,
                                "score": p.score,
                                "label": p.label,
                            }
                            for p in req.selected_peaks
                            if float(p.end) > float(p.start) + 4.0
                        ]
                    if not windows:
                        def _chat_cb(pct: float, msg: str) -> None:
                            jobs.update(job.id, status="running", stage="twitch_chat", progress=3.0 + pct * 0.09, message=msg)

                        chat_res = analyze_twitch_vod_chat(
                            vod_id=parsed_tw.vod_id,
                            duration=vod_dur,
                            range_start=float(req.range_start or 0.0),
                            range_end=req.range_end,
                            max_peaks=max(req.clip_count + 2, 6),
                            target_clip_duration=req.max_clip_duration,
                            progress_cb=_chat_cb,
                            cancel_check=c_check,
                        )
                        peaks = chat_res.get("peaks") or []
                        take_n = max(req.clip_count, min(req.clip_count + 2, 8))
                        if peaks:
                            windows = peaks[:take_n]
                        else:
                            # Fallback if VOD has zero chat replay: sample evenly spaced windows across the stream
                            jobs.update(
                                job.id,
                                status="running",
                                stage="twitch_chat",
                                progress=12.0,
                                message="Чат пуст — выбираю равномерные участки стрима…",
                            )
                            win_len = max(60.0, min(95.0, req.max_clip_duration + 30.0))
                            n_win = min(max(req.clip_count, 3), max(1, int(vod_dur // (win_len * 1.5))))
                            if vod_dur <= 1200:
                                windows = [{"start": 0.0, "end": vod_dur, "score": 80, "label": "Весь стрим"}]
                            else:
                                step = vod_dur / (n_win + 1)
                                for k in range(n_win):
                                    center = step * (k + 1)
                                    ws = max(0.0, center - win_len * 0.5)
                                    we = min(vod_dur, ws + win_len)
                                    windows.append({"start": ws, "end": we, "score": 80, "label": f"Участок {fmt_hms(ws)}"})

                def _tw_dl_cb(pct: float, msg: str) -> None:
                    jobs.update(job.id, status="running", stage="download", progress=12.0 + pct * 0.24, message=msg)

                video_path, yt_title, seg_map = download_twitch_vod_windows(
                    url=url,
                    dest_dir=proj_dir,
                    windows=windows,
                    progress_cb=_tw_dl_cb,
                    cancel_check=c_check,
                    register_proc=r_proc,
                )
                if not dl_title:
                    dl_title = yt_title
                compiled_segments = seg_map if len(seg_map) > 1 else (seg_map if eff_mode == "range" else None)
                progress_off = 36.0
            else:
                def _dl_cb(pct: float, msg: str) -> None:
                    jobs.update(job.id, status="running", stage="download", progress=pct * 0.30, message=msg)

                jobs.update(job.id, status="running", stage="download", progress=1.0, message="Загрузка видео через yt-dlp…")
                video_path, dl_title = download_video_url(
                    url,
                    proj_dir,
                    progress_cb=_dl_cb,
                    cancel_check=c_check,
                )
                progress_off = 30.0

            final_title = (req.title or "").strip() or dl_title

            _run_import_pipeline(
                job_id=job.id,
                project_id=project_id,
                source_type="url",
                source_url=url,
                video_path=video_path,
                title=final_title,
                language=req.language,
                whisper_model=req.whisper_model,
                min_clip_duration=req.min_clip_duration,
                max_clip_duration=req.max_clip_duration,
                clip_count=req.clip_count,
                aspect_mode=req.aspect_mode,
                clip_profile=req.clip_profile,
                clip_engine=req.clip_engine,
                ai_prompt=req.ai_prompt,
                compiled_segments=compiled_segments,
                progress_offset=progress_off,
            )
        except JobCancelledError:
            shutil.rmtree(PROJECTS_DIR / project_id, ignore_errors=True)
            jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
        except Exception as exc:
            if not db.get_project_raw(project_id):
                shutil.rmtree(PROJECTS_DIR / project_id, ignore_errors=True)
            if jobs.is_cancelled(job.id):
                jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
            else:
                jobs.update(job.id, status="failed", stage="error", error=str(exc), message=f"Ошибка: {exc}")

    threading.Thread(target=_worker, daemon=True).start()
    return job


@app.post("/api/projects/from-local-path", response_model=JobState)
def import_from_local_path(req: ImportLocalPathRequest) -> JobState:
    src = Path(req.file_path).expanduser().resolve()
    if not src.exists() or not src.is_file():
        raise HTTPException(400, f"Файл не найден: {req.file_path}")

    project_id = uuid.uuid4().hex[:12]
    job = jobs.create("import_file", "Подготовка локального файла…", project_id=project_id)

    def _worker() -> None:
        try:
            proj_dir = PROJECTS_DIR / project_id
            proj_dir.mkdir(parents=True, exist_ok=True)
            ext = src.suffix.lower() or ".mp4"
            dest = proj_dir / f"source{ext}"
            jobs.update(job.id, status="running", stage="copy", progress=4.0, message="Копирование исходника в проект…")
            shutil.copy2(src, dest)

            final_title = (req.title or "").strip() or src.stem
            _run_import_pipeline(
                job_id=job.id,
                project_id=project_id,
                source_type="file",
                source_url=None,
                video_path=dest,
                title=final_title,
                language=req.language,
                whisper_model=req.whisper_model,
                min_clip_duration=req.min_clip_duration,
                max_clip_duration=req.max_clip_duration,
                clip_count=req.clip_count,
                aspect_mode=req.aspect_mode,
                clip_profile=req.clip_profile,
                clip_engine=req.clip_engine,
                ai_prompt=req.ai_prompt,
                progress_offset=6.0,
            )
        except JobCancelledError:
            shutil.rmtree(PROJECTS_DIR / project_id, ignore_errors=True)
            jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
        except Exception as exc:
            if not db.get_project_raw(project_id):
                shutil.rmtree(PROJECTS_DIR / project_id, ignore_errors=True)
            if jobs.is_cancelled(job.id):
                jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
            else:
                jobs.update(job.id, status="failed", stage="error", error=str(exc), message=f"Ошибка: {exc}")

    threading.Thread(target=_worker, daemon=True).start()
    return job


@app.post("/api/projects/from-upload", response_model=JobState)
async def import_from_upload(
    file: UploadFile = File(...),
    title: str = Form(""),
    language: str = Form("auto"),
    whisper_model: str = Form("base"),
    min_clip_duration: float = Form(20.0),
    max_clip_duration: float = Form(55.0),
    clip_count: int = Form(5),
    aspect_mode: AspectMode = Form("9:16_crop"),
    clip_profile: ClipProfile = Form("auto"),
    clip_engine: ClipEngine = Form("local"),
    ai_prompt: str = Form(""),
) -> JobState:
    project_id = uuid.uuid4().hex[:12]
    proj_dir = PROJECTS_DIR / project_id
    proj_dir.mkdir(parents=True, exist_ok=True)
    orig_name = file.filename or "video.mp4"
    ext = Path(orig_name).suffix.lower() or ".mp4"
    dest = proj_dir / f"source{ext}"

    with open(dest, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            out.write(chunk)

    final_title = title.strip() or Path(orig_name).stem
    job = jobs.create("import_file", "Запуск анализа видео…", project_id=project_id)

    def _worker() -> None:
        try:
            _run_import_pipeline(
                job_id=job.id,
                project_id=project_id,
                source_type="file",
                source_url=None,
                video_path=dest,
                title=final_title,
                language=language,
                whisper_model=whisper_model,
                min_clip_duration=min_clip_duration,
                max_clip_duration=max_clip_duration,
                clip_count=clip_count,
                aspect_mode=aspect_mode,
                clip_profile=clip_profile,
                clip_engine=clip_engine,
                ai_prompt=ai_prompt or None,
                progress_offset=5.0,
            )
        except JobCancelledError:
            shutil.rmtree(PROJECTS_DIR / project_id, ignore_errors=True)
            jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
        except Exception as exc:
            if not db.get_project_raw(project_id):
                shutil.rmtree(PROJECTS_DIR / project_id, ignore_errors=True)
            if jobs.is_cancelled(job.id):
                jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
            else:
                jobs.update(job.id, status="failed", stage="error", error=str(exc), message=f"Ошибка: {exc}")

    threading.Thread(target=_worker, daemon=True).start()
    return job


@app.post("/api/projects/{project_id}/reclip", response_model=JobState)
def reclip_project(project_id: str, req: ReclipRequest) -> JobState:
    raw = db.get_project_raw(project_id)
    proj = db.get_project_detail(project_id)
    if not raw or not proj:
        raise HTTPException(404, "Проект не найден")

    job = jobs.create("reclip", "Перенарезка проекта…", project_id=project_id)

    def _worker() -> None:
        try:
            video_path = Path(raw["video_path"])
            jobs.update(job.id, status="running", stage="audio", progress=8.0, message="Анализ аудио и картинки…")
            audio_rms = extract_audio_rms(
                video_path,
                bin_sec=0.5,
                cancel_check=lambda: jobs.is_cancelled(job.id),
                register_proc=lambda p: jobs.register_process(job.id, p),
            )

            def _v_cb(pct: float, msg: str) -> None:
                jobs.update(job.id, stage="vision", progress=12.0 + pct * 0.58, message=msg)

            vision = analyze_video_vision(
                video_path=video_path,
                src_w=proj.width,
                src_h=proj.height,
                duration=proj.duration,
                progress_cb=_v_cb,
                cancel_check=lambda: jobs.is_cancelled(job.id),
                register_proc=lambda p: jobs.register_process(job.id, p),
            )
            if jobs.is_cancelled(job.id):
                raise JobCancelledError("Отменено пользователем")
            db.update_project_vision(project_id, vision.motion_curve, vision.frames, vision.detected_facecam)

            existing_style = proj.clips[0].subtitle_style if proj.clips else SubtitleStyle()
            existing_banner = proj.clips[0].banner if proj.clips else BannerConfig()

            def _cb(pct: float, msg: str) -> None:
                jobs.update(job.id, stage="clipping", progress=72.0 + pct * 0.25, message=msg)

            new_clips, fallback_note = _select_clips_hybrid(
                project_id=project_id,
                video_path=video_path,
                duration=proj.duration,
                audio_rms=audio_rms,
                transcript=proj.transcript,
                vision=vision,
                min_duration=req.min_clip_duration,
                max_duration=req.max_clip_duration,
                clip_count=req.clip_count,
                aspect_mode=req.aspect_mode,
                clip_profile=req.clip_profile,
                clip_engine=req.clip_engine,
                ai_prompt=req.ai_prompt,
                default_style=existing_style,
                default_banner=existing_banner,
                progress_cb=_cb,
                cancel_check=lambda: jobs.is_cancelled(job.id),
            )
            if jobs.is_cancelled(job.id):
                raise JobCancelledError("Отменено пользователем")
            db.replace_project_clips(project_id, new_clips)
            ai_tag = " (ИИ)" if (new_clips and new_clips[0].picked_by == "ai") else ""
            done_msg = f"Создано {len(new_clips)} клип.{ai_tag}"
            if fallback_note:
                done_msg = f"{done_msg} — {fallback_note}"
            jobs.update(
                job.id,
                status="completed",
                stage="done",
                progress=100.0,
                message=done_msg,
                result={"project_id": project_id, "clip_count": len(new_clips), "fallback": fallback_note},
            )
        except JobCancelledError:
            jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
        except Exception as exc:
            if jobs.is_cancelled(job.id):
                jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
            else:
                jobs.update(job.id, status="failed", stage="error", error=str(exc), message=f"Ошибка: {exc}")

    threading.Thread(target=_worker, daemon=True).start()
    return job


@app.post("/api/projects/{project_id}/analyze-vision", response_model=JobState)
def rescan_vision(project_id: str) -> JobState:
    raw = db.get_project_raw(project_id)
    proj = db.get_project_detail(project_id)
    if not raw or not proj:
        raise HTTPException(404, "Проект не найден")

    job = jobs.create("vision", "Запуск компьютерного зрения…", project_id=project_id)

    def _worker() -> None:
        try:
            video_path = Path(raw["video_path"])

            def _v_cb(pct: float, msg: str) -> None:
                jobs.update(job.id, status="running", stage="vision", progress=pct * 0.9, message=msg)

            vision = analyze_video_vision(
                video_path=video_path,
                src_w=proj.width,
                src_h=proj.height,
                duration=proj.duration,
                progress_cb=_v_cb,
                cancel_check=lambda: jobs.is_cancelled(job.id),
                register_proc=lambda p: jobs.register_process(job.id, p),
            )
            if jobs.is_cancelled(job.id):
                raise JobCancelledError("Отменено пользователем")
            db.update_project_vision(project_id, vision.motion_curve, vision.frames, vision.detected_facecam)

            for clip in proj.clips:
                clip.camera_track = build_camera_track(vision.frames, clip.start, clip.end)
                if vision.detected_facecam:
                    clip.facecam_rect = vision.detected_facecam.model_copy(deep=True)
                db.update_clip(clip)

            jobs.update(
                job.id,
                status="completed",
                stage="done",
                progress=100.0,
                message="Трекинг объектов и лиц обновлён",
                result={"project_id": project_id},
            )
        except JobCancelledError:
            jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
        except Exception as exc:
            if jobs.is_cancelled(job.id):
                jobs.update(job.id, status="cancelled", stage="cancelled", message="Прервано пользователем")
            else:
                jobs.update(job.id, status="failed", stage="error", error=str(exc), message=f"Ошибка: {exc}")

    threading.Thread(target=_worker, daemon=True).start()
    return job


# ----------------- Clips -----------------
@app.post("/api/projects/{project_id}/clips", response_model=Clip)
def create_clip(project_id: str, req: CreateClipRequest) -> Clip:
    raw = db.get_project_raw(project_id)
    proj = db.get_project_detail(project_id)
    if not raw or not proj:
        raise HTTPException(404, "Проект не найден")
    st = max(0.0, min(proj.duration - 0.5, req.start))
    en = max(st + 0.5, min(proj.duration, req.end))
    base_style = proj.clips[0].subtitle_style.model_copy(deep=True) if proj.clips else SubtitleStyle()
    base_banner = proj.clips[0].banner.model_copy(deep=True) if proj.clips else BannerConfig()
    vision_frames = json.loads(raw.get("vision_frames_json") or "[]")
    cam_track = build_camera_track(vision_frames, st, en)
    facecam = proj.detected_facecam.model_copy(deep=True) if proj.detected_facecam else FacecamRect()

    clip = Clip(
        id=uuid.uuid4().hex[:12],
        project_id=project_id,
        title=req.title.strip() or "Новый клип",
        start=round(st, 2),
        end=round(en, 2),
        selected=True,
        scores=ClipScores(total=80, audio=80, speech=80, vision=80, scenes=80),
        aspect_mode=req.aspect_mode,
        smart_track=True,
        camera_track=cam_track,
        facecam_rect=facecam,
        words=slice_words_for_clip(proj.transcript, st, en),
        subtitle_style=base_style,
        banner=base_banner,
    )
    return db.add_clip(clip)


@app.put("/api/projects/{project_id}/clips/{clip_id}", response_model=Clip)
def update_clip(project_id: str, clip_id: str, req: UpdateClipRequest) -> Clip:
    clip = db.get_clip(project_id, clip_id)
    raw = db.get_project_raw(project_id)
    proj = db.get_project_detail(project_id)
    if not clip or not raw or not proj:
        raise HTTPException(404, "Клип не найден")

    bounds_changed = False
    render_dirty = False
    min_span = min(0.5, max(0.1, proj.duration * 0.5))
    if req.title is not None:
        clip.title = req.title
    if req.start is not None:
        new_s = round(max(0.0, min(max(0.0, proj.duration - min_span), req.start)), 2)
        if abs(new_s - clip.start) > 0.01:
            clip.start = new_s
            bounds_changed = True
    if req.end is not None:
        new_e = round(max(clip.start + min_span, min(proj.duration, req.end)), 2)
        if abs(new_e - clip.end) > 0.01:
            clip.end = new_e
            bounds_changed = True
    elif bounds_changed and clip.end < clip.start + min_span:
        clip.end = round(min(proj.duration, clip.start + min_span), 2)
        if clip.end <= clip.start:
            clip.start = round(max(0.0, clip.end - min_span), 2)
    if bounds_changed:
        render_dirty = True
    if req.selected is not None:
        clip.selected = req.selected
    if req.aspect_mode is not None:
        clip.aspect_mode = req.aspect_mode
        render_dirty = True
    if req.crop_offset_x is not None:
        clip.crop_offset_x = max(0.0, min(1.0, req.crop_offset_x))
        render_dirty = True
    if req.smart_track is not None:
        clip.smart_track = req.smart_track
        render_dirty = True
    if req.camera_track is not None:
        clip.camera_track = req.camera_track
        render_dirty = True
    elif bounds_changed:
        vision_frames = json.loads(raw.get("vision_frames_json") or "[]")
        if vision_frames:
            clip.camera_track = build_camera_track(vision_frames, clip.start, clip.end)
    if req.facecam_rect is not None:
        clip.facecam_rect = req.facecam_rect
        render_dirty = True
    if req.split_ratio is not None:
        clip.split_ratio = max(0.18, min(0.58, req.split_ratio))
        render_dirty = True
    if req.split_cam_mode is not None:
        clip.split_cam_mode = req.split_cam_mode
        render_dirty = True
    if req.split_game_mode is not None:
        clip.split_game_mode = req.split_game_mode
        render_dirty = True
    if req.subtitle_style is not None:
        clip.subtitle_style = req.subtitle_style
        render_dirty = True
    if req.banner is not None:
        clip.banner = req.banner
        render_dirty = True

    if req.words is not None:
        clip.words = req.words
        render_dirty = True
    elif req.resync_words or bounds_changed:
        clip.words = slice_words_for_clip(proj.transcript, clip.start, clip.end)
        render_dirty = True

    if render_dirty:
        clip.last_export_path = None

    return db.update_clip(clip)


@app.delete("/api/projects/{project_id}/clips/{clip_id}")
def delete_clip(project_id: str, clip_id: str) -> dict[str, Any]:
    ok = db.delete_clip(project_id, clip_id)
    if not ok:
        raise HTTPException(404, "Клип не найден")
    return {"deleted": True, "id": clip_id}


@app.post("/api/projects/{project_id}/apply-banner-all")
def apply_banner_all(project_id: str, banner: BannerConfig) -> dict[str, Any]:
    count = db.apply_banner_to_all_clips(project_id, banner)
    return {"updated": count}


@app.post("/api/projects/{project_id}/apply-subtitles-all")
def apply_subtitles_all(project_id: str, style: SubtitleStyle) -> dict[str, Any]:
    count = db.apply_subtitle_style_to_all_clips(project_id, style)
    return {"updated": count}


@app.post("/api/projects/{project_id}/apply-facecam-all")
def apply_facecam_all(project_id: str, req: ApplyFacecamAllRequest) -> dict[str, Any]:
    count = db.apply_facecam_to_all_clips(
        project_id,
        req.facecam_rect,
        max(0.18, min(0.58, req.split_ratio)),
        req.split_cam_mode,
        req.split_game_mode,
    )
    return {"updated": count}


# ----------------- Export -----------------
@app.post("/api/projects/{project_id}/export", response_model=JobState)
def export_clips(project_id: str, req: ExportRequest) -> JobState:
    raw = db.get_project_raw(project_id)
    proj = db.get_project_detail(project_id)
    if not raw or not proj:
        raise HTTPException(404, "Проект не найден")

    target_clips = [c for c in proj.clips if c.id in req.clip_ids]
    if not target_clips:
        raise HTTPException(400, "Не выбрано ни одного клипа для экспорта")

    out_dir = Path(req.output_dir).expanduser().resolve() if req.output_dir else EXPORTS_DIR
    out_dir.mkdir(parents=True, exist_ok=True)

    job = jobs.create("export", f"Подготовка рендера ({len(target_clips)} клип.)…", project_id=project_id)

    def _worker() -> None:
        outputs: list[dict[str, Any]] = []
        try:
            video_path = Path(raw["video_path"])
            total = len(target_clips)

            for idx, clip in enumerate(target_clips):
                if jobs.is_cancelled(job.id):
                    raise JobCancelledError("Отменено пользователем")
                banner_raw = db.get_banner_raw(clip.banner.banner_id) if (clip.banner.enabled and clip.banner.banner_id) else None
                safe_proj = _sanitize_filename(proj.title)[:32]
                safe_clip = _sanitize_filename(clip.title)[:32]
                out_name = f"{safe_proj}_{idx + 1:02d}_{safe_clip}_{clip.id[:4]}.mp4"
                out_path = out_dir / out_name

                def _r_cb(pct: float, msg: str, i: int = idx, name: str = clip.title) -> None:
                    overall = ((i + pct / 100.0) / total) * 100.0
                    jobs.update(
                        job.id,
                        status="running",
                        stage="render",
                        progress=overall,
                        message=f"[{i + 1}/{total}] {name}: {msg}",
                    )

                jobs.update(
                    job.id,
                    status="running",
                    stage="render",
                    progress=(idx / total) * 100.0,
                    message=f"[{idx + 1}/{total}] Рендер «{clip.title}»…",
                )

                render_clip(
                    video_path=video_path,
                    src_w=proj.width,
                    src_h=proj.height,
                    src_fps=proj.fps,
                    clip=clip,
                    banner_asset=banner_raw,
                    output_path=out_path,
                    quality=req.quality,
                    encoder=req.encoder,
                    progress_cb=_r_cb,
                    cancel_check=lambda: jobs.is_cancelled(job.id),
                    register_proc=lambda p: jobs.register_process(job.id, p),
                )

                clip.last_export_path = str(out_path)
                db.update_clip(clip)
                outputs.append(
                    {
                        "clip_id": clip.id,
                        "title": clip.title,
                        "path": str(out_path),
                        "filename": out_path.name,
                        "size": out_path.stat().st_size if out_path.exists() else 0,
                    }
                )

            jobs.update(
                job.id,
                status="completed",
                stage="done",
                progress=100.0,
                message=f"Экспортировано клипов: {len(outputs)}",
                result={"outputs": outputs, "output_dir": str(out_dir)},
            )
        except JobCancelledError:
            jobs.update(
                job.id,
                status="cancelled",
                stage="cancelled",
                message=f"Экспорт прерван пользователем (готово до отмены: {len(outputs)})",
                result={"outputs": outputs, "output_dir": str(out_dir)} if outputs else None,
            )
        except Exception as exc:
            if jobs.is_cancelled(job.id):
                jobs.update(
                    job.id,
                    status="cancelled",
                    stage="cancelled",
                    message=f"Экспорт прерван пользователем (готово до отмены: {len(outputs)})",
                    result={"outputs": outputs, "output_dir": str(out_dir)} if outputs else None,
                )
            else:
                jobs.update(job.id, status="failed", stage="error", error=str(exc), message=f"Ошибка рендера: {exc}")

    threading.Thread(target=_worker, daemon=True).start()
    return job


# ----------------- Banners Library -----------------
@app.get("/api/banners", response_model=list[BannerAsset])
def list_banners() -> list[BannerAsset]:
    return db.list_banners()


@app.post("/api/banners", response_model=BannerAsset)
async def upload_banner(file: UploadFile = File(...), name: str = Form("")) -> BannerAsset:
    orig_name = file.filename or "banner.png"
    ext = Path(orig_name).suffix.lower()
    allowed = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".webm", ".mov"}
    if ext not in allowed:
        raise HTTPException(400, f"Неподдерживаемый формат баннера: {ext}. Поддерживаются PNG, JPG, WEBP, GIF, MP4, WEBM, MOV.")

    banner_id = uuid.uuid4().hex[:12]
    filename = f"{banner_id}{ext}"
    dest = BANNERS_DIR / filename

    with open(dest, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            out.write(chunk)

    try:
        info = probe_banner(dest)
    except Exception as exc:
        dest.unlink(missing_ok=True)
        raise HTTPException(400, f"Не удалось прочитать баннер: {exc}") from exc

    asset = BannerAsset(
        id=banner_id,
        name=name.strip() or Path(orig_name).stem,
        filename=filename,
        media_type=info["media_type"],
        width=info["width"],
        height=info["height"],
        duration=info["duration"],
        file_size=info["file_size"],
        created_at=db.now_iso(),
    )
    db.save_banner_asset(asset, str(dest))
    return asset


@app.delete("/api/banners/{banner_id}")
def delete_banner(banner_id: str) -> dict[str, Any]:
    raw = db.delete_banner(banner_id)
    if not raw:
        raise HTTPException(404, "Баннер не найден")
    Path(raw["file_path"]).unlink(missing_ok=True)
    return {"deleted": True, "id": banner_id}


# ----------------- Subtitle Presets -----------------
@app.get("/api/presets", response_model=list[SubtitlePreset])
def list_presets() -> list[SubtitlePreset]:
    return db.list_presets()


@app.post("/api/presets", response_model=SubtitlePreset)
def create_preset(req: CreatePresetRequest) -> SubtitlePreset:
    name = req.name.strip()
    if not name:
        raise HTTPException(400, "Введите название пресета")
    preset = SubtitlePreset(
        id=f"preset-{uuid.uuid4().hex[:10]}",
        name=name,
        builtin=False,
        style=req.style,
        created_at=db.now_iso(),
    )
    db.save_preset(preset)
    return preset


@app.delete("/api/presets/{preset_id}")
def delete_preset(preset_id: str) -> dict[str, Any]:
    ok = db.delete_preset(preset_id)
    if not ok:
        raise HTTPException(400, "Пресет не найден или является встроенным")
    return {"deleted": True, "id": preset_id}


# ----------------- TikTok Auto-Publishing & Queue -----------------
@app.get("/api/tiktok/settings", response_model=TikTokAppSettingsPublic)
def get_tiktok_settings_endpoint() -> TikTokAppSettingsPublic:
    return db.get_tiktok_settings_public()


@app.put("/api/tiktok/settings", response_model=TikTokAppSettingsPublic)
def save_tiktok_settings_endpoint(req: TikTokAppSettingsUpdate) -> TikTokAppSettingsPublic:
    current = db.get_tiktok_settings()
    if req.clear_client_secret:
        next_secret = ""
    elif req.client_secret is not None and req.client_secret.strip():
        next_secret = req.client_secret.strip()
    else:
        next_secret = current.client_secret

    merged = TikTokAppSettings(
        client_key=req.client_key.strip(),
        client_secret=next_secret,
        redirect_uri=req.redirect_uri.strip() or "http://127.0.0.1:3455/callback",
        pkce_encoding=req.pkce_encoding,
        default_publish_mode=req.default_publish_mode,
        default_privacy_level=req.default_privacy_level,
        default_disable_comment=req.default_disable_comment,
        default_disable_duet=req.default_disable_duet,
        default_disable_stitch=req.default_disable_stitch,
        default_hashtags=req.default_hashtags.strip(),
        scheduler_enabled=req.scheduler_enabled,
        schedule_interval_hours=req.schedule_interval_hours,
    )
    pub = db.save_tiktok_settings(merged)
    if merged.scheduler_enabled:
        tiktok_scheduler.wake()
    return pub


@app.post("/api/tiktok/oauth/start")
def tiktok_oauth_start() -> dict[str, Any]:
    settings = db.get_tiktok_settings()
    try:
        return tiktok_oauth.start(settings)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(500, f"Не удалось запустить авторизацию TikTok: {exc}") from exc


@app.get("/api/tiktok/oauth/status/{state}")
def tiktok_oauth_status(state: str) -> dict[str, Any]:
    return tiktok_oauth.get_status(state)


@app.post("/api/tiktok/oauth/exchange", response_model=TikTokAccountPublic)
def tiktok_oauth_exchange(req: TikTokOAuthExchangeRequest) -> TikTokAccountPublic:
    try:
        return tiktok_oauth.exchange_code(code=req.code, state=req.state)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/tiktok/accounts", response_model=list[TikTokAccountPublic])
def list_tiktok_accounts_endpoint() -> list[TikTokAccountPublic]:
    return db.list_tiktok_accounts()


@app.post("/api/tiktok/accounts/{account_id}/refresh", response_model=TikTokAccountPublic)
def refresh_tiktok_account_endpoint(account_id: str) -> TikTokAccountPublic:
    try:
        return refresh_tiktok_account_info(account_id)
    except Exception as exc:
        raise HTTPException(400, str(exc)) from exc


@app.delete("/api/tiktok/accounts/{account_id}")
def delete_tiktok_account_endpoint(account_id: str) -> dict[str, Any]:
    ok = db.delete_tiktok_account(account_id)
    if not ok:
        raise HTTPException(404, "Аккаунт TikTok не найден")
    return {"deleted": True, "id": account_id}


@app.post("/api/tiktok/generate-caption")
def generate_tiktok_caption_endpoint(req: TikTokGenerateCaptionRequest) -> dict[str, Any]:
    proj = db.get_project_detail(req.project_id)
    clip = db.get_clip(req.project_id, req.clip_id)
    if not proj or not clip:
        raise HTTPException(404, "Проект или клип не найден")
    return generate_tiktok_caption(
        project_title=proj.title,
        clip=clip,
        custom_prompt=req.custom_prompt,
    )


@app.get("/api/tiktok/posts", response_model=list[TikTokPostItem])
def list_tiktok_posts_endpoint() -> list[TikTokPostItem]:
    return db.list_tiktok_posts(limit=120)


@app.post("/api/tiktok/posts/enqueue", response_model=list[TikTokPostItem])
def enqueue_tiktok_posts_endpoint(req: TikTokEnqueueRequest) -> list[TikTokPostItem]:
    proj = db.get_project_detail(req.project_id)
    if not proj:
        raise HTTPException(404, "Проект не найден")
    acc_raw = db.get_tiktok_account_raw(req.account_id)
    if not acc_raw:
        raise HTTPException(400, "Выберите подключённый аккаунт TikTok")

    clip_map = {c.id: c for c in proj.clips}
    targets = [clip_map[cid] for cid in req.clip_ids if cid in clip_map]
    if not targets:
        raise HTTPException(400, "Не выбрано ни одного клипа для публикации")

    base_dt: datetime | None = None
    if req.schedule_mode == "schedule":
        if req.start_at:
            try:
                parsed = datetime.fromisoformat(req.start_at.replace("Z", "+00:00"))
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=timezone.utc)
                base_dt = parsed.astimezone(timezone.utc)
            except Exception as exc:
                raise HTTPException(400, f"Неверный формат даты/времени расписания: {exc}") from exc
        else:
            base_dt = datetime.now(timezone.utc)

    created_items: list[TikTokPostItem] = []
    acc_name = acc_raw.get("display_name") or acc_raw.get("username") or "TikTok"
    ts = db.now_iso()

    for idx, clip in enumerate(targets):
        caption = (req.captions.get(clip.id) or "").strip()
        if not caption and req.auto_generate_captions:
            gen = generate_tiktok_caption(project_title=proj.title, clip=clip)
            caption = gen["caption"]

        sched_iso: str | None = None
        if base_dt is not None:
            sched_iso = (base_dt + timedelta(hours=req.interval_hours * idx)).isoformat()

        existing_video = (
            clip.last_export_path
            if (clip.last_export_path and Path(clip.last_export_path).exists())
            else None
        )
        post = TikTokPostItem(
            id=f"tt_{uuid.uuid4().hex[:10]}",
            project_id=proj.id,
            clip_id=clip.id,
            clip_title=clip.title,
            account_id=req.account_id,
            account_name=acc_name,
            publish_mode=req.publish_mode,
            caption=caption,
            privacy_level=req.privacy_level,
            disable_comment=req.disable_comment,
            disable_duet=req.disable_duet,
            disable_stitch=req.disable_stitch,
            quality=req.quality,
            encoder=req.encoder,
            status="scheduled",
            progress=0.0,
            status_message="Запланировано" if sched_iso else "В очереди на публикацию…",
            scheduled_at=sched_iso,
            video_path=existing_video,
            created_at=ts,
            updated_at=ts,
        )
        db.create_tiktok_post(post)
        created_items.append(post)

    # Ensure scheduler is awake if publishing now or due soon
    tiktok_scheduler.wake()
    return created_items


@app.post("/api/tiktok/posts/{post_id}/publish-now", response_model=TikTokPostItem)
def publish_tiktok_post_now_endpoint(post_id: str) -> TikTokPostItem:
    post = db.get_tiktok_post(post_id)
    if not post:
        raise HTTPException(404, "Публикация не найдена")
    if post.status in ("rendering", "uploading", "processing"):
        raise HTTPException(409, "Публикация уже выполняется")
    updated = db.update_tiktok_post(
        post_id,
        status="scheduled",
        progress=0.0,
        scheduled_at=None,
        status_message="Запуск публикации…",
        error=None,
    )
    tiktok_scheduler.wake()
    assert updated is not None
    return updated


@app.post("/api/tiktok/posts/{post_id}/cancel", response_model=TikTokPostItem)
def cancel_tiktok_post_endpoint(post_id: str) -> TikTokPostItem:
    updated = tiktok_scheduler.cancel_post(post_id)
    if not updated:
        raise HTTPException(404, "Публикация не найдена")
    return updated


@app.delete("/api/tiktok/posts/{post_id}")
def delete_tiktok_post_endpoint(post_id: str) -> dict[str, Any]:
    tiktok_scheduler.cancel_post(post_id)
    ok = db.delete_tiktok_post(post_id)
    if not ok:
        raise HTTPException(404, "Публикация не найдена")
    return {"deleted": True, "id": post_id}


# ----------------- Media Streaming (Range-supported) -----------------
@app.get("/api/media/projects/{project_id}/video")
def serve_project_video(project_id: str):
    raw = db.get_project_raw(project_id)
    if not raw or not Path(raw["video_path"]).exists():
        raise HTTPException(404, "Видео не найдено")
    path = Path(raw["video_path"])
    mime = mimetypes.guess_type(str(path))[0] or "video/mp4"
    return FileResponse(str(path), media_type=mime, filename=path.name)


@app.get("/api/media/projects/{project_id}/thumb")
def serve_project_thumb(project_id: str):
    raw = db.get_project_raw(project_id)
    if not raw or not raw.get("thumb_path") or not Path(raw["thumb_path"]).exists():
        raise HTTPException(404, "Превью не найдено")
    return FileResponse(str(raw["thumb_path"]), media_type="image/jpeg")


@app.get("/api/media/banners/{banner_id}")
def serve_banner(banner_id: str):
    raw = db.get_banner_raw(banner_id)
    if not raw or not Path(raw["file_path"]).exists():
        raise HTTPException(404, "Баннер не найден")
    path = Path(raw["file_path"])
    mime = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    return FileResponse(str(path), media_type=mime)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("KADR_PORT", "8765"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
