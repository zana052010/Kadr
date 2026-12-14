import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Check,
  Clock,
  Cpu,
  Film,
  FolderOpen,
  KeyRound,
  Link2,
  Loader2,
  MessageSquare,
  Radio,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AiSettingsPublic,
  AspectMode,
  ClipEngine,
  ClipProfile,
  ProjectSummary,
  TwitchImportMode,
  TwitchInspectResponse,
  TwitchWindowInput,
} from '../types/studio';
import { api } from '../lib/api';
import { formatDurationShort, formatTimecode } from '../lib/format';
import { detectTwitchUrl, formatHms, parseHms } from '../lib/twitch';
import { MonoSelect } from './MonoSelect';

interface ProjectsViewProps {
  projects: ProjectSummary[];
  aiSettings: AiSettingsPublic;
  busy: boolean;
  onOpenProject: (id: string) => void;
  onDeleteProject: (id: string) => void;
  onOpenAiSettings: () => void;
  onImportUrl: (payload: {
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
  }) => void;
  onImportLocalPath: (payload: {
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
  }) => void;
  onImportFileUpload: (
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
  ) => void;
}

const DURATION_PRESETS = [
  { id: 'short', label: '15–40с', min: 15, max: 40 },
  { id: 'medium', label: '25–55с', min: 25, max: 55 },
  { id: 'long', label: '45–90с', min: 45, max: 90 },
];

const ASPECT_OPTIONS = [
  { value: '9:16_crop', label: '9:16 Автотрекинг' },
  { value: '9:16_split', label: '9:16 Стрим (вебка + игра)' },
  { value: '9:16_blur', label: '9:16 Размытый фон' },
  { value: 'original', label: 'Исходный формат' },
  { value: '1:1_crop', label: '1:1 Квадрат' },
];

const PROFILE_OPTIONS = [
  { value: 'auto', label: 'Универсальный' },
  { value: 'podcast', label: 'Подкаст / Интервью' },
  { value: 'gameplay', label: 'Геймплей / Стрим' },
];

const LANGUAGE_OPTIONS = [
  { value: 'auto', label: 'Автоопределение' },
  { value: 'ru', label: 'Русский' },
  { value: 'en', label: 'English' },
  { value: 'uk', label: 'Українська' },
  { value: 'de', label: 'Deutsch' },
  { value: 'es', label: 'Español' },
];

const WHISPER_OPTIONS = [
  { value: 'tiny', label: 'tiny — максимально быстро' },
  { value: 'base', label: 'base — баланс (реком.)' },
  { value: 'small', label: 'small — выше точность' },
  { value: 'medium', label: 'medium — студийная' },
];

const CLIP_COUNT_OPTIONS = [1, 3, 5, 8, 10].map((n) => ({
  value: String(n),
  label: `${n} шт`,
}));

const DURATION_OPTIONS = DURATION_PRESETS.map((p) => ({
  value: p.id,
  label: p.label,
}));

const ProjectThumb: React.FC<{ project: ProjectSummary }> = ({ project }) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (!project.has_thumb || imgFailed) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-[#0A0A0A]">
        <Film className="w-7 h-7 text-[#2E2E2E]" strokeWidth={1.3} />
        <span className="font-mono text-[10px] text-[#4A4A4A] uppercase tracking-widest">
          {project.width}×{project.height}
        </span>
      </div>
    );
  }

  return (
    <img
      src={api.mediaProjectThumb(project.id)}
      alt=""
      onError={() => setImgFailed(true)}
      className="w-full h-full object-cover opacity-90 group-hover:opacity-100 group-hover:scale-[1.02] transition-all duration-300"
    />
  );
};

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  aiSettings,
  busy,
  onOpenProject,
  onDeleteProject,
  onOpenAiSettings,
  onImportUrl,
  onImportLocalPath,
  onImportFileUpload,
}) => {
  const [sourceTab, setSourceTab] = useState<'url' | 'file'>('url');
  const [url, setUrl] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [language, setLanguage] = useState('auto');
  const [whisperModel, setWhisperModel] = useState('base');
  const [aspectMode, setAspectMode] = useState<AspectMode>('9:16_crop');
  const [clipProfile, setClipProfile] = useState<ClipProfile>('auto');
  const [clipEngine, setClipEngine] = useState<ClipEngine>(aiSettings.has_api_key ? 'ai' : 'local');
  const [aiPrompt, setAiPrompt] = useState('');
  const [durPreset, setDurPreset] = useState('medium');
  const [clipCount, setClipCount] = useState(5);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Twitch VOD smart-import state
  const [twitchInfo, setTwitchInfo] = useState<TwitchInspectResponse | null>(null);
  const [twitchLoading, setTwitchLoading] = useState(false);
  const [twitchError, setTwitchError] = useState<string | null>(null);
  const [twitchMode, setTwitchMode] = useState<'chat_peaks' | 'range' | 'full'>('chat_peaks');
  const [selectedPeakIds, setSelectedPeakIds] = useState<string[]>([]);
  const [rangeStartStr, setRangeStartStr] = useState('00:00:00');
  const [rangeEndStr, setRangeEndStr] = useState('00:30:00');
  const [twitchPresetApplied, setTwitchPresetApplied] = useState(false);
  const lastTwitchPresetKeyRef = useRef<string | null>(null);
  const inspectReqSeqRef = useRef(0);

  const selectedDur = DURATION_PRESETS.find((d) => d.id === durPreset) || DURATION_PRESETS[1];
  const isLocalApi = /localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(aiSettings.base_url);
  const aiReady = aiSettings.has_api_key || isLocalApi;
  const detectedTwitch = useMemo(() => detectTwitchUrl(url), [url]);

  // Auto-apply Twitch stream preset (gameplay + 9:16_split) once per pasted Twitch link
  useEffect(() => {
    if (!detectedTwitch) {
      lastTwitchPresetKeyRef.current = null;
      setTwitchPresetApplied(false);
      return;
    }
    const key = `${detectedTwitch.kind}:${detectedTwitch.id}`;
    if (lastTwitchPresetKeyRef.current !== key) {
      lastTwitchPresetKeyRef.current = key;
      setClipProfile('gameplay');
      setAspectMode('9:16_split');
      setTwitchPresetApplied(true);
    }
  }, [detectedTwitch]);

  const runTwitchInspect = async (targetUrl: string) => {
    const seq = ++inspectReqSeqRef.current;
    setTwitchLoading(true);
    setTwitchError(null);
    try {
      const res = await api.inspectTwitch({
        url: targetUrl.trim(),
        clip_count: clipCount,
        max_clip_duration: selectedDur.max,
      });
      if (seq !== inspectReqSeqRef.current) return;
      setTwitchInfo(res);
      const nextMode = res.recommended_mode;
      setTwitchMode(nextMode);
      const defaultPickCount = Math.min(res.peaks.length, Math.max(clipCount, 3));
      setSelectedPeakIds(res.peaks.slice(0, defaultPickCount).map((p) => p.id));

      const hint = res.start_hint ?? 0;
      const rs = Math.max(0, Math.min(Math.max(0, res.duration - 60), hint));
      const re = Math.min(res.duration, rs + Math.min(1800, Math.max(300, res.duration - rs)));
      setRangeStartStr(formatHms(rs));
      setRangeEndStr(formatHms(re));
    } catch (err) {
      if (seq !== inspectReqSeqRef.current) return;
      setTwitchInfo(null);
      setTwitchError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === inspectReqSeqRef.current) {
        setTwitchLoading(false);
      }
    }
  };

  // Auto-inspect pasted Twitch VOD URL (debounced)
  useEffect(() => {
    if (!detectedTwitch || detectedTwitch.kind !== 'vod') {
      inspectReqSeqRef.current += 1;
      setTwitchInfo(null);
      setTwitchError(null);
      setTwitchLoading(false);
      return;
    }
    const vodUrl = url.trim();
    const timer = setTimeout(() => {
      runTwitchInspect(vodUrl);
    }, 450);
    return () => clearTimeout(timer);
  }, [detectedTwitch?.kind, detectedTwitch?.id]);

  const commonOpts = {
    title: customTitle.trim() || undefined,
    language,
    whisper_model: whisperModel,
    min_clip_duration: selectedDur.min,
    max_clip_duration: selectedDur.max,
    clip_count: clipCount,
    aspect_mode: aspectMode,
    clip_profile: clipProfile,
    clip_engine: clipEngine,
    ai_prompt: clipEngine === 'ai' && aiPrompt.trim() ? aiPrompt.trim() : undefined,
  };

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim() || busy) return;

    if (detectedTwitch?.kind === 'vod') {
      const payload: Parameters<typeof onImportUrl>[0] = {
        url: url.trim(),
        ...commonOpts,
        twitch_mode: twitchInfo ? twitchMode : 'auto',
      };
      if (twitchInfo && twitchMode === 'chat_peaks') {
        const picked = twitchInfo.peaks.filter((p) => selectedPeakIds.includes(p.id));
        if (picked.length > 0) {
          payload.selected_peaks = picked.map((p) => ({
            start: p.start,
            end: p.end,
            peak_time: p.peak_time,
            score: p.score,
            label: p.label,
          }));
        }
      } else if (twitchMode === 'range') {
        const rs = parseHms(rangeStartStr);
        const re = parseHms(rangeEndStr);
        if (rs !== null) payload.range_start = rs;
        if (re !== null) payload.range_end = re;
      }
      onImportUrl(payload);
      return;
    }

    onImportUrl({ url: url.trim(), ...commonOpts });
  };

  const selectedPeaksTotalSec = useMemo(() => {
    if (!twitchInfo) return 0;
    return twitchInfo.peaks
      .filter((p) => selectedPeakIds.includes(p.id))
      .reduce((acc, p) => acc + Math.max(0, p.end - p.start), 0);
  }, [twitchInfo, selectedPeakIds]);

  const parsedRangeStart = parseHms(rangeStartStr) ?? 0;
  const parsedRangeEnd = parseHms(rangeEndStr) ?? (twitchInfo ? Math.min(twitchInfo.duration, 1800) : 1800);
  const parsedRangeDur = Math.max(0, parsedRangeEnd - parsedRangeStart);

  const handlePickFile = async () => {
    if (busy) return;
    if (window.kadrDesktop?.pickVideoFile) {
      const picked = await window.kadrDesktop.pickVideoFile();
      if (picked) {
        onImportLocalPath({ file_path: picked, ...commonOpts });
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleFileSelected = (file: File | undefined | null) => {
    if (!file || busy) return;
    onImportFileUpload(file, commonOpts);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileSelected(file);
    }
  };

  return (
    <main className="flex-1 overflow-y-auto bg-[#080808]">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-9">
        {/* Hero / New Project Studio Card */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#969696] mb-1">
                Новый проект
              </p>
              <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-white">
                Автонарезка, субтитры и рекламные баннеры
              </h1>
            </div>

            <div className="inline-flex bg-[#111111] border border-[#262626] rounded-md p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setSourceTab('url')}
                className={`h-8 px-3.5 rounded-[4px] text-xs font-medium whitespace-nowrap flex items-center gap-1.5 transition-colors ${
                  sourceTab === 'url'
                    ? 'bg-white text-black'
                    : 'text-[#969696] hover:text-white'
                }`}
              >
                <Link2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                <span>По ссылке</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('file')}
                className={`h-8 px-3.5 rounded-[4px] text-xs font-medium whitespace-nowrap flex items-center gap-1.5 transition-colors ${
                  sourceTab === 'file'
                    ? 'bg-white text-black'
                    : 'text-[#969696] hover:text-white'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                <span>Локальный файл</span>
              </button>
            </div>
          </div>

          {/* Main Input Workbench */}
          <div className="rounded-lg border border-[#242424] bg-[#0E0E0E]">
            <div className="p-5">
              {sourceTab === 'url' ? (
                <form onSubmit={handleUrlSubmit} className="space-y-3">
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <div className="relative flex-1 min-w-0">
                      <Link2
                        className="w-4 h-4 text-[#737373] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        strokeWidth={1.5}
                      />
                      <input
                        type="url"
                        required
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder="Вставьте ссылку на YouTube, Twitch VOD (twitch.tv/videos/…) или клип…"
                        className="w-full h-10 pl-10 pr-28 rounded-md bg-[#141414] border border-[#2A2A2A] focus:border-white focus:outline-none text-sm text-white placeholder-[#686868] transition-colors"
                      />
                      {detectedTwitch && (
                        <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 px-2 py-0.5 rounded bg-white text-black font-mono text-[9px] font-bold uppercase tracking-wider flex items-center gap-1">
                          <Radio className="w-2.5 h-2.5" strokeWidth={2.2} />
                          {detectedTwitch.kind === 'vod' ? 'TWITCH VOD' : 'TWITCH CLIP'}
                        </span>
                      )}
                    </div>
                    <button
                      type="submit"
                      disabled={busy || !url.trim()}
                      className="h-10 sm:w-[216px] px-4 rounded-md bg-white hover:bg-[#E5E5E5] text-black font-semibold text-xs tracking-wide whitespace-nowrap flex items-center justify-center gap-2 transition-colors disabled:opacity-40 shrink-0"
                    >
                      <span>
                        {detectedTwitch?.kind === 'vod' && twitchInfo && twitchMode === 'chat_peaks'
                          ? `Нарезать пики (${selectedPeakIds.length || clipCount})`
                          : 'Загрузить и разобрать'}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5 shrink-0" strokeWidth={1.9} />
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2 flex-wrap text-[11px] text-[#8E8E8E]">
                      <span>
                        YouTube, Twitch VOD (умный поиск пиков чата) и др. до 1080p локально
                      </span>
                      {twitchPresetApplied && (
                        <span className="px-1.5 py-0.5 rounded border border-[#343434] bg-[#151515] font-mono text-[10px] text-[#D4D4D4]">
                          Авто-пресет: Геймплей · 9:16 Стрим
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={customTitle}
                      onChange={(e) => setCustomTitle(e.target.value)}
                      placeholder="Название проекта (опц.)"
                      className="h-8 sm:w-[216px] px-3 rounded-md bg-[#141414] border border-[#262626] focus:border-white focus:outline-none text-xs text-[#E5E5E5] placeholder-[#6E6E6E] shrink-0"
                    />
                  </div>

                  {/* Smart Twitch VOD Inspector Panel */}
                  {detectedTwitch?.kind === 'vod' && (
                    <div className="rounded-md border border-[#282828] bg-[#0A0A0A] overflow-hidden">
                      {twitchLoading && !twitchInfo ? (
                        <div className="px-4 py-4 flex items-center gap-2.5 text-xs text-[#A3A3A3]">
                          <Loader2 className="w-4 h-4 text-white animate-spin shrink-0" />
                          <span>
                            Анализ записи Twitch и сканирование пиков активности чата…
                          </span>
                        </div>
                      ) : twitchError ? (
                        <div className="px-4 py-3 flex items-center justify-between gap-3 text-xs text-[#D4D4D4]">
                          <span className="truncate">
                            Не удалось просканировать VOD заранее ({twitchError}) — можно всё равно нажать «Загрузить и разобрать».
                          </span>
                          <button
                            type="button"
                            onClick={() => runTwitchInspect(url)}
                            className="h-7 px-2.5 rounded border border-[#343434] hover:border-white text-[11px] text-white flex items-center gap-1 shrink-0"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Повторить</span>
                          </button>
                        </div>
                      ) : twitchInfo ? (
                        <div className="p-3.5 space-y-3">
                          {/* VOD Meta Header + Mode Switcher */}
                          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              {twitchInfo.thumbnail_url && (
                                <img
                                  src={twitchInfo.thumbnail_url}
                                  alt=""
                                  className="w-20 h-11 rounded object-cover border border-[#262626] shrink-0 bg-[#121212]"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-xs font-semibold text-white">
                                    {twitchInfo.channel_name}
                                  </span>
                                  {twitchInfo.game_name && (
                                    <span className="px-1.5 py-0.5 rounded bg-[#181818] border border-[#2A2A2A] font-mono text-[9px] text-[#B8B8B8]">
                                      {twitchInfo.game_name}
                                    </span>
                                  )}
                                  <span className="font-mono text-[10px] text-[#8A8A8A] tabular-nums">
                                    {formatHms(twitchInfo.duration)}
                                  </span>
                                  {twitchInfo.has_chat && (
                                    <span className="font-mono text-[10px] text-[#A3A3A3] flex items-center gap-1">
                                      <MessageSquare className="w-2.5 h-2.5" />
                                      {twitchInfo.peaks.length} пиков чата
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-[#A3A3A3] truncate mt-0.5" title={twitchInfo.title}>
                                  {twitchInfo.title}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <div className="inline-flex bg-[#131313] border border-[#262626] rounded p-0.5">
                                <button
                                  type="button"
                                  onClick={() => setTwitchMode('chat_peaks')}
                                  disabled={!twitchInfo.has_chat}
                                  className={`h-7 px-2.5 rounded-[3px] text-[11px] font-medium flex items-center gap-1 whitespace-nowrap transition-colors disabled:opacity-35 ${
                                    twitchMode === 'chat_peaks'
                                      ? 'bg-white text-black'
                                      : 'text-[#969696] hover:text-white'
                                  }`}
                                  title={
                                    twitchInfo.has_chat
                                      ? 'Скачать и нарезать только самые хайповые моменты по чату Twitch'
                                      : 'В этой записи нет сохранённого чата'
                                  }
                                >
                                  <Activity className="w-3 h-3" />
                                  <span>Пики чата</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setTwitchMode('range')}
                                  className={`h-7 px-2.5 rounded-[3px] text-[11px] font-medium whitespace-nowrap transition-colors ${
                                    twitchMode === 'range'
                                      ? 'bg-white text-black'
                                      : 'text-[#969696] hover:text-white'
                                  }`}
                                >
                                  Интервал
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setTwitchMode('full')}
                                  className={`h-7 px-2.5 rounded-[3px] text-[11px] font-medium whitespace-nowrap transition-colors ${
                                    twitchMode === 'full'
                                      ? 'bg-white text-black'
                                      : 'text-[#969696] hover:text-white'
                                  }`}
                                >
                                  Весь стрим
                                </button>
                              </div>

                              <button
                                type="button"
                                disabled={twitchLoading}
                                onClick={() => runTwitchInspect(url)}
                                className="w-7 h-7 rounded border border-[#262626] hover:border-white bg-[#131313] text-[#9A9A9A] hover:text-white flex items-center justify-center shrink-0"
                                title="Повторно просканировать чат"
                              >
                                <RefreshCw className={`w-3 h-3 ${twitchLoading ? 'animate-spin' : ''}`} />
                              </button>
                            </div>
                          </div>

                          {/* Interactive Monochrome Twitch Chat Hype Timeline */}
                          {twitchInfo.hype_curve.length > 0 && (
                            <div className="space-y-1">
                              <div className="flex items-center justify-between font-mono text-[9px] text-[#7A7A7A] uppercase tracking-wider">
                                <span>
                                  {twitchMode === 'range'
                                    ? 'График активности чата (клик — задать начало интервала)'
                                    : 'Активность чата Twitch по ходу стрима'}
                                </span>
                                <span className="tabular-nums">
                                  00:00 — {formatHms(twitchInfo.duration)}
                                </span>
                              </div>
                              <div
                                onClick={(e) => {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                                  const clickedSec = Math.round(ratio * twitchInfo.duration);
                                  if (twitchMode === 'range') {
                                    const dur = Math.max(120, Math.min(3600, parsedRangeDur || 1800));
                                    const rs = Math.max(0, Math.min(twitchInfo.duration - 60, clickedSec));
                                    const re = Math.min(twitchInfo.duration, rs + dur);
                                    setRangeStartStr(formatHms(rs));
                                    setRangeEndStr(formatHms(re));
                                  }
                                }}
                                className={`relative h-10 rounded border border-[#222222] bg-[#0F0F0F] px-1 pt-1.5 pb-1 flex items-end gap-[2px] overflow-hidden ${
                                  twitchMode === 'range' ? 'cursor-crosshair' : ''
                                }`}
                              >
                                {/* Range highlight overlay */}
                                {twitchMode === 'range' && twitchInfo.duration > 0 && (
                                  <div
                                    style={{
                                      left: `${(parsedRangeStart / twitchInfo.duration) * 100}%`,
                                      width: `${Math.max(1.5, (parsedRangeDur / twitchInfo.duration) * 100)}%`,
                                    }}
                                    className="pointer-events-none absolute inset-y-0 bg-white/15 border-x border-white/75"
                                  />
                                )}
                                {twitchInfo.hype_curve.map((v, i) => {
                                  const tAtBar = ((i + 0.5) / twitchInfo.hype_curve.length) * twitchInfo.duration;
                                  const inSelectedPeak =
                                    twitchMode === 'chat_peaks' &&
                                    twitchInfo.peaks.some(
                                      (p) =>
                                        selectedPeakIds.includes(p.id) &&
                                        tAtBar >= p.start - twitchInfo.duration * 0.008 &&
                                        tAtBar <= p.end + twitchInfo.duration * 0.008,
                                    );
                                  const hPct = Math.max(8, Math.round(v * 100));
                                  return (
                                    <div
                                      key={i}
                                      style={{ height: `${hPct}%` }}
                                      className={`flex-1 rounded-t-[1px] transition-colors ${
                                        inSelectedPeak
                                          ? 'bg-white'
                                          : v > 0.65
                                            ? 'bg-[#8F8F8F]'
                                            : 'bg-[#2C2C2C]'
                                      }`}
                                    />
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Mode Body: Smart Chat Peaks */}
                          {twitchMode === 'chat_peaks' && (
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-[#9A9A9A]">
                                  Выбрано пиков:{' '}
                                  <span className="font-mono text-white">
                                    {selectedPeakIds.length}/{twitchInfo.peaks.length}
                                  </span>
                                  {selectedPeaksTotalSec > 0 && (
                                    <span className="text-[#7A7A7A] ml-2 font-mono text-[10px]">
                                      · скачается ~{formatDurationShort(selectedPeaksTotalSec)} вместо{' '}
                                      {formatDurationShort(twitchInfo.duration)}
                                    </span>
                                  )}
                                </span>
                                {twitchInfo.peaks.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setSelectedPeakIds(
                                        selectedPeakIds.length === twitchInfo.peaks.length
                                          ? twitchInfo.peaks.slice(0, Math.min(clipCount, twitchInfo.peaks.length)).map((p) => p.id)
                                          : twitchInfo.peaks.map((p) => p.id),
                                      )
                                    }
                                    className="font-mono text-[10px] text-[#BDBDBD] hover:text-white"
                                  >
                                    {selectedPeakIds.length === twitchInfo.peaks.length
                                      ? `Топ-${Math.min(clipCount, twitchInfo.peaks.length)}`
                                      : 'Выбрать все'}
                                  </button>
                                )}
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-0.5">
                                {twitchInfo.peaks.map((pk) => {
                                  const active = selectedPeakIds.includes(pk.id);
                                  return (
                                    <button
                                      key={pk.id}
                                      type="button"
                                      onClick={() =>
                                        setSelectedPeakIds((prev) =>
                                          prev.includes(pk.id)
                                            ? prev.filter((id) => id !== pk.id)
                                            : [...prev, pk.id],
                                        )
                                      }
                                      className={`rounded border px-2.5 py-1.5 text-left flex items-start gap-2 transition-colors ${
                                        active
                                          ? 'border-white bg-[#161616]'
                                          : 'border-[#222222] bg-[#101010] hover:border-[#3E3E3E]'
                                      }`}
                                    >
                                      <span
                                        className={`mt-0.5 w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 ${
                                          active
                                            ? 'bg-white border-white text-black'
                                            : 'border-[#404040] bg-transparent'
                                        }`}
                                      >
                                        {active && <Check className="w-2.5 h-2.5" strokeWidth={3} />}
                                      </span>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center justify-between gap-1.5 font-mono text-[10px] tabular-nums">
                                          <span className="text-white font-semibold">
                                            {formatHms(pk.peak_time)}
                                          </span>
                                          <span className="text-[#8A8A8A]">
                                            {pk.msg_rate.toFixed(1)} сообщ/с · {pk.score}
                                          </span>
                                        </div>
                                        <p className="text-[10px] text-[#9A9A9A] truncate mt-0.5">
                                          {pk.sample_messages.length > 0
                                            ? pk.sample_messages.slice(0, 2).join(' · ')
                                            : pk.label}
                                        </p>
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Mode Body: Manual Time Range */}
                          {twitchMode === 'range' && (
                            <div className="flex flex-wrap items-end justify-between gap-3">
                              <div className="flex items-end gap-2">
                                <div className="space-y-1">
                                  <label className="text-[10px] font-mono text-[#8A8A8A] uppercase">От (ЧЧ:ММ:СС)</label>
                                  <input
                                    type="text"
                                    value={rangeStartStr}
                                    onChange={(e) => setRangeStartStr(e.target.value)}
                                    placeholder="00:00:00"
                                    className="w-28 h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums"
                                  />
                                </div>
                                <span className="h-8 flex items-center text-[#555555]">—</span>
                                <div className="space-y-1">
                                  <label className="text-[10px] font-mono text-[#8A8A8A] uppercase">До (ЧЧ:ММ:СС)</label>
                                  <input
                                    type="text"
                                    value={rangeEndStr}
                                    onChange={(e) => setRangeEndStr(e.target.value)}
                                    placeholder="00:30:00"
                                    className="w-28 h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums"
                                  />
                                </div>
                                <span className="h-8 flex items-center font-mono text-[11px] text-[#9A9A9A] tabular-nums pl-1">
                                  ({formatDurationShort(parsedRangeDur)})
                                </span>
                              </div>

                              <div className="flex items-center gap-1">
                                {[
                                  { label: '+15м', sec: 900 },
                                  { label: '+30м', sec: 1800 },
                                  { label: '+1ч', sec: 3600 },
                                ].map((preset) => (
                                  <button
                                    key={preset.label}
                                    type="button"
                                    onClick={() => {
                                      const rs = Math.max(0, parsedRangeStart);
                                      const re = Math.min(twitchInfo.duration, rs + preset.sec);
                                      setRangeEndStr(formatHms(re));
                                    }}
                                    className="h-7 px-2 rounded border border-[#2A2A2A] hover:border-white bg-[#141414] font-mono text-[10px] text-[#CCCCCC] hover:text-white"
                                  >
                                    {preset.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Mode Body: Full Stream */}
                          {twitchMode === 'full' && (
                            <div className="text-[11px] text-[#9A9A9A] flex items-center justify-between gap-2">
                              <span>
                                Будет загружена и полностью проанализирована вся запись ({formatDurationShort(twitchInfo.duration)}).
                                {twitchInfo.duration > 3600 &&
                                  ' Для стримов длиннее часа рекомендуем «Пики чата» или «Интервал».'}
                              </span>
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </form>
              ) : (
                <div className="space-y-3">
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={handleDrop}
                    onClick={handlePickFile}
                    className={`rounded-md border border-dashed transition-colors cursor-pointer px-6 py-8 flex flex-col items-center justify-center text-center ${
                      dragActive
                        ? 'border-white bg-[#171717]'
                        : 'border-[#303030] hover:border-[#555555] bg-[#111111]'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="video/*,.mp4,.mov,.mkv,.webm,.avi"
                      className="hidden"
                      onChange={(e) => {
                        handleFileSelected(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <div className="w-10 h-10 rounded-full border border-[#2E2E2E] bg-[#181818] flex items-center justify-center mb-3">
                      <Upload className="w-4 h-4 text-white" strokeWidth={1.5} />
                    </div>
                    <p className="text-sm font-medium text-white">
                      Перетащите видео сюда или нажмите для выбора файла
                    </p>
                    <p className="text-xs text-[#8A8A8A] mt-1">
                      MP4, MOV, MKV, WebM — обработка полностью локально на вашем компьютере
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Uniform 5-column parameter strip — pixel-aligned baselines */}
            <div className="border-t border-[#1E1E1E] bg-[#0B0B0B] px-5 py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5 items-end">
              <div className="space-y-1.5">
                <label className="h-4 flex items-center text-[10px] font-mono uppercase tracking-[0.12em] text-[#8E8E8E]">
                  Формат на выходе
                </label>
                <MonoSelect
                  value={aspectMode}
                  options={ASPECT_OPTIONS}
                  onChange={(v) => setAspectMode(v as AspectMode)}
                />
              </div>

              <div className="space-y-1.5">
                <label className="h-4 flex items-center text-[10px] font-mono uppercase tracking-[0.12em] text-[#8E8E8E]">
                  Тип видео (зрение)
                </label>
                <MonoSelect
                  value={clipProfile}
                  options={PROFILE_OPTIONS}
                  onChange={(v) => {
                    const prof = v as ClipProfile;
                    setClipProfile(prof);
                    if (prof === 'gameplay' && aspectMode === '9:16_crop') {
                      setAspectMode('9:16_split');
                    }
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="h-4 flex items-center text-[10px] font-mono uppercase tracking-[0.12em] text-[#8E8E8E]">
                  Язык субтитров
                </label>
                <MonoSelect value={language} options={LANGUAGE_OPTIONS} onChange={setLanguage} />
              </div>

              <div className="space-y-1.5">
                <label className="h-4 flex items-center text-[10px] font-mono uppercase tracking-[0.12em] text-[#8E8E8E]">
                  Модель Whisper
                </label>
                <MonoSelect
                  value={whisperModel}
                  options={WHISPER_OPTIONS}
                  onChange={setWhisperModel}
                />
              </div>

              <div className="space-y-1.5">
                <label className="h-4 flex items-center text-[10px] font-mono uppercase tracking-[0.12em] text-[#8E8E8E]">
                  Клипы · длина
                </label>
                <div className="grid grid-cols-[74px_1fr] gap-1.5">
                  <MonoSelect
                    value={String(clipCount)}
                    options={CLIP_COUNT_OPTIONS}
                    onChange={(v) => setClipCount(Number(v))}
                    title="Количество клипов"
                  />
                  <MonoSelect
                    value={durPreset}
                    options={DURATION_OPTIONS}
                    onChange={setDurPreset}
                    title="Длина клипов"
                  />
                </div>
              </div>
            </div>

            {/* Clipping Engine Strip: Local vs AI (API) */}
            <div className="border-t border-[#1C1C1C] bg-[#090909] rounded-b-lg px-5 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8E8E8E]">
                  Отбор моментов
                </span>
                <div className="inline-flex bg-[#121212] border border-[#262626] rounded-md p-0.5">
                  <button
                    type="button"
                    onClick={() => setClipEngine('local')}
                    className={`h-7 px-2.5 rounded-[4px] text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                      clipEngine === 'local'
                        ? 'bg-white text-black'
                        : 'text-[#969696] hover:text-white'
                    }`}
                  >
                    <Cpu className="w-3 h-3 shrink-0" strokeWidth={1.6} />
                    <span>Локально</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setClipEngine('ai')}
                    className={`h-7 px-2.5 rounded-[4px] text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                      clipEngine === 'ai'
                        ? 'bg-white text-black'
                        : 'text-[#969696] hover:text-white'
                    }`}
                  >
                    <Sparkles className="w-3 h-3 shrink-0" strokeWidth={1.7} />
                    <span>ИИ (API)</span>
                  </button>
                </div>

                {clipEngine === 'ai' && (
                  <button
                    type="button"
                    onClick={onOpenAiSettings}
                    className={`h-7 px-2.5 rounded border text-[11px] font-mono flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                      aiReady
                        ? 'border-[#2E2E2E] bg-[#131313] text-[#D4D4D4] hover:border-white hover:text-white'
                        : 'border-white/60 bg-[#181818] text-white hover:bg-[#222222]'
                    }`}
                  >
                    <KeyRound className="w-3 h-3 shrink-0" strokeWidth={1.6} />
                    <span>
                      {aiReady ? `${aiSettings.model}` : 'Добавить API-ключ →'}
                    </span>
                  </button>
                )}
              </div>

              {clipEngine === 'ai' ? (
                <input
                  type="text"
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Фокус для ИИ (опц., напр. «инсайты»)"
                  className="h-7 w-full sm:w-72 px-2.5 rounded bg-[#131313] border border-[#262626] focus:border-white focus:outline-none text-[11px] text-white placeholder-[#6A6A6A]"
                />
              ) : (
                <span className="text-[11px] text-[#737373]">
                  Быстрый локальный анализ звука, речи и экшена без расхода токенов
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Recent Projects Grid */}
        <section className="space-y-4">
          <div className="flex items-center justify-between border-b border-[#1E1E1E] pb-2.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#969696]">
                Проекты
              </span>
              <span className="font-mono text-[11px] text-[#666666] tabular-nums">
                {projects.length}
              </span>
            </div>
          </div>

          {projects.length === 0 ? (
            <div className="rounded-lg border border-[#1E1E1E] bg-[#0B0B0B] py-14 px-6 text-center">
              <Film className="w-7 h-7 text-[#404040] mx-auto mb-3" strokeWidth={1.3} />
              <p className="text-sm text-[#B5B5B5]">Проектов пока нет</p>
              <p className="text-xs text-[#737373] mt-1 max-w-md mx-auto">
                Вставьте ссылку на видео или откройте файл с диска — KADR автоматически распознает речь,
                нарежет динамичные фрагменты и подготовит их к добавлению рекламных баннеров.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {projects.map((p) => (
                <div
                  key={p.id}
                  onClick={() => onOpenProject(p.id)}
                  className="group rounded-lg border border-[#222222] hover:border-[#4A4A4A] bg-[#0E0E0E] hover:bg-[#131313] overflow-hidden cursor-pointer transition-colors flex flex-col"
                >
                  <div className="relative aspect-video bg-[#080808] overflow-hidden border-b border-[#1C1C1C]">
                    <ProjectThumb project={p} />
                    <div className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/85 border border-white/15 font-mono text-[10px] text-white tabular-nums">
                      {formatTimecode(p.duration)}
                    </div>
                    <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                      <span className="px-1.5 py-0.5 rounded bg-black/85 border border-white/15 font-mono text-[10px] text-[#E5E5E5] uppercase leading-none">
                        {p.language}
                      </span>
                      {p.has_facecam && (
                        <span className="px-1.5 py-0.5 rounded bg-white text-black font-mono text-[9px] font-semibold uppercase leading-none">
                          CAM
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-[13px] font-medium text-white line-clamp-2 leading-snug">
                        {p.title}
                      </h3>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteProject(p.id);
                        }}
                        className="p-1 rounded text-[#666666] hover:text-white hover:bg-[#242424] opacity-0 group-hover:opacity-100 transition-all shrink-0"
                        title="Удалить проект"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-[#8A8A8A] tabular-nums">
                      <span className="flex items-center gap-1">
                        <Scissors className="w-3 h-3" strokeWidth={1.5} />
                        {p.clip_count} клип.
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" strokeWidth={1.5} />
                        {formatDurationShort(p.duration)}
                      </span>
                      <span>
                        {p.width}×{p.height}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
};
