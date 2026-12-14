export type AspectMode = 'original' | '9:16_crop' | '9:16_blur' | '9:16_split' | '1:1_crop';
export type SplitGameMode = 'center' | 'fit';
export type SplitCamMode = 'auto' | 'fit' | 'cover';
export type ClipProfile = 'auto' | 'podcast' | 'gameplay';
export type ClipEngine = 'local' | 'ai';
export type TwitchImportMode = 'auto' | 'chat_peaks' | 'range' | 'full';
export type BannerAnimation = 'none' | 'fade' | 'slide_top' | 'slide_bottom';
export type BannerMediaType = 'image' | 'gif' | 'video';

export interface TwitchHypePeak {
  id: string;
  peak_time: number;
  start: number;
  end: number;
  score: number;
  msg_rate: number;
  label: string;
  sample_messages: string[];
}

export interface TwitchInspectResponse {
  vod_id: string;
  url: string;
  title: string;
  channel_name: string;
  channel_login: string;
  game_name: string;
  duration: number;
  view_count: number;
  created_at: string;
  thumbnail_url: string;
  start_hint: number | null;
  has_chat: boolean;
  total_sampled_messages: number;
  hype_curve: number[];
  peaks: TwitchHypePeak[];
  recommended_mode: 'chat_peaks' | 'range' | 'full';
}

export interface TwitchWindowInput {
  start: number;
  end: number;
  peak_time?: number;
  score?: number;
  label?: string;
}

export interface AiSettingsPublic {
  provider_preset: string;
  base_url: string;
  model: string;
  temperature: number;
  has_api_key: boolean;
  api_key_masked: string;
}

export interface AiModelInfo {
  id: string;
  name: string;
  context_length: number;
  is_free: boolean;
  prompt_price_per_m: number | null;
  completion_price_per_m: number | null;
  created: number;
}

export interface AiModelsResponse {
  ok: boolean;
  source: 'live' | 'curated';
  count: number;
  note?: string;
  error?: string;
  models: AiModelInfo[];
}

export interface WordToken {
  id: string;
  text: string;
  start: number;
  end: number;
  confidence: number;
}

export interface SubtitleStyle {
  enabled: boolean;
  font_family: string;
  font_size: number;
  words_per_line: number;
  text_color: string;
  highlight_color: string;
  outline_color: string;
  outline_width: number;
  box_enabled: boolean;
  box_color: string;
  box_opacity: number;
  uppercase: boolean;
  bold: boolean;
  x: number;
  y: number;
  max_width: number;
}

export interface BannerInterval {
  start: number;
  end: number;
}

export interface BannerConfig {
  enabled: boolean;
  banner_id: string | null;
  mode: 'auto' | 'manual';
  appearances: number;
  duration: number;
  pad_start: number;
  pad_end: number;
  manual_intervals: BannerInterval[];
  x: number;
  y: number;
  width: number;
  opacity: number;
  animation: BannerAnimation;
  fade_duration: number;
  chroma_enabled: boolean;
  chroma_color: string;
  chroma_similarity: number;
  chroma_blend: number;
  chroma_despill: number;
}

export interface FacecamRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CameraKeyframe {
  t: number;
  x: number;
  y: number;
  target: 'face' | 'motion' | 'center';
  box: number[] | null;
}

export interface ClipScores {
  total: number;
  audio: number;
  speech: number;
  vision: number;
  scenes: number;
}

export interface Clip {
  id: string;
  project_id: string;
  title: string;
  start: number;
  end: number;
  selected: boolean;
  scores: ClipScores;
  picked_by: 'local' | 'ai';
  ai_reason: string | null;
  aspect_mode: AspectMode;
  crop_offset_x: number;
  smart_track: boolean;
  camera_track: CameraKeyframe[];
  facecam_rect: FacecamRect;
  split_ratio: number;
  split_cam_mode: SplitCamMode;
  split_game_mode: SplitGameMode;
  words: WordToken[];
  subtitle_style: SubtitleStyle;
  banner: BannerConfig;
  last_export_path: string | null;
}

export interface ProjectSummary {
  id: string;
  title: string;
  source_type: 'url' | 'file';
  source_url: string | null;
  duration: number;
  width: number;
  height: number;
  fps: number;
  language: string;
  whisper_model: string;
  clip_count: number;
  has_thumb: boolean;
  has_facecam: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProjectDetail {
  id: string;
  title: string;
  source_type: 'url' | 'file';
  source_url: string | null;
  duration: number;
  width: number;
  height: number;
  fps: number;
  language: string;
  whisper_model: string;
  waveform: number[];
  motion_curve: number[];
  detected_facecam: FacecamRect | null;
  transcript: WordToken[];
  clips: Clip[];
  has_thumb: boolean;
  created_at: string;
  updated_at: string;
}

export interface BannerAsset {
  id: string;
  name: string;
  filename: string;
  media_type: BannerMediaType;
  width: number;
  height: number;
  duration: number;
  file_size: number;
  created_at: string;
}

export interface SubtitlePreset {
  id: string;
  name: string;
  builtin: boolean;
  style: SubtitleStyle;
  created_at: string;
}

export interface ExportOutputItem {
  clip_id: string;
  title: string;
  path: string;
  filename: string;
  size: number;
}

export interface JobState {
  id: string;
  kind: 'import_url' | 'import_file' | 'reclip' | 'export' | 'vision';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  stage: string;
  progress: number;
  message: string;
  project_id: string | null;
  result: {
    project_id?: string;
    clip_count?: number;
    outputs?: ExportOutputItem[];
    output_dir?: string;
  } | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface EngineCapabilities {
  platform: string;
  ffmpeg: boolean;
  ffprobe: boolean;
  nvenc: boolean;
  yt_dlp: boolean;
  whisper: boolean;
  whisper_device: string;
  whisper_compute: string;
  default_export_dir: string;
  fonts: string[];
}

export type TikTokPublishMode = 'inbox' | 'direct';
export type TikTokPrivacyLevel =
  | 'PUBLIC_TO_EVERYONE'
  | 'MUTUAL_FOLLOW_FRIENDS'
  | 'FOLLOWER_OF_CREATOR'
  | 'SELF_ONLY';
export type TikTokPostStatus =
  | 'scheduled'
  | 'rendering'
  | 'uploading'
  | 'processing'
  | 'published'
  | 'inbox'
  | 'failed'
  | 'cancelled';

export interface TikTokSettingsPublic {
  client_key: string;
  has_client_secret: boolean;
  client_secret_masked: string;
  redirect_uri: string;
  pkce_encoding: 'hex' | 'base64url';
  default_publish_mode: TikTokPublishMode;
  default_privacy_level: TikTokPrivacyLevel;
  default_disable_comment: boolean;
  default_disable_duet: boolean;
  default_disable_stitch: boolean;
  default_hashtags: string;
  scheduler_enabled: boolean;
  schedule_interval_hours: number;
}

export interface TikTokAccountPublic {
  id: string;
  open_id: string;
  display_name: string;
  username: string;
  avatar_url: string;
  scopes: string[];
  privacy_level_options: string[];
  max_video_post_duration_sec: number;
  comment_disabled: boolean;
  duet_disabled: boolean;
  stitch_disabled: boolean;
  token_expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface TikTokPostItem {
  id: string;
  project_id: string;
  clip_id: string;
  clip_title: string;
  account_id: string;
  account_name: string;
  publish_mode: TikTokPublishMode;
  caption: string;
  privacy_level: TikTokPrivacyLevel;
  disable_comment: boolean;
  disable_duet: boolean;
  disable_stitch: boolean;
  quality: 'high' | 'standard' | 'compact';
  encoder: 'auto' | 'nvenc' | 'cpu';
  status: TikTokPostStatus;
  progress: number;
  status_message: string;
  scheduled_at: string | null;
  publish_id: string | null;
  video_path: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

declare global {
  interface Window {
    kadrDesktop?: {
      isElectron: boolean;
      platform: string;
      getBackendUrl: () => Promise<string>;
      pickVideoFile: () => Promise<string | null>;
      pickDirectory: (defaultPath?: string) => Promise<string | null>;
      showInFolder: (targetPath: string) => Promise<boolean>;
      openExternal: (url: string) => Promise<boolean>;
    };
  }
}
