import React, { useState } from 'react';
import {
  CalendarClock,
  Check,
  Copy,
  Crop,
  Crosshair,
  Download,
  FolderOpen,
  RefreshCw,
  ScanEye,
  Send,
  Sparkles,
} from 'lucide-react';
import { Clip, EngineCapabilities, FacecamRect, SplitCamMode } from '../types/studio';
import { formatTimecode } from '../lib/format';
import { computeSplitLayout } from '../lib/schedule';

interface ExportInspectorProps {
  clip: Clip;
  projectWidth: number;
  projectHeight: number;
  projectDuration: number;
  detectedFacecam: FacecamRect | null;
  selectedClipCount: number;
  capabilities: EngineCapabilities | null;
  exportDir: string;
  quality: 'high' | 'standard' | 'compact';
  encoder: 'auto' | 'nvenc' | 'cpu';
  busy: boolean;
  editingFacecam: boolean;
  onToggleEditingFacecam: () => void;
  onApplyFacecamAll: () => void;
  onChangeClip: (patch: Partial<Clip>, resyncWords?: boolean) => void;
  onAnalyzeVision: () => void;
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

const CAM_CORNERS: { label: string; rect: FacecamRect }[] = [
  { label: 'Лев. верх', rect: { x: 0.0, y: 0.0, w: 0.28, h: 0.34 } },
  { label: 'Прав. верх', rect: { x: 0.72, y: 0.0, w: 0.28, h: 0.34 } },
  { label: 'Лев. низ', rect: { x: 0.0, y: 0.66, w: 0.28, h: 0.34 } },
  { label: 'Прав. низ', rect: { x: 0.72, y: 0.66, w: 0.28, h: 0.34 } },
];

export const ExportInspector: React.FC<ExportInspectorProps> = ({
  clip,
  projectWidth,
  projectHeight,
  projectDuration,
  detectedFacecam,
  selectedClipCount,
  capabilities,
  exportDir,
  quality,
  encoder,
  busy,
  editingFacecam,
  onToggleEditingFacecam,
  onApplyFacecamAll,
  onChangeClip,
  onAnalyzeVision,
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
  const [appliedCamToast, setAppliedCamToast] = useState(false);
  const clipDur = Math.max(0, clip.end - clip.start);
  const camMode: SplitCamMode = clip.split_cam_mode || 'auto';
  const splitPreviewLayout = computeSplitLayout(
    1080,
    1920,
    projectWidth || 1920,
    projectHeight || 1080,
    clip.facecam_rect,
    clip.split_ratio,
    camMode,
    4,
  );

  const nudgeStart = (delta: number) => {
    const next = Math.max(0, Math.min(clip.end - 1, Number((clip.start + delta).toFixed(2))));
    onChangeClip({ start: next }, true);
  };

  const nudgeEnd = (delta: number) => {
    const next = Math.max(
      clip.start + 1,
      Math.min(projectDuration, Number((clip.end + delta).toFixed(2))),
    );
    onChangeClip({ end: next }, true);
  };

  const patchFacecam = (p: Partial<FacecamRect>) => {
    const merged = { ...clip.facecam_rect, ...p };
    merged.w = Math.max(0.1, Math.min(0.8, merged.w));
    merged.h = Math.max(0.1, Math.min(0.8, merged.h));
    merged.x = Math.max(0, Math.min(1 - merged.w, merged.x));
    merged.y = Math.max(0, Math.min(1 - merged.h, merged.y));
    onChangeClip({ facecam_rect: merged });
  };

  return (
    <div className="p-3.5 space-y-5">
      {/* Clip Title & Trim */}
      <div className="space-y-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8E8E8E] block">
          Параметры клипа
        </span>

        <div className="space-y-1">
          <label className="text-[11px] text-[#8A8A8A]">Название клипа</label>
          <input
            type="text"
            value={clip.title}
            onChange={(e) => onChangeClip({ title: e.target.value })}
            className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none text-xs text-white"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="text-[11px] text-[#8A8A8A]">Начало (сек)</label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => nudgeStart(-0.5)}
                className="w-6 h-8 rounded border border-[#262626] hover:border-white bg-[#121212] font-mono text-[11px] text-[#CCCCCC]"
              >
                -
              </button>
              <input
                type="number"
                step={0.5}
                min={0}
                max={clip.end - 0.5}
                value={clip.start}
                onChange={(e) =>
                  onChangeClip(
                    { start: Math.max(0, Math.min(clip.end - 0.5, Number(e.target.value) || 0)) },
                    true,
                  )
                }
                className="flex-1 min-w-0 h-8 px-2 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums text-center"
              />
              <button
                type="button"
                onClick={() => nudgeStart(0.5)}
                className="w-6 h-8 rounded border border-[#262626] hover:border-white bg-[#121212] font-mono text-[11px] text-[#CCCCCC]"
              >
                +
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-[#8A8A8A]">Конец (сек)</label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => nudgeEnd(-0.5)}
                className="w-6 h-8 rounded border border-[#262626] hover:border-white bg-[#121212] font-mono text-[11px] text-[#CCCCCC]"
              >
                -
              </button>
              <input
                type="number"
                step={0.5}
                min={clip.start + 0.5}
                max={projectDuration}
                value={clip.end}
                onChange={(e) =>
                  onChangeClip(
                    {
                      end: Math.max(
                        clip.start + 0.5,
                        Math.min(projectDuration, Number(e.target.value) || clip.end),
                      ),
                    },
                    true,
                  )
                }
                className="flex-1 min-w-0 h-8 px-2 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums text-center"
              />
              <button
                type="button"
                onClick={() => nudgeEnd(0.5)}
                className="w-6 h-8 rounded border border-[#262626] hover:border-white bg-[#121212] font-mono text-[11px] text-[#CCCCCC]"
              >
                +
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono text-[#7A7A7A] tabular-nums">
          <span>Длительность: {formatTimecode(clipDur, true)}</span>
          <button
            type="button"
            onClick={() => onChangeClip({}, true)}
            className="text-[#A3A3A3] hover:text-white flex items-center gap-1"
            title="Заново синхронизировать слова из исходной расшифровки"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Сбросить текст</span>
          </button>
        </div>
      </div>

      {/* Screen Vision & Smart Camera Tracking */}
      <div className="space-y-3 pt-4 border-t border-[#1E1E1E]">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8E8E8E] flex items-center gap-1.5">
            <Crosshair className="w-3 h-3" strokeWidth={1.6} />
            Слежение за экраном
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={onAnalyzeVision}
            className="h-6 px-2 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] text-[10px] text-[#D4D4D4] hover:text-white flex items-center gap-1 transition-colors disabled:opacity-40"
            title="Повторно проанализировать лица, экшен и веб-камеру в видео"
          >
            <ScanEye className="w-3 h-3" strokeWidth={1.6} />
            <span>Пересканировать</span>
          </button>
        </div>

        {/* Auto-track camera toggle (for 9:16_crop and 1:1_crop) */}
        {clip.aspect_mode !== '9:16_split' && (
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs text-white">Автотрекинг камеры</p>
              <p className="text-[10px] text-[#7A7A7A]">
                {clip.camera_track.length > 0
                  ? `Ключевых точек: ${clip.camera_track.length} (лица + движение)`
                  : 'Нажмите «Пересканировать» для построения трека'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onChangeClip({ smart_track: !clip.smart_track })}
              className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${
                clip.smart_track ? 'bg-white' : 'bg-[#262626]'
              }`}
            >
              <span
                className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                  clip.smart_track ? 'left-[18px] bg-black' : 'left-0.5 bg-[#888888]'
                }`}
              />
            </button>
          </div>
        )}

        {/* Manual Crop Pan when auto-track is off */}
        {!clip.smart_track &&
          (clip.aspect_mode === '9:16_crop' || clip.aspect_mode === '1:1_crop') && (
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-[#A3A3A3]">Ручное смещение кадра (X)</span>
                <span className="font-mono text-[11px] text-white tabular-nums">
                  {Math.round(clip.crop_offset_x * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={clip.crop_offset_x}
                onChange={(e) => onChangeClip({ crop_offset_x: Number(e.target.value) })}
                className="w-full"
              />
            </div>
          )}

        {/* Stream Split-Screen Facecam + Gameplay Controls */}
        {clip.aspect_mode === '9:16_split' && (
          <div className="space-y-2.5">
            {/* Bottom Gameplay Framing Mode */}
            <div className="rounded-md border border-[#242424] bg-[#101010] p-2.5 space-y-2">
              <span className="font-mono text-[10px] uppercase text-[#A3A3A3] block">
                Геймплей (низ кадра)
              </span>
              <div className="grid grid-cols-2 gap-1">
                {[
                  { id: 'center' as const, label: 'Центр (без вебки)' },
                  { id: 'fit' as const, label: 'Весь экран 16:9' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeClip({ split_game_mode: opt.id })}
                    className={`h-7 rounded border text-[11px] transition-colors ${
                      (clip.split_game_mode || 'center') === opt.id
                        ? 'bg-white text-black border-white font-medium'
                        : 'bg-[#151515] text-[#A3A3A3] border-[#2A2A2A] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {(clip.split_game_mode || 'center') === 'center' && (
                <div className="space-y-1 pt-0.5">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-[#8A8A8A]">Сдвиг геймплея (X)</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-white tabular-nums">
                        {Math.round(clip.crop_offset_x * 100)}%
                      </span>
                      {Math.abs(clip.crop_offset_x - 0.5) >= 0.02 && (
                        <button
                          type="button"
                          onClick={() => onChangeClip({ crop_offset_x: 0.5 })}
                          className="font-mono text-[9px] text-[#A3A3A3] hover:text-white underline"
                        >
                          Авто
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={clip.crop_offset_x}
                    onChange={(e) => onChangeClip({ crop_offset_x: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>
              )}
            </div>

            {/* Top Webcam Crop Box */}
            <div className="rounded-md border border-[#242424] bg-[#101010] p-2.5 space-y-2.5">
              <div className="flex items-center justify-between gap-1.5">
                <span className="font-mono text-[10px] uppercase text-[#A3A3A3]">
                  Веб-камера (верх кадра)
                </span>
                <div className="flex items-center gap-1">
                  {detectedFacecam && (
                    <button
                      type="button"
                      onClick={() => onChangeClip({ facecam_rect: { ...detectedFacecam } })}
                      className="px-1.5 py-0.5 rounded border border-[#343434] hover:border-white bg-[#171717] text-[#D4D4D4] hover:text-white font-mono text-[9px]"
                      title="Вернуть автоматически найденную область веб-камеры"
                    >
                      Авто
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onApplyFacecamAll();
                      setAppliedCamToast(true);
                      setTimeout(() => setAppliedCamToast(false), 1800);
                    }}
                    className="px-1.5 py-0.5 rounded border border-[#343434] hover:border-white bg-[#171717] text-[#D4D4D4] hover:text-white font-mono text-[9px] flex items-center gap-1"
                    title="Применить рамку и режим веб-камеры ко всем клипам проекта"
                  >
                    {appliedCamToast ? (
                      <>
                        <Check className="w-2.5 h-2.5" strokeWidth={2.5} />
                        <span>Готово</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-2.5 h-2.5" />
                        <span>На все</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Interactive visual frame picker button */}
              <button
                type="button"
                onClick={onToggleEditingFacecam}
                className={`w-full h-8 rounded border text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  editingFacecam
                    ? 'bg-white text-black border-white font-semibold'
                    : 'bg-[#181818] hover:bg-[#222222] text-white border-[#3A3A3A] hover:border-white'
                }`}
              >
                <Crop className="w-3.5 h-3.5" strokeWidth={1.8} />
                <span>
                  {editingFacecam ? 'Завершить выбор рамки вебки' : 'Выделить рамку вебки на кадре'}
                </span>
              </button>

              {/* Webcam framing mode: Auto full / Fit with blur / Cover crop */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[#8A8A8A]">Вписывание вебки</span>
                  <span className="font-mono text-[#BDBDBD] tabular-nums">
                    окно {Math.round(splitPreviewLayout.effRatio * 100)}%
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {[
                    { id: 'auto' as const, label: 'Целиком', title: 'Автоподгонка высоты окна под вебку — без обрезки и полос' },
                    { id: 'fit' as const, label: 'Вписать', title: 'Вся вебка целиком с размытым фоном по краям' },
                    { id: 'cover' as const, label: 'Заполнить', title: 'Приблизить и обрезать края под заданную высоту' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      title={m.title}
                      onClick={() => onChangeClip({ split_cam_mode: m.id })}
                      className={`h-7 rounded border text-[11px] transition-colors ${
                        camMode === m.id
                          ? 'bg-white text-black border-white font-medium'
                          : 'bg-[#151515] text-[#A3A3A3] border-[#2A2A2A] hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {CAM_CORNERS.map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => onChangeClip({ facecam_rect: { ...c.rect } })}
                    className="h-6 rounded border border-[#2A2A2A] hover:border-white bg-[#151515] text-[10px] text-[#CCCCCC] hover:text-white transition-colors"
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              {camMode !== 'auto' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#969696]">Высота окна вебки</span>
                    <span className="font-mono text-white tabular-nums">
                      {Math.round(clip.split_ratio * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.18}
                    max={0.56}
                    step={0.01}
                    value={clip.split_ratio}
                    onChange={(e) => onChangeClip({ split_ratio: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                {[
                  { label: 'X', val: clip.facecam_rect.x, min: 0, max: 0.88, onChange: (v: number) => patchFacecam({ x: v }) },
                  { label: 'Y', val: clip.facecam_rect.y, min: 0, max: 0.88, onChange: (v: number) => patchFacecam({ y: v }) },
                  { label: 'Ширина', val: clip.facecam_rect.w, min: 0.1, max: 0.75, onChange: (v: number) => patchFacecam({ w: v }) },
                  { label: 'Высота', val: clip.facecam_rect.h, min: 0.1, max: 0.75, onChange: (v: number) => patchFacecam({ h: v }) },
                ].map((s) => (
                  <div key={s.label}>
                    <div className="flex justify-between text-[10px]">
                      <span className="text-[#8A8A8A]">{s.label}</span>
                      <span className="font-mono text-white tabular-nums">{Math.round(s.val * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={s.min}
                      max={s.max}
                      step={0.01}
                      value={s.val}
                      onChange={(e) => s.onChange(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Export Settings */}
      <div className="space-y-3 pt-4 border-t border-[#1E1E1E]">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8E8E8E] block">
          Настройки рендера (FFmpeg)
        </span>

        <div className="space-y-1.5">
          <label className="text-[11px] text-[#8A8A8A]">Качество</label>
          <div className="grid grid-cols-3 gap-1">
            {[
              { id: 'high' as const, label: 'Высокое' },
              { id: 'standard' as const, label: 'Стандарт' },
              { id: 'compact' as const, label: '720p' },
            ].map((q) => (
              <button
                key={q.id}
                type="button"
                onClick={() => onChangeQuality(q.id)}
                className={`h-7 rounded border text-[11px] transition-colors ${
                  quality === q.id
                    ? 'bg-white text-black border-white font-medium'
                    : 'bg-[#121212] text-[#969696] border-[#262626] hover:text-white'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] text-[#8A8A8A]">Кодировщик видео</label>
          <div className="grid grid-cols-3 gap-1">
            {[
              { id: 'auto' as const, label: 'Авто' },
              { id: 'nvenc' as const, label: 'NVENC', disabled: !capabilities?.nvenc },
              { id: 'cpu' as const, label: 'CPU x264' },
            ].map((enc) => (
              <button
                key={enc.id}
                type="button"
                disabled={enc.disabled}
                onClick={() => onChangeEncoder(enc.id)}
                className={`h-7 rounded border text-[11px] transition-colors disabled:opacity-30 ${
                  encoder === enc.id
                    ? 'bg-white text-black border-white font-medium'
                    : 'bg-[#121212] text-[#969696] border-[#262626] hover:text-white'
                }`}
              >
                {enc.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] text-[#8A8A8A]">Папка сохранения</label>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={exportDir}
              onChange={(e) => onChangeExportDir(e.target.value)}
              className="flex-1 min-w-0 h-8 px-2.5 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none font-mono text-[11px] text-[#D4D4D4]"
            />
            {window.kadrDesktop?.pickDirectory && (
              <button
                type="button"
                onClick={onPickExportDir}
                className="h-8 px-2.5 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] text-xs text-white shrink-0"
                title="Выбрать папку"
              >
                <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
              </button>
            )}
          </div>
        </div>

        {/* Render buttons */}
        <div className="pt-2 space-y-2">
          <button
            type="button"
            disabled={busy}
            onClick={onExportActive}
            className="w-full h-9 rounded bg-white hover:bg-[#E5E5E5] text-black font-semibold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={2} />
            <span>Экспортировать этот клип</span>
          </button>

          <button
            type="button"
            disabled={busy || selectedClipCount === 0}
            onClick={onExportSelected}
            className="w-full h-8 rounded border border-[#343434] hover:border-white bg-[#141414] hover:bg-[#1C1C1C] text-white font-medium text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-40"
          >
            <Sparkles className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>Экспортировать выбранные ({selectedClipCount})</span>
          </button>
        </div>

        {clip.last_export_path && (
          <div className="rounded border border-[#242424] bg-[#111111] p-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase text-[#737373]">Последний экспорт</p>
              <p className="font-mono text-[11px] text-[#D4D4D4] truncate" title={clip.last_export_path}>
                {clip.last_export_path.split(/[/\\]/).pop()}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenFolder(clip.last_export_path!)}
              className="h-7 px-2 rounded border border-[#2E2E2E] hover:border-white text-[11px] text-white shrink-0 flex items-center gap-1"
            >
              <FolderOpen className="w-3 h-3" />
              <span>Папка</span>
            </button>
          </div>
        )}

        {/* TikTok Auto-Publish Triggers */}
        <div className="pt-3 border-t border-[#1E1E1E] space-y-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8E8E8E] block">
            Автопубликация в TikTok
          </span>
          <button
            type="button"
            onClick={onPublishActiveTikTok}
            className="w-full h-8 rounded border border-[#383838] hover:border-white bg-[#141414] hover:bg-[#1D1D1D] text-white font-medium text-xs flex items-center justify-center gap-2 transition-colors"
          >
            <Send className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>Опубликовать этот клип</span>
          </button>
          <button
            type="button"
            disabled={selectedClipCount === 0}
            onClick={onPublishSelectedTikTok}
            className="w-full h-8 rounded border border-[#2C2C2C] hover:border-white bg-[#101010] hover:bg-[#1A1A1A] text-[#D4D4D4] hover:text-white text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-35"
          >
            <CalendarClock className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>В очередь TikTok ({selectedClipCount})</span>
          </button>
        </div>
      </div>
    </div>
  );
};
