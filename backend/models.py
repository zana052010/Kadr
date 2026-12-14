from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


class WordToken(BaseModel):
    id: str
    text: str
    start: float
    end: float
    confidence: float = 1.0


class SubtitleStyle(BaseModel):
    enabled: bool = True
    font_family: str = "DejaVu Sans"
    font_size: int = 58
    words_per_line: int = 3
    text_color: str = "#A3A3A3"
    highlight_color: str = "#FFFFFF"
    outline_color: str = "#000000"
    outline_width: float = 4.5
    box_enabled: bool = False
    box_color: str = "#000000"
    box_opacity: float = 0.72
    uppercase: bool = False
    bold: bool = True
    x: float = 0.5
    y: float = 0.78
    max_width: float = 0.86


class BannerInterval(BaseModel):
    start: float
    end: float


class BannerConfig(BaseModel):
    enabled: bool = False
    banner_id: Optional[str] = None
    mode: Literal["auto", "manual"] = "auto"
    appearances: int = Field(default=3, ge=0, le=20)
    duration: float = Field(default=4.0, ge=0.5, le=60.0)
    pad_start: float = Field(default=2.0, ge=0.0, le=60.0)
    pad_end: float = Field(default=2.0, ge=0.0, le=60.0)
    manual_intervals: list[BannerInterval] = Field(default_factory=list)
    x: float = 0.5
    y: float = 0.16
    width: float = 0.62
    opacity: float = Field(default=1.0, ge=0.1, le=1.0)
    animation: Literal["none", "fade", "slide_top", "slide_bottom"] = "fade"
    fade_duration: float = Field(default=0.35, ge=0.05, le=2.0)
    chroma_enabled: bool = False
    chroma_color: str = "#00FF00"
    chroma_similarity: float = Field(default=0.24, ge=0.01, le=0.75)
    chroma_blend: float = Field(default=0.08, ge=0.0, le=0.50)
    chroma_despill: float = Field(default=0.65, ge=0.0, le=1.0)


class FacecamRect(BaseModel):
    x: float = Field(default=0.0, ge=0.0, le=0.95)
    y: float = Field(default=0.0, ge=0.0, le=0.95)
    w: float = Field(default=0.28, ge=0.08, le=1.0)
    h: float = Field(default=0.32, ge=0.08, le=1.0)


class CameraKeyframe(BaseModel):
    t: float
    x: float
    y: float = 0.45
    target: Literal["face", "motion", "center"] = "center"
    box: Optional[list[float]] = None


class ClipScores(BaseModel):
    total: int = 75
    audio: int = 75
    speech: int = 75
    vision: int = 75
    scenes: int = 75


AspectMode = Literal["original", "9:16_crop", "9:16_blur", "9:16_split", "1:1_crop"]
SplitGameMode = Literal["center", "fit"]
SplitCamMode = Literal["auto", "fit", "cover"]
ClipProfile = Literal["auto", "podcast", "gameplay"]
ClipEngine = Literal["local", "ai"]
TwitchImportMode = Literal["auto", "chat_peaks", "range", "full"]


class TwitchHypePeak(BaseModel):
    id: str
    peak_time: float
    start: float
    end: float
    score: int = 85
    msg_rate: float = 0.0
    label: str = ""
    sample_messages: list[str] = Field(default_factory=list)


class TwitchInspectRequest(BaseModel):
    url: str
    clip_count: int = 5
    max_clip_duration: float = 55.0


class TwitchInspectResponse(BaseModel):
    vod_id: str
    url: str
    title: str
    channel_name: str
    channel_login: str = ""
    game_name: str = ""
    duration: float
    view_count: int = 0
    created_at: str = ""
    thumbnail_url: str = ""
    start_hint: Optional[float] = None
    has_chat: bool = False
    total_sampled_messages: int = 0
    hype_curve: list[float] = Field(default_factory=list)
    peaks: list[TwitchHypePeak] = Field(default_factory=list)
    recommended_mode: Literal["chat_peaks", "range", "full"] = "chat_peaks"


class TwitchWindowInput(BaseModel):
    start: float
    end: float
    peak_time: Optional[float] = None
    score: int = 85
    label: str = ""


class AiSettings(BaseModel):
    provider_preset: str = "openrouter"
    base_url: str = "https://openrouter.ai/api/v1"
    api_key: str = ""
    model: str = "openrouter/free"
    temperature: float = Field(default=0.35, ge=0.0, le=1.2)


class AiSettingsPublic(BaseModel):
    provider_preset: str = "openrouter"
    base_url: str = "https://openrouter.ai/api/v1"
    model: str = "openrouter/free"
    temperature: float = 0.35
    has_api_key: bool = False
    api_key_masked: str = ""


class AiSettingsUpdate(BaseModel):
    provider_preset: str = "openrouter"
    base_url: str = "https://openrouter.ai/api/v1"
    api_key: Optional[str] = None
    clear_api_key: bool = False
    model: str = "openrouter/free"
    temperature: float = Field(default=0.35, ge=0.0, le=1.2)


class AiModelInfo(BaseModel):
    id: str
    name: str
    context_length: int = 0
    is_free: bool = False
    prompt_price_per_m: Optional[float] = None
    completion_price_per_m: Optional[float] = None
    created: int = 0


class AiModelsRequest(AiSettingsUpdate):
    force_refresh: bool = False


class Clip(BaseModel):
    id: str
    project_id: str
    title: str
    start: float
    end: float
    selected: bool = True
    scores: ClipScores = Field(default_factory=ClipScores)
    picked_by: Literal["local", "ai"] = "local"
    ai_reason: Optional[str] = None
    aspect_mode: AspectMode = "9:16_crop"
    crop_offset_x: float = 0.5
    smart_track: bool = True
    camera_track: list[CameraKeyframe] = Field(default_factory=list)
    facecam_rect: FacecamRect = Field(default_factory=FacecamRect)
    split_ratio: float = Field(default=0.36, ge=0.18, le=0.58)
    split_cam_mode: SplitCamMode = "auto"
    split_game_mode: SplitGameMode = "center"
    words: list[WordToken] = Field(default_factory=list)
    subtitle_style: SubtitleStyle = Field(default_factory=SubtitleStyle)
    banner: BannerConfig = Field(default_factory=BannerConfig)
    last_export_path: Optional[str] = None


class ProjectSummary(BaseModel):
    id: str
    title: str
    source_type: Literal["url", "file"]
    source_url: Optional[str] = None
    duration: float
    width: int
    height: int
    fps: float
    language: str
    whisper_model: str
    clip_count: int
    has_thumb: bool = False
    has_facecam: bool = False
    created_at: str
    updated_at: str


class ProjectDetail(BaseModel):
    id: str
    title: str
    source_type: Literal["url", "file"]
    source_url: Optional[str] = None
    duration: float
    width: int
    height: int
    fps: float
    language: str
    whisper_model: str
    waveform: list[float] = Field(default_factory=list)
    motion_curve: list[float] = Field(default_factory=list)
    detected_facecam: Optional[FacecamRect] = None
    transcript: list[WordToken] = Field(default_factory=list)
    clips: list[Clip] = Field(default_factory=list)
    has_thumb: bool = False
    created_at: str
    updated_at: str


class BannerAsset(BaseModel):
    id: str
    name: str
    filename: str
    media_type: Literal["image", "gif", "video"]
    width: int
    height: int
    duration: float = 0.0
    file_size: int = 0
    created_at: str


class SubtitlePreset(BaseModel):
    id: str
    name: str
    builtin: bool = False
    style: SubtitleStyle
    created_at: str


class JobState(BaseModel):
    id: str
    kind: Literal["import_url", "import_file", "reclip", "export", "vision"]
    status: Literal["queued", "running", "completed", "failed", "cancelled"]
    stage: str = ""
    progress: float = 0.0
    message: str = ""
    project_id: Optional[str] = None
    result: Optional[dict] = None
    error: Optional[str] = None
    created_at: str
    updated_at: str


# Request payloads
class ImportUrlRequest(BaseModel):
    url: str
    title: Optional[str] = None
    language: str = "auto"
    whisper_model: str = "base"
    min_clip_duration: float = 20.0
    max_clip_duration: float = 55.0
    clip_count: int = 5
    aspect_mode: AspectMode = "9:16_crop"
    clip_profile: ClipProfile = "auto"
    clip_engine: ClipEngine = "local"
    ai_prompt: Optional[str] = None
    twitch_mode: TwitchImportMode = "auto"
    range_start: Optional[float] = None
    range_end: Optional[float] = None
    selected_peaks: Optional[list[TwitchWindowInput]] = None


class ImportLocalPathRequest(BaseModel):
    file_path: str
    title: Optional[str] = None
    language: str = "auto"
    whisper_model: str = "base"
    min_clip_duration: float = 20.0
    max_clip_duration: float = 55.0
    clip_count: int = 5
    aspect_mode: AspectMode = "9:16_crop"
    clip_profile: ClipProfile = "auto"
    clip_engine: ClipEngine = "local"
    ai_prompt: Optional[str] = None


class ReclipRequest(BaseModel):
    min_clip_duration: float = 20.0
    max_clip_duration: float = 55.0
    clip_count: int = 5
    aspect_mode: AspectMode = "9:16_crop"
    clip_profile: ClipProfile = "auto"
    clip_engine: ClipEngine = "local"
    ai_prompt: Optional[str] = None


class CreateClipRequest(BaseModel):
    title: str = "Новый клип"
    start: float
    end: float
    aspect_mode: AspectMode = "9:16_crop"


class UpdateClipRequest(BaseModel):
    title: Optional[str] = None
    start: Optional[float] = None
    end: Optional[float] = None
    selected: Optional[bool] = None
    aspect_mode: Optional[AspectMode] = None
    crop_offset_x: Optional[float] = None
    smart_track: Optional[bool] = None
    camera_track: Optional[list[CameraKeyframe]] = None
    facecam_rect: Optional[FacecamRect] = None
    split_ratio: Optional[float] = None
    split_cam_mode: Optional[SplitCamMode] = None
    split_game_mode: Optional[SplitGameMode] = None
    words: Optional[list[WordToken]] = None
    subtitle_style: Optional[SubtitleStyle] = None
    banner: Optional[BannerConfig] = None
    resync_words: bool = False


class ApplyFacecamAllRequest(BaseModel):
    facecam_rect: FacecamRect
    split_ratio: float = Field(default=0.36, ge=0.18, le=0.58)
    split_cam_mode: SplitCamMode = "auto"
    split_game_mode: SplitGameMode = "center"


class CreatePresetRequest(BaseModel):
    name: str
    style: SubtitleStyle


class ExportRequest(BaseModel):
    clip_ids: list[str]
    output_dir: Optional[str] = None
    quality: Literal["high", "standard", "compact"] = "standard"
    encoder: Literal["auto", "nvenc", "cpu"] = "auto"


# ----------------- TikTok Auto-Publishing -----------------
TikTokPublishMode = Literal["inbox", "direct"]
TikTokPrivacyLevel = Literal[
    "PUBLIC_TO_EVERYONE",
    "MUTUAL_FOLLOW_FRIENDS",
    "FOLLOWER_OF_CREATOR",
    "SELF_ONLY",
]
TikTokPostStatus = Literal[
    "scheduled",
    "rendering",
    "uploading",
    "processing",
    "published",
    "inbox",
    "failed",
    "cancelled",
]


class TikTokAppSettings(BaseModel):
    client_key: str = ""
    client_secret: str = ""
    redirect_uri: str = "http://127.0.0.1:3455/callback"
    pkce_encoding: Literal["hex", "base64url"] = "hex"
    default_publish_mode: TikTokPublishMode = "inbox"
    default_privacy_level: TikTokPrivacyLevel = "SELF_ONLY"
    default_disable_comment: bool = False
    default_disable_duet: bool = False
    default_disable_stitch: bool = False
    default_hashtags: str = "#shorts #fyp #рекомендации"
    scheduler_enabled: bool = True
    schedule_interval_hours: float = Field(default=3.0, ge=0.1, le=168.0)


class TikTokAppSettingsPublic(BaseModel):
    client_key: str = ""
    has_client_secret: bool = False
    client_secret_masked: str = ""
    redirect_uri: str = "http://127.0.0.1:3455/callback"
    pkce_encoding: Literal["hex", "base64url"] = "hex"
    default_publish_mode: TikTokPublishMode = "inbox"
    default_privacy_level: TikTokPrivacyLevel = "SELF_ONLY"
    default_disable_comment: bool = False
    default_disable_duet: bool = False
    default_disable_stitch: bool = False
    default_hashtags: str = "#shorts #fyp #рекомендации"
    scheduler_enabled: bool = True
    schedule_interval_hours: float = 3.0


class TikTokAppSettingsUpdate(BaseModel):
    client_key: str = ""
    client_secret: Optional[str] = None
    clear_client_secret: bool = False
    redirect_uri: str = "http://127.0.0.1:3455/callback"
    pkce_encoding: Literal["hex", "base64url"] = "hex"
    default_publish_mode: TikTokPublishMode = "inbox"
    default_privacy_level: TikTokPrivacyLevel = "SELF_ONLY"
    default_disable_comment: bool = False
    default_disable_duet: bool = False
    default_disable_stitch: bool = False
    default_hashtags: str = "#shorts #fyp #рекомендации"
    scheduler_enabled: bool = True
    schedule_interval_hours: float = Field(default=3.0, ge=0.1, le=168.0)


class TikTokAccountPublic(BaseModel):
    id: str
    open_id: str
    display_name: str
    username: str = ""
    avatar_url: str = ""
    scopes: list[str] = Field(default_factory=list)
    privacy_level_options: list[str] = Field(default_factory=list)
    max_video_post_duration_sec: int = 600
    comment_disabled: bool = False
    duet_disabled: bool = False
    stitch_disabled: bool = False
    token_expires_at: str = ""
    created_at: str
    updated_at: str


class TikTokPostItem(BaseModel):
    id: str
    project_id: str
    clip_id: str
    clip_title: str
    account_id: str
    account_name: str = ""
    publish_mode: TikTokPublishMode = "inbox"
    caption: str = ""
    privacy_level: TikTokPrivacyLevel = "SELF_ONLY"
    disable_comment: bool = False
    disable_duet: bool = False
    disable_stitch: bool = False
    quality: Literal["high", "standard", "compact"] = "standard"
    encoder: Literal["auto", "nvenc", "cpu"] = "auto"
    status: TikTokPostStatus = "scheduled"
    progress: float = 0.0
    status_message: str = ""
    scheduled_at: Optional[str] = None
    publish_id: Optional[str] = None
    video_path: Optional[str] = None
    error: Optional[str] = None
    created_at: str
    updated_at: str


class TikTokOAuthExchangeRequest(BaseModel):
    code: str
    state: Optional[str] = None


class TikTokGenerateCaptionRequest(BaseModel):
    project_id: str
    clip_id: str
    custom_prompt: Optional[str] = None


class TikTokEnqueueRequest(BaseModel):
    project_id: str
    clip_ids: list[str]
    account_id: str
    publish_mode: TikTokPublishMode = "inbox"
    privacy_level: TikTokPrivacyLevel = "SELF_ONLY"
    disable_comment: bool = False
    disable_duet: bool = False
    disable_stitch: bool = False
    captions: dict[str, str] = Field(default_factory=dict)
    auto_generate_captions: bool = False
    schedule_mode: Literal["now", "schedule"] = "now"
    start_at: Optional[str] = None
    interval_hours: float = Field(default=3.0, ge=0.05, le=168.0)
    quality: Literal["high", "standard", "compact"] = "standard"
    encoder: Literal["auto", "nvenc", "cpu"] = "auto"
