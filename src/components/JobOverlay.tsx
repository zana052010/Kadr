import React, { useState } from 'react';
import { AlertTriangle, Check, FolderOpen, Loader2, Square, X } from 'lucide-react';
import { JobState } from '../types/studio';
import { formatBytes } from '../lib/format';

interface JobOverlayProps {
  job: JobState | null;
  onCancel: (jobId: string) => Promise<void>;
  onDismiss: () => void;
  onOpenFolder: (targetPath: string) => void;
}

const KIND_LABELS: Record<JobState['kind'], string> = {
  import_url: 'Загрузка и анализ видео',
  import_file: 'Анализ локального видео',
  reclip: 'Перенарезка клипов',
  export: 'Экспорт видео',
  vision: 'Компьютерное зрение и трекинг',
};

export const JobOverlay: React.FC<JobOverlayProps> = ({
  job,
  onCancel,
  onDismiss,
  onOpenFolder,
}) => {
  const [cancelling, setCancelling] = useState(false);

  React.useEffect(() => {
    setCancelling(false);
  }, [job?.id, job?.status]);

  if (!job) return null;

  const isRunning = job.status === 'queued' || job.status === 'running';
  const isDone = job.status === 'completed';
  const isFailed = job.status === 'failed';
  const isCancelled = job.status === 'cancelled';
  const outputs = job.result?.outputs || [];

  const handleAbort = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await onCancel(job.id);
    } catch {
      setCancelling(false);
    }
  };

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[410px] max-w-[calc(100vw-2rem)] rounded-lg border border-[#343434] bg-[#0E0E0E] shadow-2xl overflow-hidden">
      <div className="px-4 py-3 flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 shrink-0">
            {isRunning && <Loader2 className="w-4 h-4 text-white animate-spin" strokeWidth={1.8} />}
            {isDone && (
              <div className="w-4 h-4 rounded-full bg-white text-black flex items-center justify-center">
                <Check className="w-3 h-3" strokeWidth={2.5} />
              </div>
            )}
            {isCancelled && (
              <div className="w-4 h-4 rounded border border-[#737373] text-[#CCCCCC] flex items-center justify-center">
                <Square className="w-2 h-2 fill-current" />
              </div>
            )}
            {isFailed && <AlertTriangle className="w-4 h-4 text-white" strokeWidth={1.8} />}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-white">{KIND_LABELS[job.kind]}</span>
              {isRunning && (
                <span className="font-mono text-[11px] text-[#A3A3A3] tabular-nums">
                  {Math.round(job.progress)}%
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#969696] mt-0.5 break-words">{job.message}</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isRunning ? (
            <button
              type="button"
              disabled={cancelling}
              onClick={handleAbort}
              className="h-7 px-2.5 rounded border border-[#444444] hover:border-white bg-[#171717] hover:bg-white text-white hover:text-black text-[11px] font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
              title="Остановить текущую операцию"
            >
              <Square className="w-2.5 h-2.5 fill-current shrink-0" />
              <span>{cancelling ? 'Отмена…' : 'Прервать'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onDismiss}
              className="p-1 rounded text-[#737373] hover:text-white hover:bg-[#1E1E1E]"
              title="Закрыть"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.6} />
            </button>
          )}
        </div>
      </div>

      {/* Monochrome hairline progress track */}
      {isRunning && (
        <div className="h-[3px] w-full bg-[#1E1E1E]">
          <div
            className="h-full bg-white transition-all duration-200 ease-out"
            style={{ width: `${Math.max(4, Math.min(100, job.progress))}%` }}
          />
        </div>
      )}

      {/* Exported files quick links (shown on completed OR partial cancelled batch) */}
      {(isDone || isCancelled) && outputs.length > 0 && (
        <div className="border-t border-[#1E1E1E] bg-[#0A0A0A] px-4 py-2.5 space-y-2 max-h-48 overflow-y-auto">
          {outputs.map((o) => (
            <div key={o.path} className="flex items-center justify-between gap-2 text-[11px]">
              <div className="min-w-0">
                <p className="text-[#E5E5E5] truncate">{o.filename}</p>
                <p className="font-mono text-[10px] text-[#666666]">{formatBytes(o.size)}</p>
              </div>
              <button
                onClick={() => onOpenFolder(o.path)}
                className="h-6 px-2 rounded border border-[#2C2C2C] hover:border-white text-[#CCCCCC] hover:text-white flex items-center gap-1 shrink-0 transition-colors"
                title={o.path}
              >
                <FolderOpen className="w-3 h-3" strokeWidth={1.5} />
                <span>Открыть</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Error detail */}
      {isFailed && job.error && (
        <div className="border-t border-[#2A2A2A] bg-[#141414] px-4 py-2 text-[11px] font-mono text-[#CCCCCC] max-h-28 overflow-y-auto whitespace-pre-wrap">
          {job.error}
        </div>
      )}
    </div>
  );
};
