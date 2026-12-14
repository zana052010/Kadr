import React from 'react';
import {
  ArrowLeft,
  Download,
  FolderArchive,
  KeyRound,
  Scissors,
  Send,
  Sparkles,
} from 'lucide-react';
import { AiSettingsPublic, AspectMode, EngineCapabilities, ProjectDetail } from '../types/studio';
import { formatTimecode } from '../lib/format';

interface TopBarProps {
  project: ProjectDetail | null;
  activeAspect: AspectMode | null;
  selectedClipCount: number;
  capabilities: EngineCapabilities | null;
  aiSettings: AiSettingsPublic;
  bannerCount: number;
  tiktokAccountCount: number;
  tiktokActiveCount: number;
  onBackToProjects: () => void;
  onOpenLibrary: () => void;
  onOpenAiSettings: () => void;
  onOpenTikTok: () => void;
  onChangeAspect: (mode: AspectMode) => void;
  onOpenReclip: () => void;
  onExportActive: () => void;
  onExportSelected: () => void;
  busy: boolean;
}

const ASPECT_OPTIONS: { id: AspectMode; label: string }[] = [
  { id: 'original', label: 'Исходный' },
  { id: '9:16_crop', label: '9:16 Кроп' },
  { id: '9:16_split', label: '9:16 Стрим' },
  { id: '9:16_blur', label: '9:16 Фон' },
  { id: '1:1_crop', label: '1:1' },
];

export const TopBar: React.FC<TopBarProps> = ({
  project,
  activeAspect,
  selectedClipCount,
  capabilities,
  aiSettings,
  bannerCount,
  tiktokAccountCount,
  tiktokActiveCount,
  onBackToProjects,
  onOpenLibrary,
  onOpenAiSettings,
  onOpenTikTok,
  onChangeAspect,
  onOpenReclip,
  onExportActive,
  onExportSelected,
  busy,
}) => {
  return (
    <header className="h-12 shrink-0 border-b border-[#242424] bg-[#0B0B0B] px-4 flex items-center justify-between gap-4 select-none">
      {/* Left: Brand or Back + Project Info */}
      <div className="flex items-center gap-3 min-w-0">
        {project ? (
          <>
            <button
              onClick={onBackToProjects}
              className="h-7 px-2.5 rounded border border-[#2A2A2A] bg-[#121212] hover:bg-[#1C1C1C] hover:border-[#404040] text-[#D4D4D4] hover:text-white flex items-center gap-1.5 text-xs transition-colors"
              title="Вернуться к списку проектов"
            >
              <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>Проекты</span>
            </button>
            <div className="h-4 w-px bg-[#242424]" />
            <div className="min-w-0 flex items-center gap-2.5">
              <span className="font-medium text-white truncate max-w-[180px] xl:max-w-[260px]" title={project.title}>
                {project.title}
              </span>
              <span className="hidden xl:inline font-mono text-[11px] text-[#8A8A8A] tabular-nums shrink-0">
                {project.width}×{project.height} · {formatTimecode(project.duration)}
              </span>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 bg-white text-black flex items-center justify-center rounded-[4px] font-mono text-xs font-bold tracking-tighter">
                K
              </div>
              <span className="font-semibold tracking-[0.18em] text-[13px] text-white">KADR</span>
            </div>
            <span className="text-[11px] text-[#8A8A8A] hidden sm:inline whitespace-nowrap">
              Локальная видеостудия
            </span>
          </div>
        )}
      </div>

      {/* Center: Aspect Ratio Switcher when inside editor */}
      {project && activeAspect && (
        <div className="flex items-center gap-0.5 bg-[#121212] border border-[#242424] p-0.5 rounded-md shrink-0">
          {ASPECT_OPTIONS.map((opt) => {
            const active = activeAspect === opt.id;
            return (
              <button
                key={opt.id}
                onClick={() => onChangeAspect(opt.id)}
                className={`h-7 px-2 rounded-[4px] text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-white text-black'
                    : 'text-[#969696] hover:text-white hover:bg-[#1B1B1B]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Right: Actions / Engine Status */}
      <div className="flex items-center gap-2 shrink-0">
        {!project && capabilities && (
          <div
            className="hidden md:flex items-center gap-2 px-2.5 h-7 rounded border border-[#242424] bg-[#101010] font-mono text-[11px] text-[#9A9A9A] whitespace-nowrap shrink-0"
            title="Статус локального движка"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-white shrink-0" />
            <span>
              {capabilities.nvenc ? 'NVENC GPU' : 'CPU x264'} · Whisper {capabilities.whisper_device.toUpperCase()}
            </span>
          </div>
        )}

        <button
          onClick={onOpenTikTok}
          className="h-7 px-2.5 rounded border border-[#2A2A2A] bg-[#121212] hover:bg-[#1C1C1C] hover:border-[#404040] text-[#D4D4D4] hover:text-white flex items-center gap-1.5 text-xs whitespace-nowrap shrink-0 transition-colors"
          title={
            tiktokAccountCount > 0
              ? `TikTok: подключено аккаунтов ${tiktokAccountCount}, в очереди ${tiktokActiveCount}`
              : 'Настроить автопубликацию в TikTok'
          }
        >
          <Send className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>TikTok</span>
          {tiktokActiveCount > 0 ? (
            <span className="font-mono text-[10px] px-1 rounded bg-white text-black font-semibold">
              {tiktokActiveCount}
            </span>
          ) : (
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                tiktokAccountCount > 0 ? 'bg-white' : 'bg-[#444444]'
              }`}
            />
          )}
        </button>

        <button
          onClick={onOpenAiSettings}
          className="h-7 px-2.5 rounded border border-[#2A2A2A] bg-[#121212] hover:bg-[#1C1C1C] hover:border-[#404040] text-[#D4D4D4] hover:text-white flex items-center gap-1.5 text-xs whitespace-nowrap shrink-0 transition-colors"
          title={
            aiSettings.has_api_key
              ? `ИИ API настроен (${aiSettings.model})`
              : 'Настроить API-ключ нейросети'
          }
        >
          <KeyRound className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>API</span>
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              aiSettings.has_api_key ? 'bg-white' : 'bg-[#444444]'
            }`}
          />
        </button>

        <button
          onClick={onOpenLibrary}
          className="h-7 px-2.5 rounded border border-[#2A2A2A] bg-[#121212] hover:bg-[#1C1C1C] hover:border-[#404040] text-[#D4D4D4] hover:text-white flex items-center gap-1.5 text-xs whitespace-nowrap shrink-0 transition-colors"
        >
          <FolderArchive className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>Библиотека</span>
          <span className="font-mono text-[10px] text-[#8A8A8A]">{bannerCount}</span>
        </button>

        {project && (
          <>
            <button
              onClick={onOpenReclip}
              disabled={busy}
              className="h-7 px-2.5 rounded border border-[#2A2A2A] bg-[#121212] hover:bg-[#1C1C1C] hover:border-[#404040] text-[#D4D4D4] hover:text-white flex items-center gap-1.5 text-xs whitespace-nowrap shrink-0 transition-colors disabled:opacity-40"
              title="Заново найти лучшие моменты с другими настройками длины"
            >
              <Scissors className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              <span className="hidden lg:inline">Перенарезать</span>
            </button>

            <button
              onClick={onExportActive}
              disabled={busy}
              className="h-7 px-2.5 rounded border border-[#383838] bg-[#151515] hover:bg-[#222222] text-white flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
              <span>Экспорт клипа</span>
            </button>

            <button
              onClick={onExportSelected}
              disabled={busy || selectedClipCount === 0}
              className="h-7 px-3 rounded bg-white hover:bg-[#E4E4E4] text-black flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-40"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
              <span>Экспорт ({selectedClipCount})</span>
            </button>
          </>
        )}
      </div>
    </header>
  );
};
