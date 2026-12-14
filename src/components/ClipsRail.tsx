import React from 'react';
import { Check, Crosshair, Image as ImageIcon, Plus, Sparkles, Trash2, Type } from 'lucide-react';
import { Clip } from '../types/studio';
import { formatTimecode } from '../lib/format';
import { computeBannerIntervals } from '../lib/schedule';

interface ClipsRailProps {
  clips: Clip[];
  activeClipId: string | null;
  onSelectClip: (clipId: string) => void;
  onToggleClipExport: (clipId: string, selected: boolean) => void;
  onAddClip: () => void;
  onDeleteClip: (clipId: string) => void;
}

export const ClipsRail: React.FC<ClipsRailProps> = ({
  clips,
  activeClipId,
  onSelectClip,
  onToggleClipExport,
  onAddClip,
  onDeleteClip,
}) => {
  return (
    <aside className="w-[228px] xl:w-[264px] shrink-0 border-r border-[#242424] bg-[#0B0B0B] flex flex-col overflow-hidden select-none">
      {/* Header */}
      <div className="h-10 px-3 border-b border-[#1E1E1E] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#8A8A8A]">
            Клипы
          </span>
          <span className="font-mono text-[11px] text-[#5C5C5C] tabular-nums">{clips.length}</span>
        </div>
        <button
          onClick={onAddClip}
          className="h-6 px-2 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] hover:bg-[#1E1E1E] text-[#D4D4D4] hover:text-white text-[11px] flex items-center gap-1 transition-colors"
          title="Добавить новый клип вручную"
        >
          <Plus className="w-3 h-3" strokeWidth={1.8} />
          <span>Клип</span>
        </button>
      </div>

      {/* Clips List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {clips.map((clip, idx) => {
          const active = clip.id === activeClipId;
          const dur = Math.max(0, clip.end - clip.start);
          const bannerSlots = computeBannerIntervals(clip.banner, dur);
          const snippet = clip.words.slice(0, 12).map((w) => w.text).join(' ');

          return (
            <div
              key={clip.id}
              onClick={() => onSelectClip(clip.id)}
              className={`group rounded-md border p-2.5 cursor-pointer transition-colors ${
                active
                  ? 'border-white bg-[#151515]'
                  : 'border-[#202020] hover:border-[#383838] bg-[#0F0F0F] hover:bg-[#131313]'
              }`}
            >
              {/* Top row: checkbox, index, score, duration */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleClipExport(clip.id, !clip.selected);
                    }}
                    className={`w-4 h-4 rounded-[3px] border flex items-center justify-center shrink-0 transition-colors ${
                      clip.selected
                        ? 'bg-white border-white text-black'
                        : 'border-[#404040] bg-transparent hover:border-[#888888]'
                    }`}
                    title={clip.selected ? 'Включён в пакетный экспорт' : 'Исключён из пакетного экспорта'}
                  >
                    {clip.selected && <Check className="w-3 h-3" strokeWidth={2.8} />}
                  </button>
                  <span className="font-mono text-[11px] text-[#7A7A7A] tabular-nums">
                    #{String(idx + 1).padStart(2, '0')}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-medium tabular-nums ${
                      active ? 'bg-white text-black' : 'bg-[#1D1D1D] text-[#D4D4D4]'
                    }`}
                    title="Рейтинг динамики (звук + темп речи + сцены)"
                  >
                    {clip.scores.total}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="font-mono text-[11px] text-[#A3A3A3] tabular-nums">
                    {Math.round(dur)}с
                  </span>
                  {clips.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteClip(clip.id);
                      }}
                      className="p-0.5 rounded text-[#555555] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Удалить клип"
                    >
                      <Trash2 className="w-3 h-3" strokeWidth={1.6} />
                    </button>
                  )}
                </div>
              </div>

              {/* Title + time range */}
              <div className="mt-2">
                <p className="text-xs font-medium text-white truncate">{clip.title}</p>
                <p className="font-mono text-[10px] text-[#6E6E6E] tabular-nums mt-0.5">
                  {formatTimecode(clip.start)} – {formatTimecode(clip.end)}
                </p>
              </div>

              {snippet && (
                <p className="text-[11px] text-[#7D7D7D] line-clamp-2 mt-1.5 leading-snug">
                  {snippet}
                </p>
              )}

              {/* Compact badges */}
              <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                {clip.picked_by === 'ai' && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white text-black font-mono text-[9px] font-semibold">
                    <Sparkles className="w-2.5 h-2.5" strokeWidth={2} />
                    ИИ
                  </span>
                )}
                {clip.subtitle_style.enabled && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#292929] bg-[#0B0B0B] font-mono text-[9px] text-[#A3A3A3]">
                    <Type className="w-2.5 h-2.5" strokeWidth={1.6} />
                    СУБ
                  </span>
                )}
                {clip.smart_track && clip.camera_track.length > 0 && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#2F2F2F] bg-[#141414] font-mono text-[9px] text-[#D4D4D4]">
                    <Crosshair className="w-2.5 h-2.5" strokeWidth={1.6} />
                    ТРЕК
                  </span>
                )}
                {bannerSlots.length > 0 && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#3E3E3E] bg-[#1C1C1C] font-mono text-[9px] text-white">
                    <ImageIcon className="w-2.5 h-2.5" strokeWidth={1.6} />
                    БАННЕР ×{bannerSlots.length}
                  </span>
                )}
              </div>

              {active && clip.ai_reason && (
                <p className="mt-2 px-2 py-1.5 rounded bg-[#0C0C0C] border border-[#242424] text-[10px] text-[#B8B8B8] leading-snug">
                  {clip.ai_reason}
                </p>
              )}

              {/* Detailed 4-metric heuristic + vision bars on active clip */}
              {active && (
                <div className="mt-2.5 pt-2 border-t border-[#242424] grid grid-cols-2 gap-x-3 gap-y-1.5">
                  {[
                    { label: 'Звук', val: clip.scores.audio },
                    { label: 'Экран', val: clip.scores.vision ?? 70 },
                    { label: 'Речь', val: clip.scores.speech },
                    { label: 'Сцены', val: clip.scores.scenes },
                  ].map((m) => (
                    <div key={m.label}>
                      <div className="flex items-center justify-between text-[9px] font-mono text-[#7A7A7A]">
                        <span>{m.label}</span>
                        <span className="tabular-nums text-[#BFBFBF]">{m.val}</span>
                      </div>
                      <div className="h-[2px] bg-[#262626] mt-0.5 rounded-full overflow-hidden">
                        <div className="h-full bg-white" style={{ width: `${m.val}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
};
