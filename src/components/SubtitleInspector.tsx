import React, { useMemo, useState } from 'react';
import { BookmarkPlus, Check, Copy, Trash2 } from 'lucide-react';
import { SubtitlePreset, SubtitleStyle, WordToken } from '../types/studio';
import { groupWordsForDisplay } from '../lib/schedule';
import { formatTimecode } from '../lib/format';
import { MonoSelect } from './MonoSelect';

interface SubtitleInspectorProps {
  style: SubtitleStyle;
  words: WordToken[];
  clipStart: number;
  clipEnd: number;
  currentTime: number;
  fonts: string[];
  presets: SubtitlePreset[];
  onChangeStyle: (next: SubtitleStyle) => void;
  onChangeWords: (nextWords: WordToken[]) => void;
  onSavePreset: (name: string, style: SubtitleStyle) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onApplyToAll: () => void;
  onJumpTo: (absSec: number) => void;
}

const SWATCHES = ['#FFFFFF', '#A3A3A3', '#000000', '#FACC15', '#EF4444', '#4ADE80'];

export const SubtitleInspector: React.FC<SubtitleInspectorProps> = ({
  style,
  words,
  clipStart,
  clipEnd,
  currentTime,
  fonts,
  presets,
  onChangeStyle,
  onChangeWords,
  onSavePreset,
  onDeletePreset,
  onApplyToAll,
  onJumpTo,
}) => {
  const [subTab, setSubTab] = useState<'style' | 'text'>('style');
  const [presetName, setPresetName] = useState('');
  const [showPresetForm, setShowPresetForm] = useState(false);
  const [appliedToast, setAppliedToast] = useState(false);

  const patch = (p: Partial<SubtitleStyle>) => onChangeStyle({ ...style, ...p });

  const groups = useMemo(
    () => groupWordsForDisplay(words, clipStart, clipEnd, style.words_per_line),
    [words, clipStart, clipEnd, style.words_per_line],
  );

  const handleApplyAll = () => {
    onApplyToAll();
    setAppliedToast(true);
    setTimeout(() => setAppliedToast(false), 1800);
  };

  const handleSavePresetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetName.trim()) return;
    await onSavePreset(presetName.trim(), style);
    setPresetName('');
    setShowPresetForm(false);
  };

  const handleEditGroupText = (groupWords: WordToken[], newLineText: string) => {
    const newTokens = newLineText.trim().split(/\s+/).filter(Boolean);
    const idSet = new Set(groupWords.map((w) => w.id));
    const firstIdx = words.findIndex((w) => idSet.has(w.id));
    if (firstIdx === -1) return;

    const gStart = groupWords[0].start;
    const gEnd = groupWords[groupWords.length - 1].end;
    const gSpan = Math.max(0.1, gEnd - gStart);

    let replacement: WordToken[] = [];
    if (newTokens.length === groupWords.length) {
      replacement = groupWords.map((w, i) => ({ ...w, text: newTokens[i] }));
    } else if (newTokens.length > 0) {
      const step = gSpan / newTokens.length;
      replacement = newTokens.map((txt, i) => ({
        id: groupWords[i]?.id || `ed_${Date.now()}_${i}`,
        text: txt,
        start: Number((gStart + i * step).toFixed(3)),
        end: Number((gStart + (i + 1) * step).toFixed(3)),
        confidence: 1,
      }));
    }

    const before = words.slice(0, firstIdx).filter((w) => !idSet.has(w.id));
    const after = words.slice(firstIdx).filter((w) => !idSet.has(w.id));
    onChangeWords([...before, ...replacement, ...after]);
  };

  return (
    <div className="p-3.5 space-y-4">
      {/* Enable toggle + Apply to all */}
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#1E1E1E]">
        <label className="flex items-center gap-2.5 cursor-pointer">
          <button
            type="button"
            onClick={() => patch({ enabled: !style.enabled })}
            className={`w-9 h-5 rounded-full transition-colors relative ${
              style.enabled ? 'bg-white' : 'bg-[#262626]'
            }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                style.enabled ? 'left-[18px] bg-black' : 'left-0.5 bg-[#888888]'
              }`}
            />
          </button>
          <span className="text-xs font-medium text-white">Субтитры</span>
        </label>

        <button
          type="button"
          onClick={handleApplyAll}
          className="h-7 px-2.5 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] text-[11px] text-[#D4D4D4] hover:text-white flex items-center gap-1 transition-colors"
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

      {/* Sub-mode switch: Style vs Text Editor */}
      <div className="grid grid-cols-2 bg-[#121212] border border-[#242424] rounded p-0.5">
        <button
          type="button"
          onClick={() => setSubTab('style')}
          className={`h-7 rounded-[3px] text-xs font-medium transition-colors ${
            subTab === 'style' ? 'bg-white text-black' : 'text-[#969696] hover:text-white'
          }`}
        >
          Стиль и пресеты
        </button>
        <button
          type="button"
          onClick={() => setSubTab('text')}
          className={`h-7 rounded-[3px] text-xs font-medium transition-colors ${
            subTab === 'text' ? 'bg-white text-black' : 'text-[#969696] hover:text-white'
          }`}
        >
          Текст ({groups.length})
        </button>
      </div>

      {subTab === 'style' ? (
        <div className="space-y-4">
          {/* Presets */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#7A7A7A]">
                Пресеты
              </span>
              <button
                type="button"
                onClick={() => setShowPresetForm((v) => !v)}
                className="text-[11px] text-[#BDBDBD] hover:text-white flex items-center gap-1"
              >
                <BookmarkPlus className="w-3 h-3" strokeWidth={1.6} />
                <span>Сохранить текущий</span>
              </button>
            </div>

            {showPresetForm && (
              <form onSubmit={handleSavePresetSubmit} className="flex gap-1.5">
                <input
                  type="text"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder="Название пресета…"
                  className="flex-1 h-7 px-2.5 rounded bg-[#141414] border border-[#2E2E2E] focus:border-white focus:outline-none text-xs text-white"
                  autoFocus
                />
                <button
                  type="submit"
                  className="h-7 px-2.5 rounded bg-white text-black text-xs font-semibold"
                >
                  ОК
                </button>
              </form>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              {presets.map((p) => (
                <div
                  key={p.id}
                  onClick={() => onChangeStyle({ ...p.style, enabled: style.enabled })}
                  className="group rounded border border-[#242424] hover:border-white bg-[#121212] px-2.5 py-2 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-medium text-white truncate">{p.name}</span>
                    {!p.builtin && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeletePreset(p.id);
                        }}
                        className="text-[#555555] hover:text-white opacity-0 group-hover:opacity-100"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div className="mt-1 text-[10px] font-bold tracking-tight truncate">
                    <span style={{ color: p.style.text_color }}>
                      {p.style.uppercase ? 'СЛОВО ' : 'Слово '}
                    </span>
                    <span style={{ color: p.style.highlight_color }}>
                      {p.style.uppercase ? 'АКТИВ' : 'актив'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Font & Size */}
          <div className="space-y-3 pt-3 border-t border-[#1E1E1E]">
            <div className="space-y-1">
              <label className="text-[11px] text-[#8A8A8A]">Шрифт</label>
              <MonoSelect
                size="sm"
                value={style.font_family}
                options={Array.from(new Set([style.font_family, ...fonts])).map((f) => ({
                  value: f,
                  label: f,
                }))}
                onChange={(v) => patch({ font_family: v })}
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-[#A3A3A3]">Размер шрифта</span>
                <span className="font-mono text-[11px] text-white tabular-nums">{style.font_size}px</span>
              </div>
              <input
                type="range"
                min={26}
                max={96}
                step={2}
                value={style.font_size}
                onChange={(e) => patch({ font_size: Number(e.target.value) })}
                className="w-full"
              />
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] text-[#8A8A8A] block">Слов в группе (строке)</span>
              <div className="grid grid-cols-5 gap-1">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => patch({ words_per_line: n })}
                    className={`h-7 rounded border font-mono text-xs transition-colors ${
                      style.words_per_line === n
                        ? 'bg-white text-black border-white font-semibold'
                        : 'bg-[#121212] text-[#A3A3A3] border-[#262626] hover:border-[#4A4A4A]'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            {/* Quick style toggles */}
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { label: 'Жирный', active: style.bold, onClick: () => patch({ bold: !style.bold }) },
                { label: 'ЗАГЛАВ.', active: style.uppercase, onClick: () => patch({ uppercase: !style.uppercase }) },
                { label: 'Плашка', active: style.box_enabled, onClick: () => patch({ box_enabled: !style.box_enabled }) },
              ].map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={t.onClick}
                  className={`h-7 rounded border text-[11px] font-medium transition-colors ${
                    t.active
                      ? 'bg-white text-black border-white'
                      : 'bg-[#121212] text-[#969696] border-[#262626] hover:border-[#4A4A4A] hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Colors */}
          <div className="space-y-3 pt-3 border-t border-[#1E1E1E]">
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#7A7A7A] block">
              Цвета субтитров в видео
            </span>

            {[
              { label: 'Основной текст', key: 'text_color' as const, value: style.text_color },
              { label: 'Активное слово', key: 'highlight_color' as const, value: style.highlight_color },
              {
                label: style.box_enabled ? 'Цвет плашки' : 'Цвет обводки',
                key: (style.box_enabled ? 'box_color' : 'outline_color') as 'box_color' | 'outline_color',
                value: style.box_enabled ? style.box_color : style.outline_color,
              },
            ].map((item) => (
              <div key={item.key} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#A3A3A3]">{item.label}</span>
                  <div className="flex items-center gap-1.5">
                    {SWATCHES.map((sw) => (
                      <button
                        key={sw}
                        type="button"
                        onClick={() => patch({ [item.key]: sw })}
                        style={{ backgroundColor: sw }}
                        className={`w-4 h-4 rounded-sm border transition-transform ${
                          item.value.toUpperCase() === sw
                            ? 'border-white ring-1 ring-white scale-110'
                            : 'border-[#525252] hover:border-[#8A8A8A]'
                        }`}
                        title={sw}
                      />
                    ))}
                    <input
                      type="color"
                      value={item.value}
                      onChange={(e) => patch({ [item.key]: e.target.value })}
                      className="w-5 h-4 rounded-sm bg-transparent border border-[#525252] cursor-pointer p-0 overflow-hidden [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:border-none"
                    />
                  </div>
                </div>
              </div>
            ))}

            {style.box_enabled ? (
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#A3A3A3]">Плотность плашки</span>
                  <span className="font-mono text-[11px] text-white tabular-nums">
                    {Math.round(style.box_opacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.05}
                  value={style.box_opacity}
                  onChange={(e) => patch({ box_opacity: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
            ) : (
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#A3A3A3]">Толщина обводки</span>
                  <span className="font-mono text-[11px] text-white tabular-nums">
                    {style.outline_width.toFixed(1)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={10}
                  step={0.5}
                  value={style.outline_width}
                  onChange={(e) => patch({ outline_width: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
            )}

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-[#A3A3A3]">Позиция по вертикали (Y)</span>
                <span className="font-mono text-[11px] text-white tabular-nums">
                  {Math.round(style.y * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.12}
                max={0.92}
                step={0.01}
                value={style.y}
                onChange={(e) => patch({ y: Number(e.target.value) })}
                className="w-full"
              />
            </div>
          </div>
        </div>
      ) : (
        /* Fast Inline Text Typo Editor */
        <div className="space-y-2">
          <p className="text-[11px] text-[#7A7A7A]">
            Кликните по строке, чтобы поправить опечатки распознавания. Тайминги сохраняются автоматически.
          </p>

          {groups.length === 0 ? (
            <div className="rounded border border-[#222222] bg-[#101010] p-6 text-center text-xs text-[#6E6E6E]">
              В этом отрезке нет распознанных слов
            </div>
          ) : (
            <div className="space-y-1.5">
              {groups.map((grp) => {
                const isActive = currentTime >= grp.start - 0.04 && currentTime <= grp.end + 0.06;
                const lineVal = grp.words.map((w) => w.text).join(' ');
                return (
                  <GroupTextRow
                    key={grp.id + '_' + grp.words.length}
                    timeLabel={formatTimecode(Math.max(0, grp.start - clipStart), true)}
                    initialText={lineVal}
                    active={isActive}
                    onJump={() => onJumpTo(grp.start + 0.02)}
                    onCommit={(val) => handleEditGroupText(grp.words, val)}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface GroupTextRowProps {
  timeLabel: string;
  initialText: string;
  active: boolean;
  onJump: () => void;
  onCommit: (val: string) => void;
}

const GroupTextRow: React.FC<GroupTextRowProps> = ({
  timeLabel,
  initialText,
  active,
  onJump,
  onCommit,
}) => {
  const [val, setVal] = useState(initialText);

  React.useEffect(() => {
    setVal(initialText);
  }, [initialText]);

  return (
    <div
      className={`rounded border px-2 py-1.5 flex items-center gap-2 transition-colors ${
        active ? 'border-white bg-[#171717]' : 'border-[#202020] bg-[#101010]'
      }`}
    >
      <button
        type="button"
        onClick={onJump}
        className="font-mono text-[10px] text-[#8A8A8A] hover:text-white tabular-nums shrink-0"
        title="Перейти к этой фразе"
      >
        {timeLabel}
      </button>
      <input
        type="text"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => {
          if (val !== initialText) onCommit(val);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            (e.target as HTMLInputElement).blur();
          }
        }}
        className="flex-1 min-w-0 bg-transparent text-xs text-white focus:outline-none"
      />
    </div>
  );
};
