import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Image as ImageIcon,
  Minus,
  Pipette,
  Plus,
  Scan,
  Trash2,
  Upload,
} from 'lucide-react';
import { BannerAnimation, BannerAsset, BannerConfig } from '../types/studio';
import { api } from '../lib/api';
import { computeBannerIntervals } from '../lib/schedule';
import { detectCornerChromaColor, normalizeHex, samplePixelColor } from '../lib/chroma';
import { formatTimecode } from '../lib/format';
import { ChromaMedia } from './ChromaMedia';

interface BannerInspectorProps {
  banner: BannerConfig;
  clipDuration: number;
  clipStart: number;
  banners: BannerAsset[];
  onChange: (next: BannerConfig) => void;
  onUploadBanner: (file: File) => Promise<BannerAsset | null>;
  onDeleteBanner: (id: string) => Promise<void>;
  onApplyToAll: () => void;
  onJumpTo: (absSec: number) => void;
}

const ANIMATION_OPTS: { id: BannerAnimation; label: string }[] = [
  { id: 'none', label: 'Нет' },
  { id: 'fade', label: 'Fade' },
  { id: 'slide_top', label: 'Сверху' },
  { id: 'slide_bottom', label: 'Снизу' },
];

const QUICK_POSITIONS = [
  { label: 'Верх', x: 0.5, y: 0.14 },
  { label: 'Центр', x: 0.5, y: 0.5 },
  { label: 'Низ', x: 0.5, y: 0.86 },
  { label: 'Лев. верх', x: 0.25, y: 0.14 },
  { label: 'Прав. верх', x: 0.75, y: 0.14 },
];

const CHROMA_PRESETS = [
  { label: 'Зелёный', hex: '#00FF00' },
  { label: 'Студ. зел.', hex: '#00B140' },
  { label: 'Синий', hex: '#0000FF' },
  { label: 'Чёрный', hex: '#000000' },
  { label: 'Белый', hex: '#FFFFFF' },
];

export const BannerInspector: React.FC<BannerInspectorProps> = ({
  banner,
  clipDuration,
  clipStart,
  banners,
  onChange,
  onUploadBanner,
  onDeleteBanner,
  onApplyToAll,
  onJumpTo,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const previewBoxRef = useRef<HTMLDivElement>(null);
  const chromaSourceRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [appliedToast, setAppliedToast] = useState(false);
  const [pickingColor, setPickingColor] = useState(false);

  const patch = (p: Partial<BannerConfig>) => onChange({ ...banner, ...p });

  const selectedBanner = useMemo(
    () => banners.find((b) => b.id === banner.banner_id) || null,
    [banners, banner.banner_id],
  );
  const chromaEnabled = banner.chroma_enabled ?? false;
  const chromaColor = normalizeHex(banner.chroma_color ?? '#00FF00');
  const chromaSimilarity = banner.chroma_similarity ?? 0.24;
  const chromaBlend = banner.chroma_blend ?? 0.08;
  const chromaDespill = banner.chroma_despill ?? 0.65;

  const intervals = useMemo(
    () => computeBannerIntervals(banner, clipDuration),
    [banner, clipDuration],
  );

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const created = await onUploadBanner(file);
      if (created) {
        patch({ enabled: true, banner_id: created.id });
      }
    } finally {
      setUploading(false);
    }
  };

  const handleApplyAllClick = () => {
    onApplyToAll();
    setAppliedToast(true);
    setTimeout(() => setAppliedToast(false), 1800);
  };

  const addManualInterval = () => {
    const lastEnd = banner.manual_intervals.length
      ? banner.manual_intervals[banner.manual_intervals.length - 1].end
      : 1;
    const st = Math.min(Math.max(0, clipDuration - 2), lastEnd + 2);
    const en = Math.min(clipDuration, st + banner.duration);
    patch({
      manual_intervals: [
        ...banner.manual_intervals,
        { start: Number(st.toFixed(1)), end: Number(en.toFixed(1)) },
      ],
    });
  };

  const switchMode = (mode: 'auto' | 'manual') => {
    if (mode === 'manual' && banner.manual_intervals.length === 0) {
      patch({ mode, manual_intervals: intervals });
    } else {
      patch({ mode });
    }
  };

  return (
    <div className="p-3.5 space-y-5">
      {/* Enable toggle + Apply to all */}
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#1E1E1E]">
        <label className="flex items-center gap-2.5 cursor-pointer">
          <button
            type="button"
            onClick={() => {
              const nextEnabled = !banner.enabled;
              const fallbackId = banner.banner_id || banners[0]?.id || null;
              patch({ enabled: nextEnabled, banner_id: fallbackId });
            }}
            className={`w-9 h-5 rounded-full transition-colors relative ${
              banner.enabled ? 'bg-white' : 'bg-[#262626]'
            }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                banner.enabled ? 'left-[18px] bg-black' : 'left-0.5 bg-[#888888]'
              }`}
            />
          </button>
          <span className="text-xs font-medium text-white">Рекламный баннер</span>
        </label>

        <button
          type="button"
          onClick={handleApplyAllClick}
          className="h-7 px-2.5 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] text-[11px] text-[#D4D4D4] hover:text-white flex items-center gap-1 transition-colors"
          title="Применить текущие настройки баннера ко всем клипам проекта"
        >
          {appliedToast ? (
            <>
              <Check className="w-3 h-3" strokeWidth={2} />
              <span>Применено</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" strokeWidth={1.6} />
              <span>На все клипы</span>
            </>
          )}
        </button>
      </div>

      {/* Banner Library Picker */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#7A7A7A]">
            Файл баннера
          </span>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className="h-6 px-2 rounded bg-white hover:bg-[#E5E5E5] text-black text-[11px] font-semibold flex items-center gap-1 transition-colors disabled:opacity-40"
          >
            <Upload className="w-3 h-3" strokeWidth={2} />
            <span>{uploading ? 'Загрузка…' : 'Загрузить'}</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.mov"
            className="hidden"
            onChange={(e) => {
              handleUpload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        {banners.length === 0 ? (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="w-full rounded-md border border-dashed border-[#303030] hover:border-white bg-[#101010] py-5 px-3 text-center transition-colors"
          >
            <ImageIcon className="w-5 h-5 text-[#555555] mx-auto mb-1.5" strokeWidth={1.5} />
            <p className="text-xs text-[#CCCCCC]">Добавьте баннер (PNG, JPG, GIF, MP4)</p>
            <p className="text-[10px] text-[#666666] mt-0.5">
              Сохранится в библиотеке для следующих видео
            </p>
          </button>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {banners.map((b) => {
              const isSelected = banner.banner_id === b.id;
              return (
                <div
                  key={b.id}
                  onClick={() => patch({ enabled: true, banner_id: b.id })}
                  className={`group relative rounded border overflow-hidden cursor-pointer transition-colors ${
                    isSelected ? 'border-white' : 'border-[#262626] hover:border-[#4A4A4A]'
                  }`}
                >
                  <div className="h-14 bg-checker-dark flex items-center justify-center p-1">
                    {b.media_type === 'video' ? (
                      <video
                        src={api.mediaBanner(b.id)}
                        crossOrigin="anonymous"
                        muted
                        className="max-w-full max-h-full object-contain"
                      />
                    ) : (
                      <img
                        src={api.mediaBanner(b.id)}
                        crossOrigin="anonymous"
                        alt={b.name}
                        className="max-w-full max-h-full object-contain"
                      />
                    )}
                  </div>
                  <div className="px-1.5 py-1 bg-[#111111] border-t border-[#1E1E1E] flex items-center justify-between gap-1">
                    <span className="text-[10px] text-[#D4D4D4] truncate">{b.name}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteBanner(b.id);
                      }}
                      className="text-[#555555] hover:text-white opacity-0 group-hover:opacity-100"
                      title="Удалить из библиотеки"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                  {isSelected && (
                    <div className="absolute top-1 right-1 w-3.5 h-3.5 rounded-full bg-white text-black flex items-center justify-center">
                      <Check className="w-2.5 h-2.5" strokeWidth={3} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Chromakey (Background Removal) */}
      <div className="space-y-3 pt-3 border-t border-[#1E1E1E]">
        <div className="flex items-center justify-between gap-2">
          <div>
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#7A7A7A] block">
              Хромакей (убрать фон)
            </span>
            <p className="text-[10px] text-[#5E5E5E] mt-0.5">
              Удаление зелёного, синего, чёрного или любого фона
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              const next = !chromaEnabled;
              if (!next) setPickingColor(false);
              patch({ chroma_enabled: next });
            }}
            className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${
              chromaEnabled ? 'bg-white' : 'bg-[#262626]'
            }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                chromaEnabled ? 'left-[18px] bg-black' : 'left-0.5 bg-[#888888]'
              }`}
            />
          </button>
        </div>

        {chromaEnabled && (
          <div className="space-y-3 rounded-md border border-[#242424] bg-[#101010] p-2.5">
            {selectedBanner ? (
              <>
                {/* Checkerboard preview + Eyedropper */}
                <div
                  ref={previewBoxRef}
                  onClick={(e) => {
                    if (!pickingColor) return;
                    const srcEl = chromaSourceRef.current;
                    const targetEl =
                      previewBoxRef.current?.querySelector('canvas, img, video') || null;
                    if (!srcEl || !targetEl) return;
                    const rect = targetEl.getBoundingClientRect();
                    if (rect.width <= 1 || rect.height <= 1) return;
                    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                    const sampled = samplePixelColor(srcEl, nx, ny);
                    if (sampled) {
                      patch({ chroma_color: sampled });
                    }
                    setPickingColor(false);
                  }}
                  className={`relative h-28 rounded border bg-checker-dark flex items-center justify-center p-2 overflow-hidden ${
                    pickingColor
                      ? 'border-white cursor-crosshair'
                      : 'border-[#262626]'
                  }`}
                >
                  <ChromaMedia
                    src={api.mediaBanner(selectedBanner.id)}
                    mediaType={selectedBanner.media_type}
                    alt={selectedBanner.name}
                    chromaEnabled={!pickingColor}
                    chromaColor={chromaColor}
                    chromaSimilarity={chromaSimilarity}
                    chromaBlend={chromaBlend}
                    chromaDespill={chromaDespill}
                    playing={!pickingColor}
                    active={true}
                    onSourceReady={(el) => {
                      chromaSourceRef.current = el;
                    }}
                    className="max-w-full max-h-full w-auto h-auto object-contain block"
                  />
                  <span className="pointer-events-none absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/85 border border-white/20 font-mono text-[9px] text-white">
                    {pickingColor ? 'Кликните по цвету фона' : 'Без фона (предпросмотр)'}
                  </span>
                </div>

                {/* Auto-detect & Eyedropper buttons */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const srcEl = chromaSourceRef.current;
                      if (!srcEl) return;
                      const detected = detectCornerChromaColor(srcEl);
                      if (detected) {
                        patch({ chroma_enabled: true, chroma_color: detected });
                      }
                      setPickingColor(false);
                    }}
                    className="h-7 rounded border border-[#2C2C2C] hover:border-white bg-[#151515] text-[11px] text-[#D4D4D4] hover:text-white flex items-center justify-center gap-1.5 transition-colors"
                    title="Определить цвет фона автоматически по краям баннера"
                  >
                    <Scan className="w-3 h-3" strokeWidth={1.7} />
                    <span>Авто с угла</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPickingColor((p) => !p)}
                    className={`h-7 rounded border text-[11px] flex items-center justify-center gap-1.5 transition-colors ${
                      pickingColor
                        ? 'bg-white text-black border-white font-semibold'
                        : 'border-[#2C2C2C] hover:border-white bg-[#151515] text-[#D4D4D4] hover:text-white'
                    }`}
                    title="Кликнуть по превью выше и выбрать цвет фона"
                  >
                    <Pipette className="w-3 h-3" strokeWidth={1.7} />
                    <span>{pickingColor ? 'Отмена пипетки' : 'Пипетка'}</span>
                  </button>
                </div>
              </>
            ) : (
              <p className="text-[11px] text-[#7A7A7A]">
                Выберите или загрузите баннер выше для настройки хромакея.
              </p>
            )}

            {/* Color presets & picker */}
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="text-[11px] text-[#A3A3A3]">Цвет фона</span>
              <div className="flex items-center gap-1.5">
                {CHROMA_PRESETS.map((preset) => (
                  <button
                    key={preset.hex}
                    type="button"
                    onClick={() => patch({ chroma_color: preset.hex })}
                    style={{ backgroundColor: preset.hex }}
                    className={`w-4 h-4 rounded-sm border transition-transform ${
                      chromaColor === preset.hex
                        ? 'border-white ring-1 ring-white scale-110'
                        : 'border-[#525252] hover:border-[#9A9A9A]'
                    }`}
                    title={`${preset.label} (${preset.hex})`}
                  />
                ))}
                <input
                  type="color"
                  value={chromaColor}
                  onChange={(e) => patch({ chroma_color: normalizeHex(e.target.value) })}
                  className="w-5 h-4 rounded-sm bg-transparent border border-[#525252] cursor-pointer p-0 overflow-hidden [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:border-none"
                  title="Выбрать произвольный цвет"
                />
                <span className="font-mono text-[10px] text-[#B3B3B3] tabular-nums ml-0.5">
                  {chromaColor}
                </span>
              </div>
            </div>

            {/* Similarity / Blend / Despill sliders */}
            <div className="space-y-2 pt-1">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#A3A3A3]">Допуск (схожесть)</span>
                  <span className="font-mono text-white tabular-nums">
                    {Math.round(chromaSimilarity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.02}
                  max={0.65}
                  step={0.01}
                  value={chromaSimilarity}
                  onChange={(e) => patch({ chroma_similarity: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#A3A3A3]">Мягкость краёв</span>
                  <span className="font-mono text-white tabular-nums">
                    {Math.round(chromaBlend * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.0}
                  max={0.40}
                  step={0.01}
                  value={chromaBlend}
                  onChange={(e) => patch({ chroma_blend: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#A3A3A3]">Убрать ореол</span>
                  <span className="font-mono text-white tabular-nums">
                    {Math.round(chromaDespill * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.0}
                  max={1.0}
                  step={0.05}
                  value={chromaDespill}
                  onChange={(e) => patch({ chroma_despill: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Appearance Count & Scheduling */}
      <div className="space-y-3 pt-3 border-t border-[#1E1E1E]">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#7A7A7A]">
            Расписание показов
          </span>
          <div className="inline-flex bg-[#141414] border border-[#262626] rounded p-0.5">
            <button
              type="button"
              onClick={() => switchMode('auto')}
              className={`px-2 h-5 rounded-[3px] text-[10px] font-medium transition-colors ${
                banner.mode === 'auto' ? 'bg-white text-black' : 'text-[#8A8A8A] hover:text-white'
              }`}
            >
              Авто
            </button>
            <button
              type="button"
              onClick={() => switchMode('manual')}
              className={`px-2 h-5 rounded-[3px] text-[10px] font-medium transition-colors ${
                banner.mode === 'manual' ? 'bg-white text-black' : 'text-[#8A8A8A] hover:text-white'
              }`}
            >
              Вручную
            </button>
          </div>
        </div>

        {banner.mode === 'auto' ? (
          <div className="space-y-3">
            {/* Number of appearances */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#C8C8C8]">Сколько раз появится</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => patch({ appearances: Math.max(1, banner.appearances - 1) })}
                    className="w-6 h-6 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] flex items-center justify-center text-white"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="w-8 text-center font-mono text-xs font-semibold text-white tabular-nums">
                    {banner.appearances}
                  </span>
                  <button
                    type="button"
                    onClick={() => patch({ appearances: Math.min(20, banner.appearances + 1) })}
                    className="w-6 h-6 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] flex items-center justify-center text-white"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-6 gap-1">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => patch({ appearances: n })}
                    className={`h-7 rounded border font-mono text-xs transition-colors ${
                      banner.appearances === n
                        ? 'bg-white text-black border-white font-semibold'
                        : 'bg-[#121212] text-[#A3A3A3] border-[#262626] hover:border-[#4A4A4A] hover:text-white'
                    }`}
                  >
                    {n}×
                  </button>
                ))}
              </div>
            </div>

            {/* Duration per appearance */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#A3A3A3]">Длительность показа</span>
                <span className="font-mono text-[11px] text-white tabular-nums">
                  {banner.duration.toFixed(1)}с
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={15}
                step={0.5}
                value={banner.duration}
                onChange={(e) => patch({ duration: Number(e.target.value) })}
                className="w-full"
              />
            </div>

            {/* Start / End padding */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-[#8A8A8A]">Отступ в начале (с)</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={banner.pad_start}
                  onChange={(e) => patch({ pad_start: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#8A8A8A]">Отступ в конце (с)</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={banner.pad_end}
                  onChange={(e) => patch({ pad_end: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums"
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {banner.manual_intervals.map((iv, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <span className="font-mono text-[10px] text-[#6E6E6E] w-5">#{idx + 1}</span>
                <input
                  type="number"
                  step={0.5}
                  min={0}
                  max={clipDuration}
                  value={iv.start}
                  onChange={(e) => {
                    const next = [...banner.manual_intervals];
                    next[idx] = { ...iv, start: Math.max(0, Number(e.target.value) || 0) };
                    patch({ manual_intervals: next });
                  }}
                  className="w-20 h-7 px-2 rounded bg-[#141414] border border-[#262626] font-mono text-xs text-white tabular-nums"
                />
                <span className="text-[#555555]">–</span>
                <input
                  type="number"
                  step={0.5}
                  min={0}
                  max={clipDuration}
                  value={iv.end}
                  onChange={(e) => {
                    const next = [...banner.manual_intervals];
                    next[idx] = { ...iv, end: Math.max(0, Number(e.target.value) || 0) };
                    patch({ manual_intervals: next });
                  }}
                  className="w-20 h-7 px-2 rounded bg-[#141414] border border-[#262626] font-mono text-xs text-white tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => onJumpTo(clipStart + iv.start + 0.05)}
                  className="px-1.5 h-7 rounded border border-[#262626] hover:border-white font-mono text-[10px] text-[#CCCCCC]"
                  title="Перейти к этому показу"
                >
                  ▶
                </button>
                <button
                  type="button"
                  onClick={() =>
                    patch({
                      manual_intervals: banner.manual_intervals.filter((_, i) => i !== idx),
                    })
                  }
                  className="p-1 text-[#666666] hover:text-white"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={addManualInterval}
              className="w-full h-7 rounded border border-dashed border-[#343434] hover:border-white text-xs text-[#BFBFBF] hover:text-white flex items-center justify-center gap-1"
            >
              <Plus className="w-3 h-3" /> Добавить интервал
            </button>
          </div>
        )}

        {/* Computed Schedule Preview Chips */}
        {intervals.length > 0 && (
          <div className="space-y-1.5 pt-1">
            <span className="text-[10px] font-mono text-[#6E6E6E]">
              Тайминги показов (клик — перейти):
            </span>
            <div className="flex flex-wrap gap-1.5">
              {intervals.map((iv, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() =>
                    onJumpTo(
                      clipStart + iv.start + Math.min(banner.fade_duration + 0.1, (iv.end - iv.start) / 2),
                    )
                  }
                  className="px-2 py-1 rounded border border-[#2A2A2A] hover:border-white bg-[#131313] font-mono text-[10px] text-[#D4D4D4] hover:text-white tabular-nums transition-colors"
                >
                  #{idx + 1} {formatTimecode(iv.start)}–{formatTimecode(iv.end)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Animation, Position, Size, Opacity */}
      <div className="space-y-3 pt-3 border-t border-[#1E1E1E]">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#7A7A7A] block">
          Положение и анимация
        </span>

        {/* Animation selector */}
        <div className="grid grid-cols-4 gap-1">
          {ANIMATION_OPTS.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => patch({ animation: a.id })}
              className={`h-7 rounded border text-[11px] transition-colors ${
                banner.animation === a.id
                  ? 'bg-white text-black border-white font-medium'
                  : 'bg-[#121212] text-[#969696] border-[#262626] hover:border-[#4A4A4A] hover:text-white'
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>

        {/* Quick positions */}
        <div className="flex flex-wrap gap-1">
          {QUICK_POSITIONS.map((qp) => (
            <button
              key={qp.label}
              type="button"
              onClick={() => patch({ x: qp.x, y: qp.y })}
              className="px-2 h-6 rounded border border-[#262626] hover:border-white bg-[#121212] text-[10px] text-[#BDBDBD] hover:text-white transition-colors"
            >
              {qp.label}
            </button>
          ))}
        </div>

        {/* Sliders */}
        <div className="space-y-2.5">
          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#A3A3A3]">Размер (ширина)</span>
              <span className="font-mono text-[11px] text-white tabular-nums">
                {Math.round(banner.width * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.12}
              max={1.0}
              step={0.01}
              value={banner.width}
              onChange={(e) => patch({ width: Number(e.target.value) })}
              className="w-full"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#A3A3A3]">Прозрачность</span>
              <span className="font-mono text-[11px] text-white tabular-nums">
                {Math.round(banner.opacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.15}
              max={1.0}
              step={0.05}
              value={banner.opacity}
              onChange={(e) => patch({ opacity: Number(e.target.value) })}
              className="w-full"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#8A8A8A]">X</span>
                <span className="font-mono text-white tabular-nums">{Math.round(banner.x * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.95}
                step={0.01}
                value={banner.x}
                onChange={(e) => patch({ x: Number(e.target.value) })}
                className="w-full"
              />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#8A8A8A]">Y</span>
                <span className="font-mono text-white tabular-nums">{Math.round(banner.y * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.95}
                step={0.01}
                value={banner.y}
                onChange={(e) => patch({ y: Number(e.target.value) })}
                className="w-full"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
