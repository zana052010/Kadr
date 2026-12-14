import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AiModelInfo, AiModelsResponse, AiSettingsPublic } from '../types/studio';

interface AiSettingsPayload {
  provider_preset: string;
  base_url: string;
  api_key?: string;
  clear_api_key?: boolean;
  model: string;
  temperature: number;
}

interface AiSettingsModalProps {
  open: boolean;
  settings: AiSettingsPublic;
  onClose: () => void;
  onSave: (payload: AiSettingsPayload) => Promise<AiSettingsPublic>;
  onTest: (
    payload: AiSettingsPayload,
  ) => Promise<{ ok: boolean; latency_ms?: number; model?: string; reply?: string; error?: string }>;
  onFetchModels: (
    payload: AiSettingsPayload & { force_refresh?: boolean },
  ) => Promise<AiModelsResponse>;
}

const PROVIDER_PRESETS = [
  { id: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-6.2-sol' },
  {
    id: 'gemini',
    label: 'Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-4-hydrogen',
  },
  { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  { id: 'groq', label: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { id: 'xai', label: 'xAI', url: 'https://api.x.ai/v1', model: 'grok-4.7' },
  { id: 'ollama', label: 'Ollama', url: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b' },
  { id: 'custom', label: 'Свой URL', url: '', model: '' },
];

function formatCtx(ctx: number): string {
  if (!ctx || ctx <= 0) return '';
  if (ctx >= 1_000_000) {
    const m = ctx / 1_000_000;
    return Math.abs(m - Math.round(m)) < 0.06 ? `${Math.round(m)}M` : `${m.toFixed(1)}M`;
  }
  return `${Math.round(ctx / 1000)}K`;
}

function formatPrice(m: AiModelInfo): string | null {
  if (m.is_free) return 'FREE';
  if (m.prompt_price_per_m === null || m.prompt_price_per_m === undefined) return null;
  if (m.prompt_price_per_m < 0.01) return '<$0.01/1M';
  if (m.prompt_price_per_m < 1) return `$${m.prompt_price_per_m.toFixed(2)}/1M`;
  return `$${m.prompt_price_per_m.toFixed(1)}/1M`;
}

export const AiSettingsModal: React.FC<AiSettingsModalProps> = ({
  open,
  settings,
  onClose,
  onSave,
  onTest,
  onFetchModels,
}) => {
  const [preset, setPreset] = useState(settings.provider_preset || 'openrouter');
  const [baseUrl, setBaseUrl] = useState(settings.base_url || 'https://openrouter.ai/api/v1');
  const [model, setModel] = useState(settings.model || 'openrouter/free');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [temperature, setTemperature] = useState(settings.temperature ?? 0.35);

  const [models, setModels] = useState<AiModelInfo[]>([]);
  const [modelsSource, setModelsSource] = useState<'live' | 'curated' | null>(null);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterChip, setFilterChip] = useState<'all' | 'free' | 'long'>('all');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const syncModels = useCallback(
    async (
      targetPreset: string,
      targetUrl: string,
      targetModel: string,
      force = false,
      keyOverride?: string,
      clearOverride?: boolean,
    ) => {
      if (!targetUrl.trim()) {
        setModels([]);
        setModelsSource(null);
        setModelsNote('Введите Base URL и нажмите «Обновить» для синхронизации моделей.');
        return;
      }
      setLoadingModels(true);
      setModelsNote(null);
      try {
        const res = await onFetchModels({
          provider_preset: targetPreset,
          base_url: targetUrl.trim(),
          api_key: (keyOverride !== undefined ? keyOverride : apiKeyInput).trim() || undefined,
          clear_api_key: clearOverride !== undefined ? clearOverride : clearKey && !apiKeyInput.trim(),
          model: targetModel.trim() || 'openrouter/free',
          temperature,
          force_refresh: force,
        });
        setModels(res.models || []);
        setModelsSource(res.source);
        setModelsNote(res.note || null);
      } catch (err) {
        setModelsNote(`Ошибка загрузки списка моделей: ${String(err)}`);
      } finally {
        setLoadingModels(false);
      }
    },
    [onFetchModels, apiKeyInput, clearKey, temperature],
  );

  // Hydrate & auto-sync when modal opens
  useEffect(() => {
    if (!open) return;
    const initPreset = settings.provider_preset || 'openrouter';
    const initUrl = settings.base_url || 'https://openrouter.ai/api/v1';
    const initModel = settings.model || 'openrouter/free';
    setPreset(initPreset);
    setBaseUrl(initUrl);
    setModel(initModel);
    setTemperature(settings.temperature ?? 0.35);
    setApiKeyInput('');
    setClearKey(false);
    setShowKey(false);
    setSearchQuery('');
    setFilterChip('all');
    setTestResult(null);
    syncModels(initPreset, initUrl, initModel, false, '', false);
  }, [open, settings]);

  const freeCount = useMemo(() => models.filter((m) => m.is_free).length, [models]);
  const longCtxCount = useMemo(() => models.filter((m) => m.context_length >= 500_000).length, [models]);

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const freeAliases = new Set(['free', 'бесплат', 'бесплатные', 'бесплатно', '0']);

    return models.filter((m) => {
      if (filterChip === 'free' && !m.is_free) return false;
      if (filterChip === 'long' && m.context_length < 500_000) return false;
      if (tokens.length === 0) return true;

      const haystack = `${m.id} ${m.name} ${m.is_free ? 'free бесплатно бесплатные' : ''}`.toLowerCase();
      return tokens.every((tok) => {
        if (freeAliases.has(tok)) return m.is_free;
        return haystack.includes(tok);
      });
    });
  }, [models, searchQuery, filterChip]);

  if (!open) return null;

  const isLocalEndpoint = /localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(baseUrl);

  const selectPreset = (id: string) => {
    setPreset(id);
    setTestResult(null);
    setSearchQuery('');
    setFilterChip('all');
    const p = PROVIDER_PRESETS.find((x) => x.id === id);
    if (p && id !== 'custom') {
      setBaseUrl(p.url);
      setModel(p.model);
      syncModels(id, p.url, p.model, false);
    }
  };

  const buildPayload = (): AiSettingsPayload => ({
    provider_preset: preset,
    base_url: baseUrl.trim(),
    api_key: apiKeyInput.trim() || undefined,
    clear_api_key: clearKey && !apiKeyInput.trim(),
    model: model.trim(),
    temperature,
  });

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTest(buildPayload());
      if (res.ok) {
        setTestResult({
          ok: true,
          message: `Подключено · ${res.latency_ms ?? 0} мс · ${res.model || model}`,
        });
      } else {
        setTestResult({ ok: false, message: res.error || 'Не удалось подключиться' });
      }
    } catch (err) {
      setTestResult({ ok: false, message: String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(buildPayload());
      onClose();
    } catch (err) {
      setTestResult({ ok: false, message: String(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] rounded-lg border border-[#303030] bg-[#0D0D0D] overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="h-12 px-5 border-b border-[#222222] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-white" strokeWidth={1.6} />
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white">
              Настройки ИИ API · Синхронизация моделей
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded hover:bg-[#1E1E1E] text-[#969696] hover:text-white flex items-center justify-center"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* Provider Quick Presets */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-mono uppercase tracking-[0.12em] text-[#8E8E8E]">
              Провайдер
            </label>
            <div className="flex flex-wrap gap-1.5">
              {PROVIDER_PRESETS.map((p) => {
                const active = preset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectPreset(p.id)}
                    className={`h-7 px-2.5 rounded border text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-white text-black border-white'
                        : 'bg-[#141414] text-[#A3A3A3] border-[#282828] hover:border-[#4A4A4A] hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* API Key + Base URL */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] text-[#B5B5B5]">
                  API-ключ {isLocalEndpoint && <span className="text-[#737373]">(опц.)</span>}
                </label>
                {settings.has_api_key && !clearKey && (
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[#8E8E8E]">
                      {settings.api_key_masked}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setClearKey(true);
                        setApiKeyInput('');
                      }}
                      className="text-[#8E8E8E] hover:text-white"
                      title="Удалить сохранённый ключ"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
              <div className="relative">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKeyInput}
                  onChange={(e) => {
                    setApiKeyInput(e.target.value);
                    if (e.target.value) setClearKey(false);
                  }}
                  placeholder={
                    settings.has_api_key && !clearKey
                      ? 'Ключ сохранён (или введите новый)'
                      : 'sk-or-v1-…'
                  }
                  className="w-full h-9 pl-3 pr-9 rounded-md bg-[#141414] border border-[#2A2A2A] focus:border-white focus:outline-none font-mono text-xs text-white placeholder-[#666666]"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#7A7A7A] hover:text-white"
                >
                  {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-[#B5B5B5] block">Base URL</label>
              <input
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://openrouter.ai/api/v1"
                className="w-full h-9 px-3 rounded-md bg-[#141414] border border-[#2A2A2A] focus:border-white focus:outline-none font-mono text-xs text-white placeholder-[#666666]"
              />
            </div>
          </div>

          {/* Model ID Input + Live Sync Catalog */}
          <div className="space-y-2.5 pt-2 border-t border-[#1E1E1E]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="text-[10px] font-mono uppercase tracking-[0.12em] text-[#8E8E8E]">
                  Модель
                </label>
                {models.length > 0 && (
                  <span className="font-mono text-[10px] text-[#7A7A7A]">
                    {modelsSource === 'live' ? `● живой каталог: ${models.length}` : `базовый: ${models.length}`}
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={loadingModels || !baseUrl.trim()}
                onClick={() => syncModels(preset, baseUrl, model, true)}
                className="h-6 px-2.5 rounded border border-[#2E2E2E] hover:border-white bg-[#141414] text-[11px] text-[#D4D4D4] hover:text-white flex items-center gap-1.5 transition-colors disabled:opacity-40"
              >
                <RefreshCw
                  className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`}
                  strokeWidth={1.7}
                />
                <span>{loadingModels ? 'Синхронизация…' : 'Обновить список'}</span>
              </button>
            </div>

            {/* Active / Manual Model ID */}
            <input
              type="text"
              required
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="openrouter/free или любой ID модели"
              className="w-full h-9 px-3 rounded-md bg-[#141414] border border-[#2E2E2E] focus:border-white focus:outline-none font-mono text-xs text-white placeholder-[#666666]"
            />

            {/* Search & Quick Filter Bar */}
            <div className="rounded-md border border-[#242424] bg-[#0A0A0A] overflow-hidden">
              <div className="p-2 border-b border-[#1E1E1E] flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search
                    className="w-3.5 h-3.5 text-[#737373] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    strokeWidth={1.6}
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Поиск: free, gemini, deepseek, gpt-6, claude…"
                    className="w-full h-7 pl-8 pr-7 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none text-xs text-white placeholder-[#686868]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#737373] hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setFilterChip('all')}
                    className={`h-7 px-2 rounded border text-[10px] font-mono transition-colors ${
                      filterChip === 'all'
                        ? 'bg-white text-black border-white font-semibold'
                        : 'bg-[#141414] text-[#9A9A9A] border-[#282828] hover:text-white'
                    }`}
                  >
                    Все
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterChip(filterChip === 'free' ? 'all' : 'free')}
                    className={`h-7 px-2 rounded border text-[10px] font-mono transition-colors ${
                      filterChip === 'free'
                        ? 'bg-white text-black border-white font-semibold'
                        : 'bg-[#141414] text-[#9A9A9A] border-[#282828] hover:text-white'
                    }`}
                  >
                    FREE ({freeCount})
                  </button>
                  {longCtxCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setFilterChip(filterChip === 'long' ? 'all' : 'long')}
                      className={`h-7 px-2 rounded border text-[10px] font-mono transition-colors ${
                        filterChip === 'long'
                          ? 'bg-white text-black border-white font-semibold'
                          : 'bg-[#141414] text-[#9A9A9A] border-[#282828] hover:text-white'
                      }`}
                    >
                      500K+ ({longCtxCount})
                    </button>
                  )}
                </div>
              </div>

              {modelsNote && (
                <div className="px-3 py-1.5 bg-[#111111] border-b border-[#1E1E1E] text-[10px] text-[#969696]">
                  {modelsNote}
                </div>
              )}

              {/* Filtered Model List */}
              <div className="max-h-48 overflow-y-auto divide-y divide-[#171717]">
                {loadingModels && models.length === 0 ? (
                  <div className="py-8 flex items-center justify-center gap-2 text-xs text-[#8A8A8A]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                    <span>Загрузка актуальных моделей с API…</span>
                  </div>
                ) : filteredModels.length === 0 ? (
                  <div className="py-6 px-3 text-center text-xs text-[#737373]">
                    По запросу «{searchQuery}» ничего не найдено — вы можете ввести любой ID модели в поле выше вручную.
                  </div>
                ) : (
                  filteredModels.slice(0, 80).map((m) => {
                    const isSelected = model.trim() === m.id;
                    const priceLbl = formatPrice(m);
                    const ctxLbl = formatCtx(m.context_length);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setModel(m.id)}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-3 transition-colors ${
                          isSelected ? 'bg-[#1A1A1A]' : 'hover:bg-[#131313]'
                        }`}
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <div
                            className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                              isSelected ? 'bg-white border-white text-black' : 'border-[#383838]'
                            }`}
                          >
                            {isSelected && <Check className="w-2.5 h-2.5" strokeWidth={3} />}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs text-white truncate leading-tight">{m.name}</p>
                            <p className="font-mono text-[10px] text-[#7A7A7A] truncate mt-0.5">
                              {m.id}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] tabular-nums">
                          {ctxLbl && (
                            <span className="px-1.5 py-0.5 rounded border border-[#262626] bg-[#121212] text-[#A3A3A3]">
                              {ctxLbl}
                            </span>
                          )}
                          {priceLbl && (
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold ${
                                m.is_free
                                  ? 'bg-white text-black'
                                  : 'border border-[#2A2A2A] bg-[#141414] text-[#CCCCCC]'
                              }`}
                            >
                              {priceLbl}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {filteredModels.length > 80 && (
                <div className="px-3 py-1.5 border-t border-[#1C1C1C] bg-[#0D0D0D] text-[10px] font-mono text-[#737373] text-center">
                  Показаны первые 80 из {filteredModels.length} — уточните запрос в поиске
                </div>
              )}
            </div>
          </div>

          {/* Temperature */}
          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#A3A3A3]">Температура (точность ↔ креативность)</span>
              <span className="font-mono text-[11px] text-white tabular-nums">
                {temperature.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={temperature}
              onChange={(e) => setTemperature(Number(e.target.value))}
              className="w-full"
            />
          </div>

          {/* Test connection output */}
          {testResult && (
            <div
              className={`rounded-md border px-3 py-2 text-xs flex items-start gap-2 ${
                testResult.ok
                  ? 'border-white/40 bg-[#161616] text-white'
                  : 'border-[#444444] bg-[#141414] text-[#D4D4D4]'
              }`}
            >
              {testResult.ok ? (
                <div className="w-4 h-4 rounded-full bg-white text-black flex items-center justify-center shrink-0 mt-0.5">
                  <Check className="w-2.5 h-2.5" strokeWidth={3} />
                </div>
              ) : (
                <AlertTriangle className="w-4 h-4 text-white shrink-0 mt-0.5" strokeWidth={1.8} />
              )}
              <span className="font-mono text-[11px] break-all">{testResult.message}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#202020] bg-[#0A0A0A] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            disabled={testing || !baseUrl.trim() || !model.trim()}
            onClick={handleTest}
            className="h-8 px-3 rounded border border-[#343434] hover:border-white bg-[#141414] text-xs text-white flex items-center gap-1.5 transition-colors disabled:opacity-40"
          >
            {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Проверить подключение</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 rounded border border-[#282828] text-xs text-[#BDBDBD] hover:text-white"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-8 px-4 rounded bg-white hover:bg-[#E5E5E5] text-black text-xs font-semibold transition-colors disabled:opacity-40"
            >
              {saving ? 'Сохранение…' : 'Сохранить'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
