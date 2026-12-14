import React, { useMemo, useRef } from 'react';
import {
  Crosshair,
  Eye,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Clip, ProjectDetail } from '../types/studio';
import { computeBannerIntervals } from '../lib/schedule';
import { formatTimecode } from '../lib/format';

interface TimelineBarProps {
  project: ProjectDetail;
  clip: Clip;
  currentTime: number;
  playing: boolean;
  muted: boolean;
  alwaysShowBanner: boolean;
  showVisionHud: boolean;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onToggleAlwaysShowBanner: () => void;
  onToggleVisionHud: () => void;
  onSeek: (absSeconds: number) => void;
}

function sliceCurve(
  arr: number[],
  totalDuration: number,
  start: number,
  end: number,
  targetCount: number,
  fallback: number,
): number[] {
  if (!arr || arr.length === 0 || totalDuration <= 0) {
    return Array(targetCount).fill(fallback);
  }
  const sIdx = Math.floor((start / totalDuration) * arr.length);
  const eIdx = Math.max(sIdx + 1, Math.ceil((end / totalDuration) * arr.length));
  const slice = arr.slice(sIdx, eIdx);
  const out: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    const idx = Math.min(slice.length - 1, Math.floor((i / targetCount) * slice.length));
    out.push(slice[idx] ?? fallback);
  }
  return out;
}

export const TimelineBar: React.FC<TimelineBarProps> = ({
  project,
  clip,
  currentTime,
  playing,
  muted,
  alwaysShowBanner,
  showVisionHud,
  onTogglePlay,
  onToggleMute,
  onToggleAlwaysShowBanner,
  onToggleVisionHud,
  onSeek,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const clipDuration = Math.max(0.2, clip.end - clip.start);
  const relTime = Math.max(0, Math.min(clipDuration, currentTime - clip.start));
  const playheadPct = (relTime / clipDuration) * 100;

  const bannerIntervals = useMemo(
    () => computeBannerIntervals(clip.banner, clipDuration),
    [clip.banner, clipDuration],
  );

  const clipWaveform = useMemo(
    () => sliceCurve(project.waveform, project.duration, clip.start, clip.end, 96, 0.2),
    [project.waveform, project.duration, clip.start, clip.end],
  );

  const motionPolyline = useMemo(() => {
    if (!project.motion_curve || project.motion_curve.length < 2) return null;
    const pts = sliceCurve(project.motion_curve, project.duration, clip.start, clip.end, 72, 0);
    return pts
      .map((v, i) => {
        const x = (i / Math.max(1, pts.length - 1)) * 100;
        const y = 100 - Math.max(4, Math.min(96, v * 92));
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(' ');
  }, [project.motion_curve, project.duration, clip.start, clip.end]);

  const scrubAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeek(clip.start + ratio * clipDuration);
  };

  const handleTrackPointerDown = (e: React.PointerEvent) => {
    scrubAt(e.clientX);
    const onMove = (ev: PointerEvent) => scrubAt(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className="shrink-0 border-t border-[#242424] bg-[#0B0B0B] px-4 py-2.5 space-y-2 select-none">
      {/* Transport Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            onClick={onTogglePlay}
            className="w-8 h-8 rounded bg-white hover:bg-[#E5E5E5] text-black flex items-center justify-center transition-colors shrink-0"
            title="Воспроизвести / Пауза (Space)"
          >
            {playing ? (
              <Pause className="w-3.5 h-3.5 fill-black" strokeWidth={2} />
            ) : (
              <Play className="w-3.5 h-3.5 fill-black ml-0.5" strokeWidth={2} />
            )}
          </button>

          <button
            onClick={() => onSeek(Math.max(clip.start, currentTime - 2))}
            className="w-7 h-7 rounded border border-[#242424] hover:border-[#404040] bg-[#121212] text-[#A3A3A3] hover:text-white flex items-center justify-center transition-colors shrink-0"
            title="-2 секунды"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.6} />
          </button>
          <button
            onClick={() => onSeek(Math.min(clip.end - 0.05, currentTime + 2))}
            className="w-7 h-7 rounded border border-[#242424] hover:border-[#404040] bg-[#121212] text-[#A3A3A3] hover:text-white flex items-center justify-center transition-colors shrink-0"
            title="+2 секунды"
          >
            <RotateCw className="w-3.5 h-3.5" strokeWidth={1.6} />
          </button>

          <button
            onClick={onToggleMute}
            className="w-7 h-7 rounded border border-[#242424] hover:border-[#404040] bg-[#121212] text-[#A3A3A3] hover:text-white flex items-center justify-center transition-colors shrink-0"
            title={muted ? 'Включить звук' : 'Выключить звук'}
          >
            {muted ? (
              <VolumeX className="w-3.5 h-3.5" strokeWidth={1.6} />
            ) : (
              <Volume2 className="w-3.5 h-3.5" strokeWidth={1.6} />
            )}
          </button>

          <div className="ml-1.5 font-mono text-xs tabular-nums whitespace-nowrap">
            <span className="text-white">{formatTimecode(relTime, true)}</span>
            <span className="text-[#555555] mx-1">/</span>
            <span className="text-[#8A8A8A]">{formatTimecode(clipDuration, true)}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={onToggleVisionHud}
            className={`h-7 px-2 rounded border text-[11px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              showVisionHud
                ? 'border-white bg-white text-black font-medium'
                : 'border-[#2A2A2A] bg-[#121212] text-[#A3A3A3] hover:text-white'
            }`}
            title="Показать рамку отслеживаемого лица/объекта на кадре"
          >
            <Crosshair className="w-3.5 h-3.5 shrink-0" strokeWidth={1.7} />
            <span>Трекинг HUD</span>
          </button>

          {clip.banner.enabled && clip.banner.banner_id && (
            <button
              onClick={onToggleAlwaysShowBanner}
              className={`h-7 px-2.5 rounded border text-[11px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                alwaysShowBanner
                  ? 'border-white bg-white text-black font-medium'
                  : 'border-[#2A2A2A] bg-[#121212] text-[#A3A3A3] hover:text-white'
              }`}
              title="Постоянно показывать баннер в превью, чтобы удобно двигать его и менять размер"
            >
              {alwaysShowBanner ? (
                <Eye className="w-3.5 h-3.5 shrink-0" strokeWidth={1.7} />
              ) : (
                <EyeOff className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
              )}
              <span>{alwaysShowBanner ? 'Баннер закреплён' : 'По расписанию'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Multi-Layer Timeline Strip: Audio Waveform + Visual Action Line + Banner Schedule */}
      <div className="space-y-1">
        <div
          ref={trackRef}
          onPointerDown={handleTrackPointerDown}
          className="relative h-12 rounded border border-[#222222] bg-[#0F0F0F] overflow-hidden cursor-ew-resize"
        >
          {/* Audio Waveform Bars */}
          <div className="absolute inset-x-0 bottom-0 h-8 flex items-end gap-[2px] px-1 pb-1 pointer-events-none">
            {clipWaveform.map((amp, i) => {
              const barPct = (i / clipWaveform.length) * 100;
              const passed = barPct <= playheadPct;
              const hPct = Math.max(12, Math.round(amp * 100));
              return (
                <div
                  key={i}
                  style={{ height: `${hPct}%` }}
                  className={`flex-1 rounded-t-[1px] ${passed ? 'bg-[#8F8F8F]' : 'bg-[#2A2A2A]'}`}
                />
              );
            })}
          </div>

          {/* Visual On-Screen Action / Motion Activity Polyline */}
          {motionPolyline && (
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-x-0 bottom-0.5 h-7 w-full pointer-events-none"
            >
              <polyline
                fill="none"
                stroke="rgba(255,255,255,0.75)"
                strokeWidth="1.4"
                vectorEffect="non-scaling-stroke"
                points={motionPolyline}
              />
            </svg>
          )}

          {/* Banner Appearance Blocks on Top Track */}
          {bannerIntervals.map((iv, idx) => {
            const leftPct = (iv.start / clipDuration) * 100;
            const widthPct = Math.max(1.2, ((iv.end - iv.start) / clipDuration) * 100);
            const jumpOffset = Math.min(clip.banner.fade_duration + 0.1, (iv.end - iv.start) / 2);
            return (
              <div
                key={idx}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSeek(clip.start + iv.start + jumpOffset);
                }}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                title={`Рекламный баннер #${idx + 1}: ${formatTimecode(iv.start, true)} – ${formatTimecode(iv.end, true)}`}
                className="absolute top-1 h-3.5 rounded-[2px] border border-white/85 bg-hatch hover:bg-white/30 flex items-center justify-center cursor-pointer z-10"
              >
                <span className="font-mono text-[8px] font-bold text-white drop-shadow leading-none">
                  #{idx + 1}
                </span>
              </div>
            );
          })}

          {/* Playhead */}
          <div
            style={{ left: `${playheadPct}%` }}
            className="absolute top-0 bottom-0 w-[1.5px] bg-white z-20 pointer-events-none"
          >
            <div className="w-2.5 h-2.5 bg-white -translate-x-[4px] -translate-y-[1px] rounded-b-[2px]" />
          </div>
        </div>

        {/* Footer legend */}
        <div className="flex items-center justify-between gap-3 text-[10px] font-mono text-[#737373] tabular-nums">
          <span className="shrink-0">00:00</span>
          <span className="text-[#8A8A8A] truncate text-center">
            {bannerIntervals.length > 0
              ? `Показов баннера: ${bannerIntervals.length} · белая линия — экшен на экране`
              : 'Белая линия — визуальный экшен на экране · столбики — звук'}
          </span>
          <span className="shrink-0">{formatTimecode(clipDuration)}</span>
        </div>
      </div>
    </div>
  );
};
