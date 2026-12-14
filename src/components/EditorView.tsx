import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Cpu, Image as ImageIcon, KeyRound, SlidersHorizontal, Sparkles, Type, X } from 'lucide-react';
import {
  AiSettingsPublic,
  AspectMode,
  BannerAsset,
  BannerConfig,
  Clip,
  ClipEngine,
  ClipProfile,
  EngineCapabilities,
  FacecamRect,
  ProjectDetail,
  SplitCamMode,
  SplitGameMode,
  SubtitlePreset,
  SubtitleStyle,
  WordToken,
} from '../types/studio';
import { MonoSelect } from './MonoSelect';
import { ClipsRail } from './ClipsRail';
import { VideoStage } from './VideoStage';
import { TimelineBar } from './TimelineBar';
import { BannerInspector } from './BannerInspector';
import { SubtitleInspector } from './SubtitleInspector';
import { ExportInspector } from './ExportInspector';

interface EditorViewProps {
  project: ProjectDetail;
  activeClip: Clip | null;
  banners: BannerAsset[];
  presets: SubtitlePreset[];
  capabilities: EngineCapabilities | null;
  aiSettings: AiSettingsPublic;
  exportDir: string;
  quality: 'high' | 'standard' | 'compact';
  encoder: 'auto' | 'nvenc' | 'cpu';
  busy: boolean;
  showReclipModal: boolean;
  onCloseReclipModal: () => void;
  onOpenAiSettings: () => void;
  onRunReclip: (opts: {
    min_clip_duration: number;
    max_clip_duration: number;
    clip_count: number;
    aspect_mode: AspectMode;
    clip_profile: ClipProfile;
    clip_engine: ClipEngine;
    ai_prompt?: string;
  }) => void;
  onAnalyzeVision: () => void;
  onSelectClip: (clipId: string) => void;
  onAddClip: (start: number, end: number) => void;
  onDeleteClip: (clipId: string) => void;
  onPatchClip: (clipId: string, patch: Partial<Clip>, resyncWords?: boolean) => void;
  onApplyBannerAll: (banner: BannerConfig) => void;
  onApplySubtitlesAll: (style: SubtitleStyle) => void;
  onApplyFacecamAll: (payload: {
    facecam_rect: FacecamRect;
    split_ratio: number;
    split_cam_mode: SplitCamMode;
    split_game_mode: SplitGameMode;
  }) => void;
  onUploadBanner: (file: File) => Promise<BannerAsset | null>;
  onDeleteBanner: (id: string) => Promise<void>;
  onSavePreset: (name: string, style: SubtitleStyle) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onChangeExportDir: (dir: string) => void;
  onPickExportDir: () => void;
  onChangeQuality: (q: 'high' | 'standard' | 'compact') => void;
  onChangeEncoder: (enc: 'auto' | 'nvenc' | 'cpu') => void;
  onExportActive: () => void;
  onExportSelected: () => void;
  onPublishActiveTikTok: () => void;
  onPublishSelectedTikTok: () => void;
  onOpenFolder: (path: string) => void;
}

export const EditorView: React.FC<EditorViewProps> = ({
  project,
  activeClip,
  banners,
  presets,
  capabilities,
  aiSettings,
  exportDir,
  quality,
  encoder,
  busy,
  showReclipModal,
  onCloseReclipModal,
  onOpenAiSettings,
  onRunReclip,
  onAnalyzeVision,
  onSelectClip,
  onAddClip,
  onDeleteClip,
  onPatchClip,
  onApplyBannerAll,
  onApplySubtitlesAll,
  onApplyFacecamAll,
  onUploadBanner,
  onDeleteBanner,
  onSavePreset,
  onDeletePreset,
  onChangeExportDir,
  onPickExportDir,
  onChangeQuality,
  onChangeEncoder,
  onExportActive,
  onExportSelected,
  onPublishActiveTikTok,
  onPublishSelectedTikTok,
  onOpenFolder,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [inspectorTab, setInspectorTab] = useState<'banner' | 'subtitles' | 'export'>('banner');
  const [currentTime, setCurrentTime] = useState<number>(activeClip?.start || 0);
  const currentTimeRef = useRef<number>(activeClip?.start || 0);
  currentTimeRef.current = currentTime;
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  playingRef.current = playing;
  const [muted, setMuted] = useState(false);
  const [alwaysShowBanner, setAlwaysShowBanner] = useState(true);
  const [showVisionHud, setShowVisionHud] = useState(true);
  const [editingFacecam, setEditingFacecam] = useState(false);
  const [selectedOverlay, setSelectedOverlay] = useState<'banner' | 'subtitle' | null>(null);

  // Re-clip modal state
  const [reclipMin, setReclipMin] = useState(20);
  const [reclipMax, setReclipMax] = useState(55);
  const [reclipCount, setReclipCount] = useState(5);
  const [reclipProfile, setReclipProfile] = useState<ClipProfile>('auto');
  const [reclipEngine, setReclipEngine] = useState<ClipEngine>(aiSettings.has_api_key ? 'ai' : 'local');
  const [reclipPrompt, setReclipPrompt] = useState('');

  // Seek video to clip start whenever active clip switches
  useEffect(() => {
    if (!activeClip) return;
    setCurrentTime(activeClip.start);
    setPlaying(false);
    const v = videoRef.current;
    if (v) {
      v.pause();
      if (Math.abs(v.currentTime - activeClip.start) > 0.05) {
        v.currentTime = activeClip.start;
      }
    }
  }, [activeClip?.id]);

  // Exit webcam crop mode if user switches away from 9:16_split
  useEffect(() => {
    if (activeClip?.aspect_mode !== '9:16_split' && editingFacecam) {
      setEditingFacecam(false);
    }
  }, [activeClip?.aspect_mode, editingFacecam]);

  // Preserve playback time & play state when VideoStage remounts <video> on split-screen / facecam-edit toggle
  const isSplitMode = activeClip?.aspect_mode === '9:16_split';
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !activeClip) return;
    const targetTime = Math.max(activeClip.start, Math.min(activeClip.end - 0.02, currentTimeRef.current));
    const applyRestore = () => {
      if (Math.abs(v.currentTime - targetTime) > 0.05) {
        v.currentTime = targetTime;
      }
      if (playingRef.current && v.paused) {
        v.play().catch(() => setPlaying(false));
      }
    };
    if (v.readyState >= 1) {
      applyRestore();
    } else {
      v.addEventListener('loadedmetadata', applyRestore, { once: true });
      return () => v.removeEventListener('loadedmetadata', applyRestore);
    }
  }, [isSplitMode, editingFacecam, activeClip?.id]);
  // 60fps time sync while playing, loop cleanly at clip.end
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v && activeClip) {
        const t = v.currentTime;
        setCurrentTime(t);
        if (t >= activeClip.end - 0.03) {
          v.currentTime = activeClip.start;
          setCurrentTime(activeClip.start);
        }
      }
      if (playing) {
        rafId = requestAnimationFrame(tick);
      }
    };
    if (playing) {
      rafId = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(rafId);
  }, [playing, activeClip]);

  const seekTo = useCallback(
    (absSec: number) => {
      if (!activeClip) return;
      const clamped = Math.max(activeClip.start, Math.min(activeClip.end - 0.02, absSec));
      const v = videoRef.current;
      if (v) v.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [activeClip],
  );

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || !activeClip) return;
    if (playing) {
      v.pause();
      setPlaying(false);
    } else {
      if (v.currentTime < activeClip.start || v.currentTime >= activeClip.end - 0.08) {
        v.currentTime = activeClip.start;
      }
      v.play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    }
  }, [playing, activeClip]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    const next = !muted;
    if (v) v.muted = next;
    setMuted(next);
  }, [muted]);

  // Keyboard shortcuts (Space = Play/Pause, Left/Right = Seek ±2s)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Escape' && editingFacecam) {
        e.preventDefault();
        setEditingFacecam(false);
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seekTo(currentTime - 2);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        seekTo(currentTime + 2);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, seekTo, currentTime, editingFacecam]);

  const handleSelectOverlay = (which: 'banner' | 'subtitle' | null) => {
    setSelectedOverlay(which);
    if (which === 'banner') setInspectorTab('banner');
    if (which === 'subtitle') setInspectorTab('subtitles');
  };

  if (!activeClip) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-[#080808] text-[#7A7A7A] text-sm">
        <span>Нет клипов в проекте</span>
        <button
          type="button"
          onClick={() => onAddClip(0, Number(Math.min(project.duration, 30).toFixed(1)))}
          className="h-8 px-4 rounded bg-white hover:bg-[#E4E4E4] text-black text-xs font-semibold"
        >
          Создать клип
        </button>
      </div>
    );
  }

  const activeBannerAsset =
    banners.find((b) => b.id === activeClip.banner.banner_id) || null;
  const clipDuration = Math.max(0.2, activeClip.end - activeClip.start);
  const selectedClipCount = project.clips.filter((c) => c.selected).length;

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-[#080808]">
      {/* Left Rail: Clips */}
      <ClipsRail
        clips={project.clips}
        activeClipId={activeClip.id}
        onSelectClip={onSelectClip}
        onToggleClipExport={(cid, sel) => onPatchClip(cid, { selected: sel })}
        onAddClip={() => {
          const st = Math.max(0, Math.min(project.duration - 10, currentTime));
          const en = Math.min(project.duration, st + Math.min(30, project.duration - st));
          onAddClip(Number(st.toFixed(1)), Number(en.toFixed(1)));
        }}
        onDeleteClip={onDeleteClip}
      />

      {/* Center Stage + Timeline */}
      <section className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <VideoStage
          project={project}
          clip={activeClip}
          bannerAsset={activeBannerAsset}
          videoRef={videoRef}
          currentTime={currentTime}
          playing={playing}
          muted={muted}
          alwaysShowBanner={alwaysShowBanner}
          showVisionHud={showVisionHud}
          editingFacecam={editingFacecam}
          selectedOverlay={selectedOverlay}
          onSelectOverlay={handleSelectOverlay}
          onToggleEditingFacecam={() => {
            setEditingFacecam((v) => {
              const next = !v;
              if (next) setInspectorTab('export');
              return next;
            });
          }}
          onUpdateFacecamRect={(rect) => onPatchClip(activeClip.id, { facecam_rect: rect })}
          onUpdateBannerLayout={(p) =>
            onPatchClip(activeClip.id, { banner: { ...activeClip.banner, ...p } })
          }
          onUpdateSubtitlePos={(p) =>
            onPatchClip(activeClip.id, { subtitle_style: { ...activeClip.subtitle_style, ...p } })
          }
          onTogglePlay={togglePlay}
        />

        <TimelineBar
          project={project}
          clip={activeClip}
          currentTime={currentTime}
          playing={playing}
          muted={muted}
          alwaysShowBanner={alwaysShowBanner}
          showVisionHud={showVisionHud}
          onTogglePlay={togglePlay}
          onToggleMute={toggleMute}
          onToggleAlwaysShowBanner={() => setAlwaysShowBanner((v) => !v)}
          onToggleVisionHud={() => setShowVisionHud((v) => !v)}
          onSeek={seekTo}
        />
      </section>

      {/* Right Inspector */}
      <aside className="w-[308px] xl:w-[348px] shrink-0 border-l border-[#242424] bg-[#0B0B0B] flex flex-col overflow-hidden">
        {/* 3 crisp tabs */}
        <div className="h-10 border-b border-[#1E1E1E] grid grid-cols-3 shrink-0 select-none">
          {[
            { id: 'banner' as const, label: 'Баннер', icon: ImageIcon },
            { id: 'subtitles' as const, label: 'Субтитры', icon: Type },
            { id: 'export' as const, label: 'Клип / Экспорт', icon: SlidersHorizontal },
          ].map((t) => {
            const Icon = t.icon;
            const active = inspectorTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setInspectorTab(t.id)}
                className={`flex items-center justify-center gap-1.5 text-[11px] font-medium border-b-2 transition-colors ${
                  active
                    ? 'border-white text-white bg-[#121212]'
                    : 'border-transparent text-[#808080] hover:text-[#D4D4D4]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Inspector Body */}
        <div className="flex-1 overflow-y-auto">
          {inspectorTab === 'banner' && (
            <BannerInspector
              banner={activeClip.banner}
              clipDuration={clipDuration}
              clipStart={activeClip.start}
              banners={banners}
              onChange={(next) => onPatchClip(activeClip.id, { banner: next })}
              onUploadBanner={onUploadBanner}
              onDeleteBanner={onDeleteBanner}
              onApplyToAll={() => onApplyBannerAll(activeClip.banner)}
              onJumpTo={seekTo}
            />
          )}

          {inspectorTab === 'subtitles' && (
            <SubtitleInspector
              style={activeClip.subtitle_style}
              words={activeClip.words}
              clipStart={activeClip.start}
              clipEnd={activeClip.end}
              currentTime={currentTime}
              fonts={capabilities?.fonts || ['DejaVu Sans', 'Liberation Sans', 'Arial']}
              presets={presets}
              onChangeStyle={(next) => onPatchClip(activeClip.id, { subtitle_style: next })}
              onChangeWords={(nextWords: WordToken[]) => onPatchClip(activeClip.id, { words: nextWords })}
              onSavePreset={onSavePreset}
              onDeletePreset={onDeletePreset}
              onApplyToAll={() => onApplySubtitlesAll(activeClip.subtitle_style)}
              onJumpTo={seekTo}
            />
          )}

          {inspectorTab === 'export' && (
            <ExportInspector
              clip={activeClip}
              projectWidth={project.width}
              projectHeight={project.height}
              projectDuration={project.duration}
              detectedFacecam={project.detected_facecam}
              selectedClipCount={selectedClipCount}
              capabilities={capabilities}
              exportDir={exportDir}
              quality={quality}
              encoder={encoder}
              busy={busy}
              editingFacecam={editingFacecam}
              onToggleEditingFacecam={() => setEditingFacecam((v) => !v)}
              onApplyFacecamAll={() =>
                onApplyFacecamAll({
                  facecam_rect: activeClip.facecam_rect,
                  split_ratio: activeClip.split_ratio,
                  split_cam_mode: activeClip.split_cam_mode || 'auto',
                  split_game_mode: activeClip.split_game_mode || 'center',
                })
              }
              onChangeClip={(patch, resync) => onPatchClip(activeClip.id, patch, resync)}
              onAnalyzeVision={onAnalyzeVision}
              onChangeExportDir={onChangeExportDir}
              onPickExportDir={onPickExportDir}
              onChangeQuality={onChangeQuality}
              onChangeEncoder={onChangeEncoder}
              onExportActive={onExportActive}
              onExportSelected={onExportSelected}
              onPublishActiveTikTok={onPublishActiveTikTok}
              onPublishSelectedTikTok={onPublishSelectedTikTok}
              onOpenFolder={onOpenFolder}
            />
          )}
        </div>
      </aside>

      {/* Re-clip Modal */}
      {showReclipModal && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={onCloseReclipModal}
        >
          <div
            className="w-full max-w-sm rounded-lg border border-[#303030] bg-[#0E0E0E] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Перенарезать проект</h3>
              <button
                onClick={onCloseReclipModal}
                className="p-1 rounded text-[#8A8A8A] hover:text-white hover:bg-[#1E1E1E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#8A8A8A]">
              Повторный поиск лучших фрагментов по расшифровке, звуку и экшену. Текущий стиль
              субтитров и баннера сохранится.
            </p>

            {/* Engine switch: Local vs AI */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-[#8A8A8A]">Метод отбора</label>
                {reclipEngine === 'ai' && (
                  <button
                    type="button"
                    onClick={onOpenAiSettings}
                    className="text-[10px] font-mono text-[#CCCCCC] hover:text-white flex items-center gap-1"
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>{aiSettings.has_api_key ? aiSettings.model : 'Настроить API'}</span>
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1 bg-[#141414] border border-[#262626] p-0.5 rounded">
                <button
                  type="button"
                  onClick={() => setReclipEngine('local')}
                  className={`h-7 rounded-[3px] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                    reclipEngine === 'local' ? 'bg-white text-black' : 'text-[#969696] hover:text-white'
                  }`}
                >
                  <Cpu className="w-3 h-3" />
                  <span>Локально</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReclipEngine('ai')}
                  className={`h-7 rounded-[3px] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                    reclipEngine === 'ai' ? 'bg-white text-black' : 'text-[#969696] hover:text-white'
                  }`}
                >
                  <Sparkles className="w-3 h-3" />
                  <span>ИИ (API)</span>
                </button>
              </div>
            </div>

            {reclipEngine === 'ai' && (
              <div className="space-y-1">
                <label className="text-[11px] text-[#8A8A8A]">Пожелание для ИИ (опц.)</label>
                <input
                  type="text"
                  value={reclipPrompt}
                  onChange={(e) => setReclipPrompt(e.target.value)}
                  placeholder="Напр.: самые смешные моменты или главные советы…"
                  className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none text-xs text-white placeholder-[#666666]"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11px] text-[#8A8A8A]">Профиль анализа</label>
              <MonoSelect
                size="sm"
                value={reclipProfile}
                options={[
                  { value: 'auto', label: 'Универсальный (баланс)' },
                  { value: 'podcast', label: 'Подкаст / Интервью (речь и лица)' },
                  { value: 'gameplay', label: 'Геймплей / Стрим (экшен и вспышки)' },
                ]}
                onChange={(v) => setReclipProfile(v as ClipProfile)}
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-[#8A8A8A]">Мин. сек</label>
                <input
                  type="number"
                  min={8}
                  max={120}
                  value={reclipMin}
                  onChange={(e) => setReclipMin(Number(e.target.value) || 15)}
                  className="w-full h-8 px-2 rounded bg-[#141414] border border-[#2C2C2C] font-mono text-xs text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#8A8A8A]">Макс. сек</label>
                <input
                  type="number"
                  min={15}
                  max={180}
                  value={reclipMax}
                  onChange={(e) => setReclipMax(Number(e.target.value) || 55)}
                  className="w-full h-8 px-2 rounded bg-[#141414] border border-[#2C2C2C] font-mono text-xs text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#8A8A8A]">Кол-во</label>
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={reclipCount}
                  onChange={(e) => setReclipCount(Number(e.target.value) || 5)}
                  className="w-full h-8 px-2 rounded bg-[#141414] border border-[#2C2C2C] font-mono text-xs text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={onCloseReclipModal}
                className="h-8 px-3 rounded border border-[#2C2C2C] text-xs text-[#CCCCCC] hover:text-white"
              >
                Отмена
              </button>
              <button
                onClick={() => {
                  onCloseReclipModal();
                  onRunReclip({
                    min_clip_duration: reclipMin,
                    max_clip_duration: Math.max(reclipMin + 5, reclipMax),
                    clip_count: reclipCount,
                    aspect_mode: activeClip.aspect_mode,
                    clip_profile: reclipProfile,
                    clip_engine: reclipEngine,
                    ai_prompt: reclipEngine === 'ai' && reclipPrompt.trim() ? reclipPrompt.trim() : undefined,
                  });
                }}
                className="h-8 px-4 rounded bg-white hover:bg-[#E5E5E5] text-black text-xs font-semibold"
              >
                Нарезать заново
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
