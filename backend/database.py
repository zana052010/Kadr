from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from config import DB_PATH
from models import (
    AiSettings,
    AiSettingsPublic,
    BannerAsset,
    BannerConfig,
    CameraKeyframe,
    Clip,
    ClipScores,
    FacecamRect,
    ProjectDetail,
    ProjectSummary,
    SubtitlePreset,
    SubtitleStyle,
    TikTokAccountPublic,
    TikTokAppSettings,
    TikTokAppSettingsPublic,
    TikTokPostItem,
    WordToken,
)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


BUILTIN_PRESETS: list[tuple[str, str, SubtitleStyle]] = [
    (
        "preset-monochrome",
        "Монохром Studio",
        SubtitleStyle(
            font_family="DejaVu Sans",
            font_size=58,
            words_per_line=3,
            text_color="#9E9E9E",
            highlight_color="#FFFFFF",
            outline_color="#000000",
            outline_width=5.0,
            box_enabled=False,
            uppercase=True,
            bold=True,
            y=0.77,
        ),
    ),
    (
        "preset-reels-yellow",
        "Reels Акцент",
        SubtitleStyle(
            font_family="DejaVu Sans",
            font_size=62,
            words_per_line=3,
            text_color="#FFFFFF",
            highlight_color="#FACC15",
            outline_color="#000000",
            outline_width=5.5,
            box_enabled=False,
            uppercase=True,
            bold=True,
            y=0.76,
        ),
    ),
    (
        "preset-cinema-box",
        "Тёмная плашка",
        SubtitleStyle(
            font_family="DejaVu Sans",
            font_size=50,
            words_per_line=4,
            text_color="#BDBDBD",
            highlight_color="#FFFFFF",
            outline_color="#000000",
            outline_width=0.0,
            box_enabled=True,
            box_color="#0A0A0A",
            box_opacity=0.82,
            uppercase=False,
            bold=True,
            y=0.80,
        ),
    ),
    (
        "preset-clean-classic",
        "Чистая классика",
        SubtitleStyle(
            font_family="Liberation Sans",
            font_size=46,
            words_per_line=5,
            text_color="#E5E5E5",
            highlight_color="#FFFFFF",
            outline_color="#000000",
            outline_width=3.5,
            box_enabled=False,
            uppercase=False,
            bold=False,
            y=0.86,
        ),
    ),
]


def _ensure_column(conn: sqlite3.Connection, table: str, col: str, ddl: str) -> None:
    cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if col not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                source_type TEXT NOT NULL,
                source_url TEXT,
                video_path TEXT NOT NULL,
                thumb_path TEXT,
                duration REAL NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                fps REAL NOT NULL,
                language TEXT NOT NULL,
                whisper_model TEXT NOT NULL,
                waveform_json TEXT NOT NULL,
                motion_curve_json TEXT NOT NULL DEFAULT '[]',
                vision_frames_json TEXT NOT NULL DEFAULT '[]',
                detected_facecam_json TEXT,
                transcript_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS clips (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                sort_order INTEGER NOT NULL DEFAULT 0,
                title TEXT NOT NULL,
                start REAL NOT NULL,
                end REAL NOT NULL,
                selected INTEGER NOT NULL DEFAULT 1,
                scores_json TEXT NOT NULL,
                aspect_mode TEXT NOT NULL,
                crop_offset_x REAL NOT NULL DEFAULT 0.5,
                smart_track INTEGER NOT NULL DEFAULT 1,
                camera_track_json TEXT NOT NULL DEFAULT '[]',
                facecam_rect_json TEXT NOT NULL DEFAULT '{"x":0.0,"y":0.0,"w":0.28,"h":0.32}',
                split_ratio REAL NOT NULL DEFAULT 0.36,
                words_json TEXT NOT NULL,
                subtitle_style_json TEXT NOT NULL,
                banner_json TEXT NOT NULL,
                last_export_path TEXT
            );

            CREATE TABLE IF NOT EXISTS banners (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                filename TEXT NOT NULL,
                file_path TEXT NOT NULL,
                media_type TEXT NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                duration REAL NOT NULL DEFAULT 0,
                file_size INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS subtitle_presets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                builtin INTEGER NOT NULL DEFAULT 0,
                style_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tiktok_accounts (
                id TEXT PRIMARY KEY,
                open_id TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL,
                username TEXT NOT NULL DEFAULT '',
                avatar_url TEXT NOT NULL DEFAULT '',
                access_token TEXT NOT NULL,
                refresh_token TEXT NOT NULL DEFAULT '',
                token_expires_at TEXT NOT NULL DEFAULT '',
                refresh_expires_at TEXT NOT NULL DEFAULT '',
                scopes_json TEXT NOT NULL DEFAULT '[]',
                creator_info_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tiktok_posts (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                clip_id TEXT NOT NULL,
                clip_title TEXT NOT NULL,
                account_id TEXT NOT NULL,
                account_name TEXT NOT NULL DEFAULT '',
                publish_mode TEXT NOT NULL DEFAULT 'inbox',
                caption TEXT NOT NULL DEFAULT '',
                privacy_level TEXT NOT NULL DEFAULT 'SELF_ONLY',
                disable_comment INTEGER NOT NULL DEFAULT 0,
                disable_duet INTEGER NOT NULL DEFAULT 0,
                disable_stitch INTEGER NOT NULL DEFAULT 0,
                quality TEXT NOT NULL DEFAULT 'standard',
                encoder TEXT NOT NULL DEFAULT 'auto',
                status TEXT NOT NULL DEFAULT 'scheduled',
                progress REAL NOT NULL DEFAULT 0,
                status_message TEXT NOT NULL DEFAULT '',
                scheduled_at TEXT,
                publish_id TEXT,
                video_path TEXT,
                error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )

        # Safe forward migrations for existing databases
        _ensure_column(conn, "projects", "motion_curve_json", "TEXT NOT NULL DEFAULT '[]'")
        _ensure_column(conn, "projects", "vision_frames_json", "TEXT NOT NULL DEFAULT '[]'")
        _ensure_column(conn, "projects", "detected_facecam_json", "TEXT")
        _ensure_column(conn, "clips", "smart_track", "INTEGER NOT NULL DEFAULT 1")
        _ensure_column(conn, "clips", "camera_track_json", "TEXT NOT NULL DEFAULT '[]'")
        _ensure_column(
            conn,
            "clips",
            "facecam_rect_json",
            "TEXT NOT NULL DEFAULT '{\"x\":0.0,\"y\":0.0,\"w\":0.28,\"h\":0.32}'",
        )
        _ensure_column(conn, "clips", "split_ratio", "REAL NOT NULL DEFAULT 0.36")
        _ensure_column(conn, "clips", "split_cam_mode", "TEXT NOT NULL DEFAULT 'auto'")
        _ensure_column(conn, "clips", "split_game_mode", "TEXT NOT NULL DEFAULT 'center'")
        _ensure_column(conn, "clips", "picked_by", "TEXT NOT NULL DEFAULT 'local'")
        _ensure_column(conn, "clips", "ai_reason", "TEXT")

        # Seed built-in presets if missing
        ts = now_iso()
        for preset_id, name, style in BUILTIN_PRESETS:
            conn.execute(
                """
                INSERT OR IGNORE INTO subtitle_presets (id, name, builtin, style_json, created_at)
                VALUES (?, ?, 1, ?, ?)
                """,
                (preset_id, name, style.model_dump_json(), ts),
            )


def _row_to_clip(row: sqlite3.Row) -> Clip:
    keys = row.keys()
    raw_track = json.loads(row["camera_track_json"]) if "camera_track_json" in keys and row["camera_track_json"] else []
    raw_facecam = row["facecam_rect_json"] if "facecam_rect_json" in keys and row["facecam_rect_json"] else None
    return Clip(
        id=row["id"],
        project_id=row["project_id"],
        title=row["title"],
        start=row["start"],
        end=row["end"],
        selected=bool(row["selected"]),
        scores=ClipScores.model_validate_json(row["scores_json"]),
        picked_by=row["picked_by"] if "picked_by" in keys and row["picked_by"] else "local",
        ai_reason=row["ai_reason"] if "ai_reason" in keys else None,
        aspect_mode=row["aspect_mode"],
        crop_offset_x=row["crop_offset_x"],
        smart_track=bool(row["smart_track"]) if "smart_track" in keys else True,
        camera_track=[CameraKeyframe.model_validate(k) for k in raw_track],
        facecam_rect=FacecamRect.model_validate_json(raw_facecam) if raw_facecam else FacecamRect(),
        split_ratio=float(row["split_ratio"]) if "split_ratio" in keys else 0.36,
        split_cam_mode=row["split_cam_mode"] if "split_cam_mode" in keys and row["split_cam_mode"] else "auto",
        split_game_mode=row["split_game_mode"] if "split_game_mode" in keys and row["split_game_mode"] else "center",
        words=[WordToken.model_validate(w) for w in json.loads(row["words_json"])],
        subtitle_style=SubtitleStyle.model_validate_json(row["subtitle_style_json"]),
        banner=BannerConfig.model_validate_json(row["banner_json"]),
        last_export_path=row["last_export_path"],
    )


def save_project(
    *,
    project_id: str,
    title: str,
    source_type: str,
    source_url: str | None,
    video_path: str,
    thumb_path: str | None,
    duration: float,
    width: int,
    height: int,
    fps: float,
    language: str,
    whisper_model: str,
    waveform: list[float],
    motion_curve: list[float],
    vision_frames: list[dict[str, Any]],
    detected_facecam: FacecamRect | None,
    transcript: list[WordToken],
    clips: list[Clip],
) -> None:
    ts = now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO projects (
                id, title, source_type, source_url, video_path, thumb_path,
                duration, width, height, fps, language, whisper_model,
                waveform_json, motion_curve_json, vision_frames_json, detected_facecam_json,
                transcript_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                project_id,
                title,
                source_type,
                source_url,
                video_path,
                thumb_path,
                duration,
                width,
                height,
                fps,
                language,
                whisper_model,
                json.dumps(waveform),
                json.dumps(motion_curve),
                json.dumps(vision_frames),
                detected_facecam.model_dump_json() if detected_facecam else None,
                json.dumps([w.model_dump() for w in transcript], ensure_ascii=False),
                ts,
                ts,
            ),
        )
        for idx, clip in enumerate(clips):
            _insert_clip(conn, clip, idx)


def update_project_vision(
    project_id: str,
    motion_curve: list[float],
    vision_frames: list[dict[str, Any]],
    detected_facecam: FacecamRect | None,
) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE projects
            SET motion_curve_json = ?, vision_frames_json = ?, detected_facecam_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(motion_curve),
                json.dumps(vision_frames),
                detected_facecam.model_dump_json() if detected_facecam else None,
                now_iso(),
                project_id,
            ),
        )


def _insert_clip(conn: sqlite3.Connection, clip: Clip, sort_order: int) -> None:
    conn.execute(
        """
        INSERT INTO clips (
            id, project_id, sort_order, title, start, end, selected,
            scores_json, picked_by, ai_reason, aspect_mode, crop_offset_x, smart_track,
            camera_track_json, facecam_rect_json, split_ratio, split_cam_mode, split_game_mode,
            words_json, subtitle_style_json, banner_json, last_export_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            clip.id,
            clip.project_id,
            sort_order,
            clip.title,
            clip.start,
            clip.end,
            1 if clip.selected else 0,
            clip.scores.model_dump_json(),
            clip.picked_by,
            clip.ai_reason,
            clip.aspect_mode,
            clip.crop_offset_x,
            1 if clip.smart_track else 0,
            json.dumps([k.model_dump() for k in clip.camera_track]),
            clip.facecam_rect.model_dump_json(),
            clip.split_ratio,
            clip.split_cam_mode,
            clip.split_game_mode,
            json.dumps([w.model_dump() for w in clip.words], ensure_ascii=False),
            clip.subtitle_style.model_dump_json(),
            clip.banner.model_dump_json(),
            clip.last_export_path,
        ),
    )


def list_projects() -> list[ProjectSummary]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT p.*, (SELECT COUNT(*) FROM clips c WHERE c.project_id = p.id) AS clip_count
            FROM projects p
            ORDER BY p.updated_at DESC
            """
        ).fetchall()
        return [
            ProjectSummary(
                id=r["id"],
                title=r["title"],
                source_type=r["source_type"],
                source_url=r["source_url"],
                duration=r["duration"],
                width=r["width"],
                height=r["height"],
                fps=r["fps"],
                language=r["language"],
                whisper_model=r["whisper_model"],
                clip_count=r["clip_count"],
                has_thumb=bool(r["thumb_path"]),
                has_facecam=bool(r["detected_facecam_json"]),
                created_at=r["created_at"],
                updated_at=r["updated_at"],
            )
            for r in rows
        ]


def get_project_raw(project_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            return None
        return dict(row)


def get_project_detail(project_id: str) -> ProjectDetail | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            return None
        clip_rows = conn.execute(
            "SELECT * FROM clips WHERE project_id = ? ORDER BY sort_order ASC, start ASC",
            (project_id,),
        ).fetchall()
        raw_fc = row["detected_facecam_json"]
        return ProjectDetail(
            id=row["id"],
            title=row["title"],
            source_type=row["source_type"],
            source_url=row["source_url"],
            duration=row["duration"],
            width=row["width"],
            height=row["height"],
            fps=row["fps"],
            language=row["language"],
            whisper_model=row["whisper_model"],
            waveform=json.loads(row["waveform_json"]),
            motion_curve=json.loads(row["motion_curve_json"] or "[]"),
            detected_facecam=FacecamRect.model_validate_json(raw_fc) if raw_fc else None,
            transcript=[WordToken.model_validate(w) for w in json.loads(row["transcript_json"])],
            clips=[_row_to_clip(c) for c in clip_rows],
            has_thumb=bool(row["thumb_path"]),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )


def delete_project(project_id: str) -> dict[str, Any] | None:
    raw = get_project_raw(project_id)
    if not raw:
        return None
    with get_conn() as conn:
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    return raw


def replace_project_clips(project_id: str, clips: list[Clip]) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM clips WHERE project_id = ?", (project_id,))
        for idx, clip in enumerate(clips):
            _insert_clip(conn, clip, idx)
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), project_id))


def add_clip(clip: Clip) -> Clip:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_ord FROM clips WHERE project_id = ?",
            (clip.project_id,),
        ).fetchone()
        _insert_clip(conn, clip, int(row["next_ord"]))
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), clip.project_id))
    return clip


def get_clip(project_id: str, clip_id: str) -> Clip | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM clips WHERE id = ? AND project_id = ?",
            (clip_id, project_id),
        ).fetchone()
        return _row_to_clip(row) if row else None


def update_clip(clip: Clip) -> Clip:
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE clips SET
                title = ?, start = ?, end = ?, selected = ?,
                scores_json = ?, aspect_mode = ?, crop_offset_x = ?,
                smart_track = ?, camera_track_json = ?, facecam_rect_json = ?, split_ratio = ?, split_cam_mode = ?, split_game_mode = ?,
                words_json = ?, subtitle_style_json = ?, banner_json = ?,
                last_export_path = ?
            WHERE id = ? AND project_id = ?
            """,
            (
                clip.title,
                clip.start,
                clip.end,
                1 if clip.selected else 0,
                clip.scores.model_dump_json(),
                clip.aspect_mode,
                clip.crop_offset_x,
                1 if clip.smart_track else 0,
                json.dumps([k.model_dump() for k in clip.camera_track]),
                clip.facecam_rect.model_dump_json(),
                clip.split_ratio,
                clip.split_cam_mode,
                clip.split_game_mode,
                json.dumps([w.model_dump() for w in clip.words], ensure_ascii=False),
                clip.subtitle_style.model_dump_json(),
                clip.banner.model_dump_json(),
                clip.last_export_path,
                clip.id,
                clip.project_id,
            ),
        )
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), clip.project_id))
    return clip


def delete_clip(project_id: str, clip_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM clips WHERE id = ? AND project_id = ?", (clip_id, project_id))
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), project_id))
        return cur.rowcount > 0


def apply_banner_to_all_clips(project_id: str, banner: BannerConfig) -> int:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE clips SET banner_json = ?, last_export_path = NULL WHERE project_id = ?",
            (banner.model_dump_json(), project_id),
        )
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), project_id))
        return cur.rowcount


def apply_subtitle_style_to_all_clips(project_id: str, style: SubtitleStyle) -> int:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE clips SET subtitle_style_json = ?, last_export_path = NULL WHERE project_id = ?",
            (style.model_dump_json(), project_id),
        )
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), project_id))
        return cur.rowcount


def apply_facecam_to_all_clips(
    project_id: str,
    facecam: FacecamRect,
    split_ratio: float,
    split_cam_mode: str,
    split_game_mode: str,
) -> int:
    with get_conn() as conn:
        cur = conn.execute(
            """
            UPDATE clips
            SET facecam_rect_json = ?, split_ratio = ?, split_cam_mode = ?, split_game_mode = ?, last_export_path = NULL
            WHERE project_id = ?
            """,
            (facecam.model_dump_json(), split_ratio, split_cam_mode, split_game_mode, project_id),
        )
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), project_id))
        return cur.rowcount


# Banners library
def save_banner_asset(asset: BannerAsset, file_path: str) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO banners (id, name, filename, file_path, media_type, width, height, duration, file_size, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                asset.id,
                asset.name,
                asset.filename,
                file_path,
                asset.media_type,
                asset.width,
                asset.height,
                asset.duration,
                asset.file_size,
                asset.created_at,
            ),
        )


def list_banners() -> list[BannerAsset]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM banners ORDER BY created_at DESC").fetchall()
        return [
            BannerAsset(
                id=r["id"],
                name=r["name"],
                filename=r["filename"],
                media_type=r["media_type"],
                width=r["width"],
                height=r["height"],
                duration=r["duration"],
                file_size=r["file_size"],
                created_at=r["created_at"],
            )
            for r in rows
        ]


def get_banner_raw(banner_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM banners WHERE id = ?", (banner_id,)).fetchone()
        return dict(row) if row else None


def delete_banner(banner_id: str) -> dict[str, Any] | None:
    raw = get_banner_raw(banner_id)
    if not raw:
        return None
    with get_conn() as conn:
        conn.execute("DELETE FROM banners WHERE id = ?", (banner_id,))
    return raw


# Subtitle presets
def list_presets() -> list[SubtitlePreset]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM subtitle_presets ORDER BY builtin DESC, created_at DESC"
        ).fetchall()
        return [
            SubtitlePreset(
                id=r["id"],
                name=r["name"],
                builtin=bool(r["builtin"]),
                style=SubtitleStyle.model_validate_json(r["style_json"]),
                created_at=r["created_at"],
            )
            for r in rows
        ]


def save_preset(preset: SubtitlePreset) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO subtitle_presets (id, name, builtin, style_json, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (preset.id, preset.name, 1 if preset.builtin else 0, preset.style.model_dump_json(), preset.created_at),
        )


def delete_preset(preset_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM subtitle_presets WHERE id = ? AND builtin = 0", (preset_id,))
        return cur.rowcount > 0


# AI API Settings
def mask_api_key(key: str) -> str:
    k = (key or "").strip()
    if not k:
        return ""
    if len(k) <= 8:
        return "•" * len(k)
    return f"{k[:4]}••••••••{k[-4:]}"


def get_ai_settings() -> AiSettings:
    with get_conn() as conn:
        row = conn.execute("SELECT value_json FROM app_settings WHERE key = 'ai_settings'").fetchone()
        if not row:
            return AiSettings()
        try:
            return AiSettings.model_validate_json(row["value_json"])
        except Exception:
            return AiSettings()


def get_ai_settings_public() -> AiSettingsPublic:
    s = get_ai_settings()
    return AiSettingsPublic(
        provider_preset=s.provider_preset,
        base_url=s.base_url,
        model=s.model,
        temperature=s.temperature,
        has_api_key=bool(s.api_key.strip()),
        api_key_masked=mask_api_key(s.api_key),
    )


def save_ai_settings(settings: AiSettings) -> AiSettingsPublic:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json, updated_at)
            VALUES ('ai_settings', ?, ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
            """,
            (settings.model_dump_json(), now_iso()),
        )
    return get_ai_settings_public()


# ----------------- TikTok Settings, Accounts & Queue -----------------
def get_tiktok_settings() -> TikTokAppSettings:
    with get_conn() as conn:
        row = conn.execute("SELECT value_json FROM app_settings WHERE key = 'tiktok_settings'").fetchone()
        if not row:
            return TikTokAppSettings()
        try:
            return TikTokAppSettings.model_validate_json(row["value_json"])
        except Exception:
            return TikTokAppSettings()


def get_tiktok_settings_public() -> TikTokAppSettingsPublic:
    s = get_tiktok_settings()
    return TikTokAppSettingsPublic(
        client_key=s.client_key,
        has_client_secret=bool(s.client_secret.strip()),
        client_secret_masked=mask_api_key(s.client_secret),
        redirect_uri=s.redirect_uri,
        pkce_encoding=s.pkce_encoding,
        default_publish_mode=s.default_publish_mode,
        default_privacy_level=s.default_privacy_level,
        default_disable_comment=s.default_disable_comment,
        default_disable_duet=s.default_disable_duet,
        default_disable_stitch=s.default_disable_stitch,
        default_hashtags=s.default_hashtags,
        scheduler_enabled=s.scheduler_enabled,
        schedule_interval_hours=s.schedule_interval_hours,
    )


def save_tiktok_settings(settings: TikTokAppSettings) -> TikTokAppSettingsPublic:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json, updated_at)
            VALUES ('tiktok_settings', ?, ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
            """,
            (settings.model_dump_json(), now_iso()),
        )
    return get_tiktok_settings_public()


def _row_to_tiktok_account_public(row: sqlite3.Row) -> TikTokAccountPublic:
    scopes = json.loads(row["scopes_json"] or "[]")
    cinfo = json.loads(row["creator_info_json"] or "{}")
    return TikTokAccountPublic(
        id=row["id"],
        open_id=row["open_id"],
        display_name=row["display_name"],
        username=row["username"] or "",
        avatar_url=row["avatar_url"] or "",
        scopes=scopes if isinstance(scopes, list) else [],
        privacy_level_options=cinfo.get("privacy_level_options") or [],
        max_video_post_duration_sec=int(cinfo.get("max_video_post_duration_sec") or 600),
        comment_disabled=bool(cinfo.get("comment_disabled", False)),
        duet_disabled=bool(cinfo.get("duet_disabled", False)),
        stitch_disabled=bool(cinfo.get("stitch_disabled", False)),
        token_expires_at=row["token_expires_at"] or "",
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def list_tiktok_accounts() -> list[TikTokAccountPublic]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM tiktok_accounts ORDER BY updated_at DESC").fetchall()
        return [_row_to_tiktok_account_public(r) for r in rows]


def get_tiktok_account_raw(account_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM tiktok_accounts WHERE id = ?", (account_id,)).fetchone()
        return dict(row) if row else None


def upsert_tiktok_account(
    *,
    account_id: str,
    open_id: str,
    display_name: str,
    username: str,
    avatar_url: str,
    access_token: str,
    refresh_token: str,
    token_expires_at: str,
    refresh_expires_at: str,
    scopes: list[str],
    creator_info: dict[str, Any] | None = None,
) -> TikTokAccountPublic:
    ts = now_iso()
    with get_conn() as conn:
        existing = conn.execute("SELECT id, creator_info_json FROM tiktok_accounts WHERE open_id = ?", (open_id,)).fetchone()
        if existing:
            acc_id = existing["id"]
            cinfo_json = json.dumps(creator_info, ensure_ascii=False) if creator_info is not None else existing["creator_info_json"]
            conn.execute(
                """
                UPDATE tiktok_accounts SET
                    display_name = ?, username = ?, avatar_url = ?,
                    access_token = ?, refresh_token = ?,
                    token_expires_at = ?, refresh_expires_at = ?,
                    scopes_json = ?, creator_info_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    display_name,
                    username,
                    avatar_url,
                    access_token,
                    refresh_token,
                    token_expires_at,
                    refresh_expires_at,
                    json.dumps(scopes),
                    cinfo_json,
                    ts,
                    acc_id,
                ),
            )
        else:
            acc_id = account_id
            conn.execute(
                """
                INSERT INTO tiktok_accounts (
                    id, open_id, display_name, username, avatar_url,
                    access_token, refresh_token, token_expires_at, refresh_expires_at,
                    scopes_json, creator_info_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    acc_id,
                    open_id,
                    display_name,
                    username,
                    avatar_url,
                    access_token,
                    refresh_token,
                    token_expires_at,
                    refresh_expires_at,
                    json.dumps(scopes),
                    json.dumps(creator_info or {}, ensure_ascii=False),
                    ts,
                    ts,
                ),
            )
        row = conn.execute("SELECT * FROM tiktok_accounts WHERE id = ?", (acc_id,)).fetchone()
        return _row_to_tiktok_account_public(row)


def update_tiktok_account_tokens(
    account_id: str,
    *,
    access_token: str,
    refresh_token: str,
    token_expires_at: str,
    refresh_expires_at: str,
    scopes: list[str] | None = None,
) -> None:
    ts = now_iso()
    with get_conn() as conn:
        if scopes is not None:
            conn.execute(
                """
                UPDATE tiktok_accounts
                SET access_token = ?, refresh_token = ?, token_expires_at = ?, refresh_expires_at = ?, scopes_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (access_token, refresh_token, token_expires_at, refresh_expires_at, json.dumps(scopes), ts, account_id),
            )
        else:
            conn.execute(
                """
                UPDATE tiktok_accounts
                SET access_token = ?, refresh_token = ?, token_expires_at = ?, refresh_expires_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (access_token, refresh_token, token_expires_at, refresh_expires_at, ts, account_id),
            )


def update_tiktok_account_creator_info(
    account_id: str,
    creator_info: dict[str, Any],
    *,
    display_name: str | None = None,
    username: str | None = None,
    avatar_url: str | None = None,
) -> TikTokAccountPublic | None:
    ts = now_iso()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM tiktok_accounts WHERE id = ?", (account_id,)).fetchone()
        if not row:
            return None
        conn.execute(
            """
            UPDATE tiktok_accounts
            SET creator_info_json = ?,
                display_name = ?,
                username = ?,
                avatar_url = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(creator_info, ensure_ascii=False),
                display_name if display_name is not None else row["display_name"],
                username if username is not None else row["username"],
                avatar_url if avatar_url is not None else row["avatar_url"],
                ts,
                account_id,
            ),
        )
        updated = conn.execute("SELECT * FROM tiktok_accounts WHERE id = ?", (account_id,)).fetchone()
        return _row_to_tiktok_account_public(updated) if updated else None


def delete_tiktok_account(account_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM tiktok_accounts WHERE id = ?", (account_id,))
        return cur.rowcount > 0


def _row_to_tiktok_post(row: sqlite3.Row) -> TikTokPostItem:
    return TikTokPostItem(
        id=row["id"],
        project_id=row["project_id"],
        clip_id=row["clip_id"],
        clip_title=row["clip_title"],
        account_id=row["account_id"],
        account_name=row["account_name"] or "",
        publish_mode=row["publish_mode"],
        caption=row["caption"] or "",
        privacy_level=row["privacy_level"],
        disable_comment=bool(row["disable_comment"]),
        disable_duet=bool(row["disable_duet"]),
        disable_stitch=bool(row["disable_stitch"]),
        quality=row["quality"] or "standard",
        encoder=row["encoder"] or "auto",
        status=row["status"],
        progress=float(row["progress"] or 0.0),
        status_message=row["status_message"] or "",
        scheduled_at=row["scheduled_at"],
        publish_id=row["publish_id"],
        video_path=row["video_path"],
        error=row["error"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def create_tiktok_post(post: TikTokPostItem) -> TikTokPostItem:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO tiktok_posts (
                id, project_id, clip_id, clip_title, account_id, account_name,
                publish_mode, caption, privacy_level, disable_comment, disable_duet, disable_stitch,
                quality, encoder, status, progress, status_message, scheduled_at,
                publish_id, video_path, error, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                post.id,
                post.project_id,
                post.clip_id,
                post.clip_title,
                post.account_id,
                post.account_name,
                post.publish_mode,
                post.caption,
                post.privacy_level,
                1 if post.disable_comment else 0,
                1 if post.disable_duet else 0,
                1 if post.disable_stitch else 0,
                post.quality,
                post.encoder,
                post.status,
                post.progress,
                post.status_message,
                post.scheduled_at,
                post.publish_id,
                post.video_path,
                post.error,
                post.created_at,
                post.updated_at,
            ),
        )
    return post


def list_tiktok_posts(limit: int = 100) -> list[TikTokPostItem]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM tiktok_posts ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [_row_to_tiktok_post(r) for r in rows]


def get_tiktok_post(post_id: str) -> TikTokPostItem | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM tiktok_posts WHERE id = ?", (post_id,)).fetchone()
        return _row_to_tiktok_post(row) if row else None


def update_tiktok_post(post_id: str, **fields: Any) -> TikTokPostItem | None:
    allowed = {
        "caption",
        "publish_mode",
        "privacy_level",
        "disable_comment",
        "disable_duet",
        "disable_stitch",
        "status",
        "progress",
        "status_message",
        "scheduled_at",
        "publish_id",
        "video_path",
        "error",
    }
    updates: list[str] = []
    params: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        if k in ("disable_comment", "disable_duet", "disable_stitch"):
            v = 1 if v else 0
        updates.append(f"{k} = ?")
        params.append(v)
    if not updates:
        return get_tiktok_post(post_id)
    updates.append("updated_at = ?")
    params.append(now_iso())
    params.append(post_id)
    with get_conn() as conn:
        conn.execute(f"UPDATE tiktok_posts SET {', '.join(updates)} WHERE id = ?", params)
        row = conn.execute("SELECT * FROM tiktok_posts WHERE id = ?", (post_id,)).fetchone()
        return _row_to_tiktok_post(row) if row else None


def delete_tiktok_post(post_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM tiktok_posts WHERE id = ?", (post_id,))
        return cur.rowcount > 0


def get_due_tiktok_posts(now_utc_iso: str) -> list[TikTokPostItem]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM tiktok_posts
            WHERE status = 'scheduled' AND (scheduled_at IS NULL OR scheduled_at <= ?)
            ORDER BY COALESCE(scheduled_at, created_at) ASC, created_at ASC
            """,
            (now_utc_iso,),
        ).fetchall()
        return [_row_to_tiktok_post(r) for r in rows]


def reset_stuck_tiktok_posts() -> None:
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE tiktok_posts
            SET status = 'failed',
                status_message = 'Прервано из-за перезапуска приложения',
                error = 'Процесс публикации был прерван при закрытии KADR. Нажмите «Повторить».',
                updated_at = ?
            WHERE status IN ('rendering', 'uploading', 'processing')
            """,
            (now_iso(),),
        )
