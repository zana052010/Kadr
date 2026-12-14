import {
  AiModelsResponse,
  AiSettingsPublic,
  AspectMode,
  BannerAsset,
  BannerConfig,
  CameraKeyframe,
  Clip,
  ClipEngine,
  ClipProfile,
  EngineCapabilities,
  FacecamRect,
  JobState,
  ProjectDetail,
  ProjectSummary,
  SplitCamMode,
  SplitGameMode,
  SubtitlePreset,
  SubtitleStyle,
  TikTokAccountPublic,
  TikTokPostItem,
  TikTokPrivacyLevel,
  TikTokPublishMode,
  TikTokSettingsPublic,
  TwitchImportMode,
  TwitchInspectResponse,
  TwitchWindowInput,
  WordToken,
} from '../types/studio';

let _baseUrl = 'http://127.0.0.1:8765';

export async function initApiBase(): Promise<string> {
  if (window.kadrDesktop?.getBackendUrl) {
    try {
      _baseUrl = await window.kadrDesktop.getBackendUrl();
    } catch {
      _baseUrl = 'http://127.0.0.1:8765';
    }
  }
  return _baseUrl;
}

export function getApiBase(): string {
  return _baseUrl;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${_baseUrl}${path}`, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      msg = data.detail || data.message || msg;
    } catch {
      msg = (await res.text()) || msg;
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  mediaProjectVideo: (projectId: string) => `${_baseUrl}/api/media/projects/${projectId}/video`,
  mediaProjectThumb: (projectId: string) => `${_baseUrl}/api/media/projects/${projectId}/thumb`,
  mediaBanner: (bannerId: string) => `${_baseUrl}/api/media/banners/${bannerId}`,

  capabilities: () => req<EngineCapabilities>('/api/capabilities'),
  getAiSettings: () => req<AiSettingsPublic>('/api/settings/ai'),
  saveAiSettings: (payload: {
    provider_preset: string;
    base_url: string;
    api_key?: string;
    clear_api_key?: boolean;
    model: string;
    temperature: number;
  }) =>
    req<AiSettingsPublic>('/api/settings/ai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  testAiSettings: (payload?: {
    provider_preset: string;
    base_url: string;
    api_key?: string;
    clear_api_key?: boolean;
    model: string;
    temperature: number;
  }) =>
    req<{ ok: boolean; latency_ms?: number; model?: string; reply?: string; error?: string }>(
      '/api/settings/ai/test',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload ? JSON.stringify(payload) : undefined,
      },
    ),

  fetchAiModels: (payload?: {
    provider_preset: string;
    base_url: string;
    api_key?: string;
    clear_api_key?: boolean;
    model: string;
    temperature: number;
    force_refresh?: boolean;
  }) =>
    req<AiModelsResponse>('/api/settings/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    }),

  projects: () => req<ProjectSummary[]>('/api/projects'),
  project: (id: string) => req<ProjectDetail>(`/api/projects/${id}`),
  deleteProject: (id: string) => req<{ deleted: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),

  inspectTwitch: (payload: { url: string; clip_count?: number; max_clip_duration?: number }) =>
    req<TwitchInspectResponse>('/api/twitch/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  importUrl: (payload: {
    url: string;
    title?: string;
    language: string;
    whisper_model: string;
    min_clip_duration: number;
    max_clip_duration: number;
    clip_count: number;
    aspect_mode: AspectMode;
    clip_profile?: ClipProfile;
    clip_engine?: ClipEngine;
    ai_prompt?: string;
    twitch_mode?: TwitchImportMode;
    range_start?: number;
    range_end?: number;
    selected_peaks?: TwitchWindowInput[];
  }) =>
    req<JobState>('/api/projects/from-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  importLocalPath: (payload: {
    file_path: string;
    title?: string;
    language: string;
    whisper_model: string;
    min_clip_duration: number;
    max_clip_duration: number;
    clip_count: number;
    aspect_mode: AspectMode;
    clip_profile?: ClipProfile;
    clip_engine?: ClipEngine;
    ai_prompt?: string;
  }) =>
    req<JobState>('/api/projects/from-local-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  importUpload: (
    file: File,
    opts: {
      title?: string;
      language: string;
      whisper_model: string;
      min_clip_duration: number;
      max_clip_duration: number;
      clip_count: number;
      aspect_mode: AspectMode;
      clip_profile?: ClipProfile;
      clip_engine?: ClipEngine;
      ai_prompt?: string;
    },
  ) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('title', opts.title || '');
    fd.append('language', opts.language);
    fd.append('whisper_model', opts.whisper_model);
    fd.append('min_clip_duration', String(opts.min_clip_duration));
    fd.append('max_clip_duration', String(opts.max_clip_duration));
    fd.append('clip_count', String(opts.clip_count));
    fd.append('aspect_mode', opts.aspect_mode);
    fd.append('clip_profile', opts.clip_profile || 'auto');
    fd.append('clip_engine', opts.clip_engine || 'local');
    fd.append('ai_prompt', opts.ai_prompt || '');
    return req<JobState>('/api/projects/from-upload', { method: 'POST', body: fd });
  },

  reclip: (
    projectId: string,
    payload: {
      min_clip_duration: number;
      max_clip_duration: number;
      clip_count: number;
      aspect_mode: AspectMode;
      clip_profile?: ClipProfile;
      clip_engine?: ClipEngine;
      ai_prompt?: string;
    },
  ) =>
    req<JobState>(`/api/projects/${projectId}/reclip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  analyzeVision: (projectId: string) =>
    req<JobState>(`/api/projects/${projectId}/analyze-vision`, { method: 'POST' }),

  createClip: (projectId: string, payload: { title: string; start: number; end: number; aspect_mode: AspectMode }) =>
    req<Clip>(`/api/projects/${projectId}/clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updateClip: (
    projectId: string,
    clipId: string,
    payload: Partial<{
      title: string;
      start: number;
      end: number;
      selected: boolean;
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
      resync_words: boolean;
    }>,
  ) =>
    req<Clip>(`/api/projects/${projectId}/clips/${clipId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteClip: (projectId: string, clipId: string) =>
    req<{ deleted: boolean }>(`/api/projects/${projectId}/clips/${clipId}`, { method: 'DELETE' }),

  applyBannerAll: (projectId: string, banner: BannerConfig) =>
    req<{ updated: number }>(`/api/projects/${projectId}/apply-banner-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(banner),
    }),

  applySubtitlesAll: (projectId: string, style: SubtitleStyle) =>
    req<{ updated: number }>(`/api/projects/${projectId}/apply-subtitles-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(style),
    }),

  applyFacecamAll: (
    projectId: string,
    payload: {
      facecam_rect: FacecamRect;
      split_ratio: number;
      split_cam_mode: SplitCamMode;
      split_game_mode: SplitGameMode;
    },
  ) =>
    req<{ updated: number }>(`/api/projects/${projectId}/apply-facecam-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  exportClips: (
    projectId: string,
    payload: { clip_ids: string[]; output_dir?: string; quality: 'high' | 'standard' | 'compact'; encoder: 'auto' | 'nvenc' | 'cpu' },
  ) =>
    req<JobState>(`/api/projects/${projectId}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  banners: () => req<BannerAsset[]>('/api/banners'),
  uploadBanner: (file: File, name?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (name) fd.append('name', name);
    return req<BannerAsset>('/api/banners', { method: 'POST', body: fd });
  },
  deleteBanner: (id: string) => req<{ deleted: boolean }>(`/api/banners/${id}`, { method: 'DELETE' }),

  presets: () => req<SubtitlePreset[]>('/api/presets'),
  createPreset: (name: string, style: SubtitleStyle) =>
    req<SubtitlePreset>('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, style }),
    }),
  deletePreset: (id: string) => req<{ deleted: boolean }>(`/api/presets/${id}`, { method: 'DELETE' }),

  job: (id: string) => req<JobState>(`/api/jobs/${id}`),
  cancelJob: (id: string) => req<JobState>(`/api/jobs/${id}/cancel`, { method: 'POST' }),

  // TikTok Auto-Publishing & Queue
  getTikTokSettings: () => req<TikTokSettingsPublic>('/api/tiktok/settings'),
  saveTikTokSettings: (payload: {
    client_key: string;
    client_secret?: string;
    clear_client_secret?: boolean;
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
  }) =>
    req<TikTokSettingsPublic>('/api/tiktok/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  startTikTokOAuth: () =>
    req<{ auth_url: string; state: string; redirect_uri: string; warning?: string | null }>(
      '/api/tiktok/oauth/start',
      { method: 'POST' },
    ),
  getTikTokOAuthStatus: (state: string) =>
    req<{ status: 'pending' | 'completed' | 'failed' | 'unknown'; error: string | null; account: TikTokAccountPublic | null }>(
      `/api/tiktok/oauth/status/${encodeURIComponent(state)}`,
    ),
  exchangeTikTokOAuthCode: (code: string, state?: string) =>
    req<TikTokAccountPublic>('/api/tiktok/oauth/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, state }),
    }),

  listTikTokAccounts: () => req<TikTokAccountPublic[]>('/api/tiktok/accounts'),
  refreshTikTokAccount: (id: string) =>
    req<TikTokAccountPublic>(`/api/tiktok/accounts/${id}/refresh`, { method: 'POST' }),
  deleteTikTokAccount: (id: string) =>
    req<{ deleted: boolean; id: string }>(`/api/tiktok/accounts/${id}`, { method: 'DELETE' }),

  generateTikTokCaption: (payload: { project_id: string; clip_id: string; custom_prompt?: string }) =>
    req<{ caption: string; source: 'ai' | 'fallback'; model?: string; note?: string }>(
      '/api/tiktok/generate-caption',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),

  listTikTokPosts: () => req<TikTokPostItem[]>('/api/tiktok/posts'),
  enqueueTikTokPosts: (payload: {
    project_id: string;
    clip_ids: string[];
    account_id: string;
    publish_mode: TikTokPublishMode;
    privacy_level: TikTokPrivacyLevel;
    disable_comment: boolean;
    disable_duet: boolean;
    disable_stitch: boolean;
    captions: Record<string, string>;
    auto_generate_captions: boolean;
    schedule_mode: 'now' | 'schedule';
    start_at?: string;
    interval_hours: number;
    quality: 'high' | 'standard' | 'compact';
    encoder: 'auto' | 'nvenc' | 'cpu';
  }) =>
    req<TikTokPostItem[]>('/api/tiktok/posts/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  publishTikTokPostNow: (id: string) =>
    req<TikTokPostItem>(`/api/tiktok/posts/${id}/publish-now`, { method: 'POST' }),
  cancelTikTokPost: (id: string) =>
    req<TikTokPostItem>(`/api/tiktok/posts/${id}/cancel`, { method: 'POST' }),
  deleteTikTokPost: (id: string) =>
    req<{ deleted: boolean; id: string }>(`/api/tiktok/posts/${id}`, { method: 'DELETE' }),
};

export function connectJobsSocket(onJob: (job: JobState) => void): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closed) return;
    const wsUrl = _baseUrl.replace(/^http/, 'ws') + '/ws/jobs';
    ws = new WebSocket(wsUrl);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'job_update' && msg.job) {
          onJob(msg.job as JobState);
        } else if (msg.type === 'jobs_snapshot' && Array.isArray(msg.jobs)) {
          for (const j of msg.jobs as JobState[]) {
            if (j.status === 'running' || j.status === 'queued') {
              onJob(j);
            }
          }
        }
      } catch {
        // ignore malformed packets
      }
    };
    ws.onclose = () => {
      if (!closed) {
        timer = setTimeout(connect, 1800);
      }
    };
    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();
  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    ws?.close();
  };
}
