import React, { useRef, useState } from 'react';
import { Film, Image as ImageIcon, Plus, Trash2, Type, X } from 'lucide-react';
import { BannerAsset, SubtitlePreset } from '../types/studio';
import { api } from '../lib/api';
import { formatBytes } from '../lib/format';

interface LibraryModalProps {
  open: boolean;
  banners: BannerAsset[];
  presets: SubtitlePreset[];
  onClose: () => void;
  onUploadBanner: (file: File) => Promise<void>;
  onDeleteBanner: (id: string) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
}

export const LibraryModal: React.FC<LibraryModalProps> = ({
  open,
  banners,
  presets,
  onClose,
  onUploadBanner,
  onDeleteBanner,
  onDeletePreset,
}) => {
  const [tab, setTab] = useState<'banners' | 'presets'>('banners');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      await onUploadBanner(file);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-2xl max-h-[82vh] rounded-lg border border-[#2C2C2C] bg-[#0D0D0D] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="h-12 px-4 border-b border-[#222222] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white">
              Библиотека
            </span>
            <div className="flex items-center bg-[#151515] border border-[#242424] rounded p-0.5">
              <button
                onClick={() => setTab('banners')}
                className={`px-2.5 h-6 rounded-[3px] text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
                  tab === 'banners' ? 'bg-white text-black' : 'text-[#969696] hover:text-white'
                }`}
              >
                <ImageIcon className="w-3 h-3" strokeWidth={1.6} />
                Баннеры ({banners.length})
              </button>
              <button
                onClick={() => setTab('presets')}
                className={`px-2.5 h-6 rounded-[3px] text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
                  tab === 'presets' ? 'bg-white text-black' : 'text-[#969696] hover:text-white'
                }`}
              >
                <Type className="w-3 h-3" strokeWidth={1.6} />
                Пресеты субтитров ({presets.length})
              </button>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 rounded hover:bg-[#1E1E1E] text-[#969696] hover:text-white flex items-center justify-center"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {tab === 'banners' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-xs text-[#8A8A8A]">
                  Сохранённые рекламные баннеры (PNG с прозрачностью, JPG, GIF, MP4/WebM)
                </p>
                <button
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                  className="h-8 px-3 rounded bg-white hover:bg-[#E4E4E4] text-black text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>{uploading ? 'Загрузка…' : 'Добавить баннер'}</span>
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.mov"
                  className="hidden"
                  onChange={(e) => {
                    handleFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </div>

              {banners.length === 0 ? (
                <div className="rounded-md border border-dashed border-[#2A2A2A] py-12 text-center">
                  <ImageIcon className="w-6 h-6 text-[#444444] mx-auto mb-2" strokeWidth={1.4} />
                  <p className="text-xs text-[#969696]">Баннеры ещё не загружены</p>
                  <p className="text-[11px] text-[#5E5E5E] mt-0.5">
                    Добавьте один раз и используйте в любых проектах
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {banners.map((b) => (
                    <div
                      key={b.id}
                      className="group rounded-md border border-[#242424] bg-[#121212] overflow-hidden flex flex-col"
                    >
                      <div className="h-28 bg-checker-dark flex items-center justify-center p-2 relative overflow-hidden">
                        {b.media_type === 'video' ? (
                          <video
                            src={api.mediaBanner(b.id)}
                            crossOrigin="anonymous"
                            muted
                            loop
                            autoPlay
                            playsInline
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
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 font-mono text-[9px] uppercase text-[#CCCCCC]">
                          {b.media_type === 'video' ? (
                            <span className="inline-flex items-center gap-1">
                              <Film className="w-2.5 h-2.5" /> video
                            </span>
                          ) : (
                            b.media_type
                          )}
                        </span>
                      </div>
                      <div className="p-2.5 flex items-center justify-between gap-2 border-t border-[#1E1E1E]">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-white truncate">{b.name}</p>
                          <p className="font-mono text-[10px] text-[#6E6E6E]">
                            {b.width}×{b.height} · {formatBytes(b.file_size)}
                          </p>
                        </div>
                        <button
                          onClick={() => onDeleteBanner(b.id)}
                          className="p-1.5 rounded text-[#666666] hover:text-white hover:bg-[#262626] transition-colors shrink-0"
                          title="Удалить баннер"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {presets.map((p) => (
                <div
                  key={p.id}
                  className="rounded-md border border-[#242424] bg-[#121212] px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-white">{p.name}</span>
                      {p.builtin && (
                        <span className="px-1.5 py-0.5 rounded border border-[#2C2C2C] font-mono text-[9px] uppercase text-[#737373]">
                          встроенный
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-[10px] text-[#737373] mt-0.5">
                      {p.style.font_family} · {p.style.font_size}px · {p.style.words_per_line} сл/стр
                    </p>
                  </div>

                  {/* Mini live sample */}
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="px-3 py-1.5 rounded bg-[#080808] border border-[#222222] text-xs font-bold tracking-tight">
                      <span style={{ color: p.style.text_color }}>
                        {p.style.uppercase ? 'ТЕКСТ ' : 'Текст '}
                      </span>
                      <span style={{ color: p.style.highlight_color }}>
                        {p.style.uppercase ? 'АКЦЕНТ' : 'акцент'}
                      </span>
                    </div>
                    {!p.builtin && (
                      <button
                        onClick={() => onDeletePreset(p.id)}
                        className="p-1.5 rounded text-[#666666] hover:text-white hover:bg-[#262626]"
                        title="Удалить пресет"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
