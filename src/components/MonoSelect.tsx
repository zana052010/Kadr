import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

interface MonoSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  title?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export const MonoSelect: React.FC<MonoSelectProps> = ({
  value,
  options,
  onChange,
  title,
  size = 'md',
  className = 'w-full',
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) || options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const heightCls = size === 'sm' ? 'h-8 px-2.5' : 'h-9 px-3';

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        title={title}
        onClick={() => setOpen((v) => !v)}
        className={`w-full ${heightCls} rounded-md bg-[#141414] border transition-colors flex items-center justify-between gap-2 text-left text-xs text-white ${
          open ? 'border-white' : 'border-[#282828] hover:border-[#424242]'
        }`}
      >
        <span className="truncate">{selected?.label ?? value}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#8A8A8A] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-white' : ''
          }`}
          strokeWidth={1.7}
        />
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 rounded-md border border-[#323232] bg-[#111111] shadow-[0_14px_36px_rgba(0,0,0,0.85)] py-1 max-h-60 overflow-y-auto">
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                  active
                    ? 'bg-white text-black font-medium'
                    : 'text-[#D4D4D4] hover:bg-[#1E1E1E] hover:text-white'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {active && <Check className="w-3 h-3 shrink-0" strokeWidth={2.5} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
