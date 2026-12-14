import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  ListChecks,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  AiSettingsPublic,
  Clip,
  ProjectDetail,
  TikTokAccountPublic,
  TikTokPostItem,
  TikTokPrivacyLevel,
  TikTokPublishMode,
  TikTokSettingsPublic,
} from '../types/studio';
import { api } from '../lib/api';
import { formatTimecode } from '../lib/format';
import { MonoSelect } from './MonoSelect';

export type TikTokModalTab = 'publish' | 'queue' | 'accounts';

interface TikTokModalProps {
  open: boolean;
  initialTab: TikTokModalTab;
  initialClipIds: string[];
  project: ProjectDetail | null;
  aiSettings: AiSettingsPublic;
  quality: 'high' | 'standard' | 'compact';
  encoder: 'auto' | 'nvenc' | 'cpu';
  settings: TikTokSettingsPublic;
  accounts: TikTokAccountPublic[];
  posts: TikTokPostItem[];
  onClose: () => void;
  onDataUpdated: (data: {
    settings?: TikTokSettingsPublic;
    accounts?: TikTokAccountPublic[];
    posts?: TikTokPostItem[];
  }) => void;
  onFlushPendingSaves?: () => Promise<void>;
}

const PRIVACY_LABELS: Record<TikTokPrivacyLevel, string> = {
  PUBLIC_TO_EVERYONE: 'Для всех (публично)',
  MUTUAL_FOLLOW_FRIENDS: 'Друзья (взаимные)',
  FOLLOWER_OF_CREATOR: 'Подписчики',
  SELF_ONLY: 'Только я (приватно)',
};

const STATUS_LABELS: Record<TikTokPostItem['status'], string> = {
  scheduled: 'В очереди',
  rendering: 'Рендер',
  uploading: 'Загрузка',
  processing: 'Обработка',
  published: 'Опубликовано',
  inbox: 'В черновиках',
  failed: 'Ошибка',
  cancelled: 'Отменено',
};

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatLocalDateTime(iso: string | null): string {
  if (!iso) return 'Сразу';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const TikTokModal: React.FC<TikTokModalProps> = ({
  open,
  initialTab,
  initialClipIds,
  project,
  aiSettings,
  quality,
  encoder,
  settings,
  accounts,
  posts,
  onClose,
  onDataUpdated,
  onFlushPendingSaves,
}) => {
  const [tab, setTab] = useState<TikTokModalTab>(initialTab);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Publish tab state
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [accountId, setAccountId] = useState<string>('');
  const [publishMode, setPublishMode] = useState<TikTokPublishMode>('inbox');
  const [privacyLevel, setPrivacyLevel] = useState<TikTokPrivacyLevel>('SELF_ONLY');
  const [disableComment, setDisableComment] = useState(false);
  const [disableDuet, setDisableDuet] = useState(false);
  const [disableStitch, setDisableStitch] = useState(false);
  const [scheduleMode, setScheduleMode] = useState<'now' | 'schedule'>('now');
  const [startAtLocal, setStartAtLocal] = useState<string>(() =>
    toLocalDateTimeInput(new Date(Date.now() + 15 * 60 * 1000)),
  );
  const [intervalHours, setIntervalHours] = useState<number>(3);
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [aiPrompt, setAiPrompt] = useState('');
  const [generatingClipId, setGeneratingClipId] = useState<string | null>(null);
  const [generatingAll, setGeneratingAll] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Settings / Accounts tab state
  const [clientKey, setClientKey] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [redirectUri, setRedirectUri] = useState('http://127.0.0.1:3455/callback');
  const [pkceEncoding, setPkceEncoding] = useState<'hex' | 'base64url'>('hex');
  const [defaultHashtags, setDefaultHashtags] = useState('#shorts #fyp #рекомендации');
  const [defaultInterval, setDefaultInterval] = useState(3);
  const [savingSettings, setSavingSettings] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  // OAuth flow state
  const [oauthState, setOauthState] = useState<string | null>(null);
  const [oauthAuthUrl, setOauthAuthUrl] = useState<string | null>(null);
  const [oauthManualCode, setOauthManualCode] = useState('');
  const [oauthBusy, setOauthBusy] = useState(false);
  const [refreshingAccId, setRefreshingAccId] = useState<string | null>(null);
  const oauthPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wasOpenRef = useRef(false);
  const onDataUpdatedRef = useRef(onDataUpdated);
  onDataUpdatedRef.current = onDataUpdated;

  const stopOAuthPoll = useCallback(() => {
    if (oauthPollRef.current) {
      clearInterval(oauthPollRef.current);
      oauthPollRef.current = null;
    }
  }, []);

  // Initialize form state ONLY on open transition (false -> true) so saving settings doesn't reset tabs
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      stopOAuthPoll();
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setNotice(null);
    setTab(initialTab);
    setClientKey(settings.client_key);
    setClientSecret('');
    setClearSecret(false);
    setRedirectUri(settings.redirect_uri || 'http://127.0.0.1:3455/callback');
    setPkceEncoding(settings.pkce_encoding || 'hex');
    setDefaultHashtags(settings.default_hashtags || '#shorts #fyp #рекомендации');
    setDefaultInterval(settings.schedule_interval_hours || 3);

    setPublishMode(settings.default_publish_mode || 'inbox');
    setPrivacyLevel(settings.default_privacy_level || 'SELF_ONLY');
    setDisableComment(settings.default_disable_comment);
    setDisableDuet(settings.default_disable_duet);
    setDisableStitch(settings.default_disable_stitch);
    setIntervalHours(settings.schedule_interval_hours || 3);
    setStartAtLocal(toLocalDateTimeInput(new Date(Date.now() + 15 * 60 * 1000)));

    if (accounts.length > 0 && (!accountId || !accounts.some((a) => a.id === accountId))) {
      setAccountId(accounts[0].id);
    }

    if (project) {
      const validIds = initialClipIds.filter((id) => project.clips.some((c) => c.id === id));
      const fallback = project.clips.filter((c) => c.selected).map((c) => c.id);
      const chosen =
        validIds.length > 0
          ? validIds
          : fallback.length > 0
            ? fallback
            : project.clips[0]
              ? [project.clips[0].id]
              : [];
      setSelectedClipIds(chosen);
      setScheduleMode(chosen.length > 1 ? 'schedule' : 'now');
      setCaptions((prev) => {
        const next = { ...prev };
        for (const c of project.clips) {
          if (!next[c.id]) {
            const tags = (settings.default_hashtags || '').trim();
            next[c.id] = tags ? `${c.title}\n${tags}` : c.title;
          }
        }
        return next;
      });
    } else {
      setSelectedClipIds([]);
    }
  }, [open, initialTab, initialClipIds, project, settings, accounts, accountId, stopOAuthPoll]);

  // Auto-refresh queue while modal is open
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const nextPosts = await api.listTikTokPosts();
        if (!cancelled) onDataUpdatedRef.current({ posts: nextPosts });
      } catch {
        // ignore transient errors
      }
    };
    poll();
    const timer = setInterval(poll, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open]);

  useEffect(() => () => stopOAuthPoll(), [stopOAuthPoll]);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === accountId) || accounts[0] || null,
    [accounts, accountId],
  );

  const privacyOptions = useMemo(() => {
    const allowed = activeAccount?.privacy_level_options?.length
      ? activeAccount.privacy_level_options
      : (Object.keys(PRIVACY_LABELS) as TikTokPrivacyLevel[]);
    return allowed.map((val) => ({
      value: val,
      label: PRIVACY_LABELS[val as TikTokPrivacyLevel] || val,
    }));
  }, [activeAccount]);

  useEffect(() => {
    if (privacyOptions.length > 0 && !privacyOptions.some((o) => o.value === privacyLevel)) {
      setPrivacyLevel(privacyOptions[0].value as TikTokPrivacyLevel);
    }
  }, [privacyOptions, privacyLevel]);

  const selectedClips: Clip[] = useMemo(() => {
    if (!project) return [];
    const map = new Map(project.clips.map((c) => [c.id, c]));
    return selectedClipIds.map((id) => map.get(id)).filter(Boolean) as Clip[];
  }, [project, selectedClipIds]);

  const scheduledPreviewTimes = useMemo(() => {
    if (scheduleMode !== 'schedule') return [];
    const base = new Date(startAtLocal);
    if (Number.isNaN(base.getTime())) return [];
    return selectedClips.map((_, idx) =>
      new Date(base.getTime() + idx * intervalHours * 3600 * 1000).toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }),
    );
  }, [scheduleMode, startAtLocal, intervalHours, selectedClips]);

  if (!open) return null;

  const openExternalUrl = async (url: string) => {
    if (window.kadrDesktop?.openExternal) {
      await window.kadrDesktop.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleToggleScheduler = async (nextEnabled: boolean) => {
    setNotice(null);
    try {
      const saved = await api.saveTikTokSettings({
        client_key: settings.client_key,
        redirect_uri: settings.redirect_uri || 'http://127.0.0.1:3455/callback',
        pkce_encoding: settings.pkce_encoding || 'hex',
        default_publish_mode: settings.default_publish_mode || 'inbox',
        default_privacy_level: settings.default_privacy_level || 'SELF_ONLY',
        default_disable_comment: settings.default_disable_comment,
        default_disable_duet: settings.default_disable_duet,
        default_disable_stitch: settings.default_disable_stitch,
        default_hashtags: settings.default_hashtags || '',
        scheduler_enabled: nextEnabled,
        schedule_interval_hours: settings.schedule_interval_hours || 3,
      });
      onDataUpdated({ settings: saved });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleSaveSettings = async (): Promise<TikTokSettingsPublic | null> => {
    setSavingSettings(true);
    setNotice(null);
    try {
      const saved = await api.saveTikTokSettings({
        client_key: clientKey.trim(),
        client_secret: clientSecret.trim() ? clientSecret.trim() : undefined,
        clear_client_secret: clearSecret,
        redirect_uri: redirectUri.trim() || 'http://127.0.0.1:3455/callback',
        pkce_encoding: pkceEncoding,
        default_publish_mode: publishMode,
        default_privacy_level: privacyLevel,
        default_disable_comment: disableComment,
        default_disable_duet: disableDuet,
        default_disable_stitch: disableStitch,
        default_hashtags: defaultHashtags.trim(),
        scheduler_enabled: settings.scheduler_enabled,
        schedule_interval_hours: Math.max(0.25, Math.min(168, Number(defaultInterval) || 3)),
      });
      setClientSecret('');
      setClearSecret(false);
      onDataUpdated({ settings: saved });
      setNotice({ ok: true, text: 'Настройки TikTok API сохранены' });
      return saved;
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
      return null;
    } finally {
      setSavingSettings(false);
    }
  };

  const handleStartOAuth = async () => {
    setOauthBusy(true);
    setNotice(null);
    try {
      // Save credentials first if user typed them into form
      const saved = await handleSaveSettings();
      if (!saved) {
        setOauthBusy(false);
        return;
      }
      const started = await api.startTikTokOAuth();
      setOauthState(started.state);
      setOauthAuthUrl(started.auth_url);
      if (started.warning) {
        setNotice({ ok: false, text: started.warning });
      } else {
        setNotice({
          ok: true,
          text: 'Открыт браузер для входа в TikTok. Подтвердите доступ — аккаунт появится здесь автоматически.',
        });
      }
      await openExternalUrl(started.auth_url);

      stopOAuthPoll();
      oauthPollRef.current = setInterval(async () => {
        try {
          const st = await api.getTikTokOAuthStatus(started.state);
          if (st.status === 'completed') {
            stopOAuthPoll();
            const accs = await api.listTikTokAccounts();
            onDataUpdated({ accounts: accs });
            if (st.account) setAccountId(st.account.id);
            setOauthState(null);
            setOauthAuthUrl(null);
            setOauthManualCode('');
            setOauthBusy(false);
            setNotice({
              ok: true,
              text: `Аккаунт «${st.account?.display_name || 'TikTok'}» подключён`,
            });
          } else if (st.status === 'failed') {
            stopOAuthPoll();
            setOauthBusy(false);
            setNotice({ ok: false, text: st.error || 'Авторизация TikTok не удалась' });
          }
        } catch {
          // keep polling
        }
      }, 1500);
    } catch (err) {
      setOauthBusy(false);
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleManualExchange = async () => {
    if (!oauthManualCode.trim()) return;
    setOauthBusy(true);
    setNotice(null);
    try {
      const acc = await api.exchangeTikTokOAuthCode(oauthManualCode.trim(), oauthState || undefined);
      stopOAuthPoll();
      const accs = await api.listTikTokAccounts();
      onDataUpdated({ accounts: accs });
      setAccountId(acc.id);
      setOauthState(null);
      setOauthAuthUrl(null);
      setOauthManualCode('');
      setNotice({ ok: true, text: `Аккаунт «${acc.display_name}» подключён` });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleGenerateOneCaption = async (clipId: string) => {
    if (!project) return;
    setGeneratingClipId(clipId);
    setNotice(null);
    try {
      const res = await api.generateTikTokCaption({
        project_id: project.id,
        clip_id: clipId,
        custom_prompt: aiPrompt.trim() || undefined,
      });
      setCaptions((prev) => ({ ...prev, [clipId]: res.caption }));
      if (res.note) {
        setNotice({ ok: true, text: res.note });
      }
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGeneratingClipId(null);
    }
  };

  const handleGenerateAllCaptions = async () => {
    if (!project || selectedClips.length === 0) return;
    setGeneratingAll(true);
    setNotice(null);
    try {
      const updates: Record<string, string> = {};
      for (const c of selectedClips) {
        const res = await api.generateTikTokCaption({
          project_id: project.id,
          clip_id: c.id,
          custom_prompt: aiPrompt.trim() || undefined,
        });
        updates[c.id] = res.caption;
      }
      setCaptions((prev) => ({ ...prev, ...updates }));
      setNotice({
        ok: true,
        text: `Сгенерированы описания и хештеги для ${selectedClips.length} клип.`,
      });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGeneratingAll(false);
    }
  };

  const handleEnqueueSubmit = async () => {
    if (!project) {
      setNotice({ ok: false, text: 'Откройте проект с клипами для публикации' });
      return;
    }
    if (!activeAccount) {
      setNotice({ ok: false, text: 'Сначала подключите аккаунт TikTok во вкладке «Аккаунты и API»' });
      setTab('accounts');
      return;
    }
    if (selectedClips.length === 0) {
      setNotice({ ok: false, text: 'Выберите хотя бы один клип для публикации' });
      return;
    }

    setSubmitting(true);
    setNotice(null);
    try {
      if (onFlushPendingSaves) {
        await onFlushPendingSaves();
      }
      let startAtIso: string | undefined;
      if (scheduleMode === 'schedule') {
        const parsed = new Date(startAtLocal);
        if (Number.isNaN(parsed.getTime())) {
          throw new Error('Укажите корректную дату и время начала публикации');
        }
        startAtIso = parsed.toISOString();
      }

      const created = await api.enqueueTikTokPosts({
        project_id: project.id,
        clip_ids: selectedClips.map((c) => c.id),
        account_id: activeAccount.id,
        publish_mode: publishMode,
        privacy_level: privacyLevel,
        disable_comment: disableComment,
        disable_duet: disableDuet,
        disable_stitch: disableStitch,
        captions,
        auto_generate_captions: false,
        schedule_mode: scheduleMode,
        start_at: startAtIso,
        interval_hours: Math.max(0.1, Number(intervalHours) || 3),
        quality,
        encoder,
      });

      const allPosts = await api.listTikTokPosts();
      onDataUpdated({ posts: allPosts });
      setNotice({
        ok: true,
        text:
          scheduleMode === 'now'
            ? `Добавлено на публикацию: ${created.length} клип.`
            : `Запланировано в очередь: ${created.length} клип.`,
      });
      setTab('queue');
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const activeQueueCount = posts.filter((p) =>
    ['scheduled', 'rendering', 'uploading', 'processing'].includes(p.status),
  ).length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] rounded-lg border border-[#2C2C2C] bg-[#0D0D0D] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="h-12 px-4 border-b border-[#222222] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white shrink-0">
              TikTok
            </span>
            <div className="flex items-center bg-[#151515] border border-[#242424] rounded p-0.5">
              {[
                { id: 'publish' as const, label: 'Публикация', icon: Send },
                { id: 'queue' as const, label: `Очередь (${activeQueueCount})`, icon: ListChecks },
                { id: 'accounts' as const, label: `Аккаунты (${accounts.length})`, icon: Users },
              ].map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`px-2.5 h-6 rounded-[3px] text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                      active ? 'bg-white text-black' : 'text-[#969696] hover:text-white'
                    }`}
                  >
                    <Icon className="w-3 h-3" strokeWidth={1.7} />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded hover:bg-[#1E1E1E] text-[#969696] hover:text-white flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        {/* Inline Notice Banner */}
        {notice && (
          <div
            className={`px-4 py-2 border-b text-xs flex items-center justify-between gap-2 shrink-0 ${
              notice.ok
                ? 'bg-[#141414] border-[#262626] text-[#E5E5E5]'
                : 'bg-[#181212] border-[#3D2424] text-[#F5D0D0]'
            }`}
          >
            <span className="leading-snug">{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[#7A7A7A] hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* TAB 1: PUBLISH / SCHEDULE */}
          {tab === 'publish' && (
            <>
              {!project ? (
                <div className="rounded-md border border-dashed border-[#2C2C2C] py-12 px-4 text-center space-y-2">
                  <Send className="w-6 h-6 text-[#555555] mx-auto" strokeWidth={1.4} />
                  <p className="text-xs text-[#CCCCCC]">Откройте любой проект с клипами</p>
                  <p className="text-[11px] text-[#6E6E6E]">
                    После нарезки вы сможете сразу публиковать ролики или ставить пачку в очередь TikTok.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Account + Mode row */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] text-[#8A8A8A]">Аккаунт TikTok</label>
                        <button
                          type="button"
                          onClick={() => setTab('accounts')}
                          className="text-[10px] font-mono text-[#BDBDBD] hover:text-white flex items-center gap-1"
                        >
                          <Plus className="w-2.5 h-2.5" />
                          <span>Подключить</span>
                        </button>
                      </div>
                      {accounts.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => setTab('accounts')}
                          className="w-full h-8 px-3 rounded border border-dashed border-[#383838] hover:border-white bg-[#121212] text-xs text-[#CCCCCC] hover:text-white flex items-center justify-center gap-1.5 transition-colors"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>Подключить аккаунт TikTok</span>
                        </button>
                      ) : (
                        <MonoSelect
                          size="sm"
                          value={activeAccount?.id || ''}
                          options={accounts.map((a) => ({
                            value: a.id,
                            label: a.username ? `${a.display_name} (@${a.username})` : a.display_name,
                          }))}
                          onChange={(v) => setAccountId(v)}
                        />
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] text-[#8A8A8A] block">Режим публикации</label>
                      <div className="grid grid-cols-2 gap-1 bg-[#141414] border border-[#262626] p-0.5 rounded">
                        <button
                          type="button"
                          onClick={() => setPublishMode('inbox')}
                          className={`h-7 rounded-[3px] text-[11px] font-medium transition-colors ${
                            publishMode === 'inbox'
                              ? 'bg-white text-black'
                              : 'text-[#969696] hover:text-white'
                          }`}
                        >
                          Черновики (Inbox)
                        </button>
                        <button
                          type="button"
                          onClick={() => setPublishMode('direct')}
                          className={`h-7 rounded-[3px] text-[11px] font-medium transition-colors ${
                            publishMode === 'direct'
                              ? 'bg-white text-black'
                              : 'text-[#969696] hover:text-white'
                          }`}
                        >
                          Сразу в ленту
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Mode hint & Direct Post options */}
                  {publishMode === 'inbox' ? (
                    <div className="rounded border border-[#222222] bg-[#111111] px-3 py-2 text-[11px] text-[#9A9A9A]">
                      Ролик загружается прямо в черновики (Входящие) вашего TikTok — работает сразу без
                      прохождения модерации приложения. Останется нажать «Опубликовать» в приложении TikTok.
                    </div>
                  ) : (
                    <div className="rounded border border-[#242424] bg-[#111111] p-3 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                        <div className="space-y-1">
                          <label className="text-[11px] text-[#8A8A8A]">Приватность</label>
                          <MonoSelect
                            size="sm"
                            value={privacyLevel}
                            options={privacyOptions}
                            onChange={(v) => setPrivacyLevel(v as TikTokPrivacyLevel)}
                          />
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {[
                            {
                              label: 'Комменты',
                              on: !disableComment,
                              disabled: activeAccount?.comment_disabled,
                              toggle: () => setDisableComment((v) => !v),
                            },
                            {
                              label: 'Дуэт',
                              on: !disableDuet,
                              disabled: activeAccount?.duet_disabled,
                              toggle: () => setDisableDuet((v) => !v),
                            },
                            {
                              label: 'Стич',
                              on: !disableStitch,
                              disabled: activeAccount?.stitch_disabled,
                              toggle: () => setDisableStitch((v) => !v),
                            },
                          ].map((opt) => (
                            <button
                              key={opt.label}
                              type="button"
                              disabled={opt.disabled}
                              onClick={opt.toggle}
                              className={`h-8 rounded border text-[11px] font-medium transition-colors disabled:opacity-35 ${
                                opt.on
                                  ? 'bg-white text-black border-white'
                                  : 'bg-[#141414] text-[#8A8A8A] border-[#2A2A2A] hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <p className="text-[10px] text-[#7A7A7A]">
                        Без одобрения (Audit) в TikTok Developers прямая публикация доступна только с приватностью
                        «Только я (SELF_ONLY)». После одобрения приложения откроется публикация «Для всех».
                      </p>
                    </div>
                  )}

                  {/* Schedule vs Now */}
                  <div className="rounded border border-[#242424] bg-[#101010] p-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8A8A8A]">
                        Время публикации
                      </span>
                      <div className="inline-flex bg-[#161616] border border-[#262626] rounded p-0.5">
                        <button
                          type="button"
                          onClick={() => setScheduleMode('now')}
                          className={`px-2.5 h-6 rounded-[3px] text-[11px] font-medium flex items-center gap-1 transition-colors ${
                            scheduleMode === 'now'
                              ? 'bg-white text-black'
                              : 'text-[#8A8A8A] hover:text-white'
                          }`}
                        >
                          <Send className="w-3 h-3" />
                          <span>Сейчас</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setScheduleMode('schedule')}
                          className={`px-2.5 h-6 rounded-[3px] text-[11px] font-medium flex items-center gap-1 transition-colors ${
                            scheduleMode === 'schedule'
                              ? 'bg-white text-black'
                              : 'text-[#8A8A8A] hover:text-white'
                          }`}
                        >
                          <CalendarClock className="w-3 h-3" />
                          <span>По расписанию</span>
                        </button>
                      </div>
                    </div>

                    {scheduleMode === 'schedule' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-[11px] text-[#8A8A8A]">Первый ролик</label>
                          <input
                            type="datetime-local"
                            value={startAtLocal}
                            onChange={(e) => setStartAtLocal(e.target.value)}
                            className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-xs text-white"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] text-[#8A8A8A]">Интервал между роликами (ч)</label>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={0.25}
                              max={168}
                              step={0.5}
                              value={intervalHours}
                              onChange={(e) =>
                                setIntervalHours(Math.max(0.25, Number(e.target.value) || 1))
                              }
                              className="w-20 h-8 px-2 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums"
                            />
                            <div className="flex gap-1 flex-1">
                              {[1, 3, 6, 12, 24].map((h) => (
                                <button
                                  key={h}
                                  type="button"
                                  onClick={() => setIntervalHours(h)}
                                  className={`flex-1 h-8 rounded border font-mono text-[10px] transition-colors ${
                                    intervalHours === h
                                      ? 'bg-white text-black border-white font-semibold'
                                      : 'bg-[#141414] text-[#9A9A9A] border-[#262626] hover:text-white'
                                  }`}
                                >
                                  {h}ч
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Clip selector + AI Captions */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8A8A8A]">
                        Клипы и описания ({selectedClips.length} из {project.clips.length})
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedClipIds(
                              selectedClipIds.length === project.clips.length
                                ? project.clips[0]
                                  ? [project.clips[0].id]
                                  : []
                                : project.clips.map((c) => c.id),
                            )
                          }
                          className="h-6 px-2 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] text-[10px] text-[#CCCCCC] hover:text-white"
                        >
                          {selectedClipIds.length === project.clips.length ? 'Оставить 1' : 'Выбрать все'}
                        </button>
                        <button
                          type="button"
                          disabled={generatingAll || selectedClips.length === 0}
                          onClick={handleGenerateAllCaptions}
                          className="h-6 px-2.5 rounded bg-white hover:bg-[#E4E4E4] text-black text-[10px] font-semibold flex items-center gap-1 disabled:opacity-40"
                          title={
                            aiSettings.has_api_key
                              ? `Сгенерировать описания через ${aiSettings.model}`
                              : 'Сгенерировать описания по расшифровке'
                          }
                        >
                          {generatingAll ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" strokeWidth={2} />
                          )}
                          <span>ИИ-подписи всем</span>
                        </button>
                      </div>
                    </div>

                    {/* Optional AI style instruction */}
                    <input
                      type="text"
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.target.value)}
                      placeholder="Стиль для ИИ-описания (опц.): напр., интригующий хук + 5 тегов по теме игры…"
                      className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#262626] focus:border-white focus:outline-none text-xs text-white placeholder-[#5E5E5E]"
                    />

                    {/* Compact clip toggle pills */}
                    {project.clips.length > 1 && (
                      <div className="flex flex-wrap gap-1.5">
                        {project.clips.map((c, idx) => {
                          const picked = selectedClipIds.includes(c.id);
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() =>
                                setSelectedClipIds((prev) =>
                                  prev.includes(c.id)
                                    ? prev.filter((id) => id !== c.id)
                                    : [...prev, c.id],
                                )
                              }
                              className={`h-6 px-2 rounded border text-[11px] flex items-center gap-1.5 transition-colors ${
                                picked
                                  ? 'bg-white text-black border-white font-medium'
                                  : 'bg-[#121212] text-[#8E8E8E] border-[#262626] hover:text-white'
                              }`}
                            >
                              <span className="font-mono text-[10px]">#{idx + 1}</span>
                              <span className="max-w-[140px] truncate">{c.title}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Per-clip caption editors */}
                    <div className="space-y-2.5">
                      {selectedClips.map((c, idx) => {
                        const cap = captions[c.id] || '';
                        const isGen = generatingClipId === c.id;
                        return (
                          <div
                            key={c.id}
                            className="rounded-md border border-[#242424] bg-[#111111] p-2.5 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex items-center gap-2">
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#1C1C1C] text-[#D4D4D4] shrink-0">
                                  #{idx + 1}
                                </span>
                                <span className="text-xs font-medium text-white truncate">{c.title}</span>
                                <span className="font-mono text-[10px] text-[#737373] shrink-0">
                                  {formatTimecode(c.end - c.start)}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {scheduleMode === 'schedule' && scheduledPreviewTimes[idx] && (
                                  <span className="font-mono text-[10px] text-[#A3A3A3] flex items-center gap-1">
                                    <Clock className="w-2.5 h-2.5" />
                                    {scheduledPreviewTimes[idx]}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  disabled={isGen || generatingAll}
                                  onClick={() => handleGenerateOneCaption(c.id)}
                                  className="h-6 px-2 rounded border border-[#303030] hover:border-white bg-[#161616] text-[10px] text-[#D4D4D4] hover:text-white flex items-center gap-1 disabled:opacity-40"
                                >
                                  {isGen ? (
                                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-2.5 h-2.5" />
                                  )}
                                  <span>ИИ</span>
                                </button>
                              </div>
                            </div>
                            <textarea
                              rows={2}
                              maxLength={2200}
                              value={cap}
                              onChange={(e) =>
                                setCaptions((prev) => ({ ...prev, [c.id]: e.target.value }))
                              }
                              placeholder="Описание и #хештеги для TikTok…"
                              className="w-full px-2.5 py-1.5 rounded bg-[#0A0A0A] border border-[#242424] focus:border-white focus:outline-none text-xs text-white placeholder-[#555555] resize-none"
                            />
                            <div className="flex justify-between text-[10px] font-mono text-[#666666]">
                              <span>
                                {c.last_export_path
                                  ? 'Готовый MP4 найден (будет загружен сразу)'
                                  : 'Клип автоматически отрендерится перед загрузкой'}
                              </span>
                              <span className="tabular-nums">{cap.length}/2200</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* TAB 2: QUEUE & HISTORY */}
          {tab === 'queue' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#1E1E1E]">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <button
                    type="button"
                    onClick={() => handleToggleScheduler(!settings.scheduler_enabled)}
                    className={`w-9 h-5 rounded-full transition-colors relative ${
                      settings.scheduler_enabled ? 'bg-white' : 'bg-[#262626]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                        settings.scheduler_enabled
                          ? 'left-[18px] bg-black'
                          : 'left-0.5 bg-[#888888]'
                      }`}
                    />
                  </button>
                  <div>
                    <span className="text-xs font-medium text-white block">
                      Фоновый планировщик расписания
                    </span>
                    <span className="text-[10px] text-[#737373]">
                      Автоматически рендерит и отправляет ролики по времени, пока открыт KADR
                    </span>
                  </div>
                </label>

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const list = await api.listTikTokPosts();
                      onDataUpdated({ posts: list });
                    } catch (err) {
                      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
                    }
                  }}
                  className="h-7 px-2.5 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] text-[11px] text-[#D4D4D4] hover:text-white flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Обновить</span>
                </button>
              </div>

              {posts.length === 0 ? (
                <div className="rounded-md border border-dashed border-[#2A2A2A] py-12 text-center space-y-1.5">
                  <ListChecks className="w-6 h-6 text-[#4A4A4A] mx-auto" strokeWidth={1.4} />
                  <p className="text-xs text-[#969696]">Очередь публикаций пуста</p>
                  <p className="text-[11px] text-[#5E5E5E]">
                    Откройте вкладку «Публикация», чтобы отправить клипы сейчас или по расписанию
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {posts.map((p) => {
                    const isRunning = ['rendering', 'uploading', 'processing'].includes(p.status);
                    const isDone = p.status === 'published' || p.status === 'inbox';
                    return (
                      <div
                        key={p.id}
                        className="rounded-md border border-[#242424] bg-[#111111] p-3 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-medium text-white truncate max-w-[240px]">
                                {p.clip_title}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded font-mono text-[9px] uppercase border ${
                                  isDone
                                    ? 'bg-white text-black border-white font-semibold'
                                    : p.status === 'failed'
                                      ? 'bg-[#261414] text-[#F5C2C2] border-[#4A2525]'
                                      : isRunning
                                        ? 'bg-[#1D1D1D] text-white border-white/50'
                                        : 'bg-[#161616] text-[#A3A3A3] border-[#2C2C2C]'
                                }`}
                              >
                                {STATUS_LABELS[p.status]}
                              </span>
                              <span className="font-mono text-[9px] uppercase text-[#7A7A7A]">
                                {p.publish_mode === 'inbox' ? 'ЧЕРНОВИК' : 'ЛЕНТА'} · {p.account_name}
                              </span>
                            </div>
                            <p className="text-[11px] text-[#8E8E8E] mt-1 line-clamp-1">
                              {p.caption || 'Без описания'}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {(p.status === 'scheduled' || p.status === 'failed' || p.status === 'cancelled') && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await api.publishTikTokPostNow(p.id);
                                    onDataUpdated({ posts: await api.listTikTokPosts() });
                                  } catch (err) {
                                    setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
                                  }
                                }}
                                className="h-6 px-2 rounded border border-[#323232] hover:border-white bg-[#171717] text-[10px] text-white flex items-center gap-1"
                                title="Опубликовать прямо сейчас"
                              >
                                {p.status === 'failed' || p.status === 'cancelled' ? (
                                  <>
                                    <RotateCcw className="w-2.5 h-2.5" />
                                    <span>Повторить</span>
                                  </>
                                ) : (
                                  <>
                                    <Play className="w-2.5 h-2.5" />
                                    <span>Сейчас</span>
                                  </>
                                )}
                              </button>
                            )}
                            {(isRunning || p.status === 'scheduled') && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await api.cancelTikTokPost(p.id);
                                    onDataUpdated({ posts: await api.listTikTokPosts() });
                                  } catch (err) {
                                    setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
                                  }
                                }}
                                className="h-6 px-2 rounded border border-[#323232] hover:border-white bg-[#171717] text-[10px] text-[#CCCCCC] hover:text-white flex items-center gap-1"
                                title="Прервать / отменить"
                              >
                                <Square className="w-2.5 h-2.5" />
                                <span>Стоп</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await api.deleteTikTokPost(p.id);
                                  onDataUpdated({ posts: await api.listTikTokPosts() });
                                } catch (err) {
                                  setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
                                }
                              }}
                              className="p-1.5 rounded text-[#666666] hover:text-white hover:bg-[#222222]"
                              title="Удалить запись"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        {isRunning && (
                          <div className="space-y-1">
                            <div className="h-1 bg-[#222222] rounded-full overflow-hidden">
                              <div
                                className="h-full bg-white transition-all duration-300"
                                style={{ width: `${Math.max(4, Math.min(100, p.progress))}%` }}
                              />
                            </div>
                            <div className="flex justify-between font-mono text-[10px] text-[#9A9A9A]">
                              <span>{p.status_message}</span>
                              <span>{Math.round(p.progress)}%</span>
                            </div>
                          </div>
                        )}

                        {!isRunning && (
                          <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[#6E6E6E]">
                            <span>{p.status_message || STATUS_LABELS[p.status]}</span>
                            <span className="flex items-center gap-1 shrink-0">
                              <Clock className="w-2.5 h-2.5" />
                              {formatLocalDateTime(p.scheduled_at)}
                            </span>
                          </div>
                        )}

                        {p.error && (
                          <div className="rounded bg-[#1A1212] border border-[#3A2222] px-2.5 py-1.5 text-[11px] text-[#EBBDBD]">
                            {p.error}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: ACCOUNTS & DEVELOPER API SETTINGS */}
          {tab === 'accounts' && (
            <div className="space-y-5">
              {/* Connected Accounts */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8A8A8A]">
                    Подключённые аккаунты ({accounts.length})
                  </span>
                  <button
                    type="button"
                    disabled={oauthBusy}
                    onClick={handleStartOAuth}
                    className="h-7 px-3 rounded bg-white hover:bg-[#E4E4E4] text-black text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-40"
                  >
                    {oauthBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <UserPlus className="w-3.5 h-3.5" strokeWidth={2} />
                    )}
                    <span>Подключить аккаунт TikTok</span>
                  </button>
                </div>

                {/* Active OAuth waiting box + manual fallback */}
                {oauthAuthUrl && (
                  <div className="rounded-md border border-[#343434] bg-[#121212] p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-white flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Ожидание входа в браузере…
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openExternalUrl(oauthAuthUrl)}
                          className="text-[11px] text-[#CCCCCC] hover:text-white flex items-center gap-1"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Открыть ссылку ещё раз</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            stopOAuthPoll();
                            setOauthBusy(false);
                            setOauthAuthUrl(null);
                            setOauthState(null);
                          }}
                          className="text-[11px] text-[#7A7A7A] hover:text-white"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={oauthManualCode}
                        onChange={(e) => setOauthManualCode(e.target.value)}
                        placeholder="Если редирект не сработал — вставьте URL из браузера или code…"
                        className="flex-1 min-w-0 h-7 px-2.5 rounded bg-[#0A0A0A] border border-[#2A2A2A] focus:border-white focus:outline-none font-mono text-[11px] text-white placeholder-[#5A5A5A]"
                      />
                      <button
                        type="button"
                        disabled={!oauthManualCode.trim()}
                        onClick={handleManualExchange}
                        className="h-7 px-2.5 rounded bg-white text-black text-[11px] font-semibold disabled:opacity-40"
                      >
                        Завершить
                      </button>
                    </div>
                  </div>
                )}

                {accounts.length === 0 ? (
                  <div className="rounded-md border border-dashed border-[#2A2A2A] py-6 px-4 text-center space-y-1">
                    <p className="text-xs text-[#9A9A9A]">Аккаунты TikTok ещё не подключены</p>
                    <p className="text-[11px] text-[#5E5E5E]">
                      Введите Client Key и Client Secret ниже, затем нажмите «Подключить аккаунт TikTok»
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {accounts.map((acc) => (
                      <div
                        key={acc.id}
                        className="rounded-md border border-[#242424] bg-[#111111] px-3 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {acc.avatar_url ? (
                            <img
                              src={acc.avatar_url}
                              alt={acc.display_name}
                              className="w-8 h-8 rounded-full object-cover border border-[#303030] grayscale shrink-0"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-[#1E1E1E] border border-[#303030] flex items-center justify-center font-mono text-xs text-white shrink-0">
                              {acc.display_name.slice(0, 1).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-white truncate">
                              {acc.display_name}
                              {acc.username ? (
                                <span className="font-mono text-[10px] text-[#8A8A8A] ml-1.5">
                                  @{acc.username}
                                </span>
                              ) : null}
                            </p>
                            <p className="font-mono text-[10px] text-[#6E6E6E] truncate">
                              Права: {acc.scopes.join(', ') || 'video.upload'} · макс. {acc.max_video_post_duration_sec}с
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={refreshingAccId === acc.id}
                            onClick={async () => {
                              setRefreshingAccId(acc.id);
                              try {
                                await api.refreshTikTokAccount(acc.id);
                                onDataUpdated({ accounts: await api.listTikTokAccounts() });
                                setNotice({ ok: true, text: `Данные профиля «${acc.display_name}» обновлены` });
                              } catch (err) {
                                setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
                              } finally {
                                setRefreshingAccId(null);
                              }
                            }}
                            className="h-7 px-2 rounded border border-[#2A2A2A] hover:border-white text-[11px] text-[#CCCCCC] hover:text-white flex items-center gap-1"
                            title="Обновить токен и лимиты аккаунта"
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${refreshingAccId === acc.id ? 'animate-spin' : ''}`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await api.deleteTikTokAccount(acc.id);
                                const next = await api.listTikTokAccounts();
                                onDataUpdated({ accounts: next });
                              } catch (err) {
                                setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
                              }
                            }}
                            className="p-1.5 rounded text-[#666666] hover:text-white hover:bg-[#222222]"
                            title="Отключить аккаунт"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* TikTok Developer App Credentials */}
              <div className="space-y-3 pt-4 border-t border-[#1E1E1E]">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#8A8A8A] flex items-center gap-1.5">
                    <KeyRound className="w-3 h-3" />
                    Ключи TikTok Developers (Content Posting API)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowGuide((g) => !g)}
                    className="text-[11px] text-[#A3A3A3] hover:text-white flex items-center gap-1"
                  >
                    <span>Как получить ключи</span>
                    {showGuide ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  </button>
                </div>

                {showGuide && (
                  <div className="rounded border border-[#242424] bg-[#111111] p-3 text-[11px] text-[#B0B0B0] space-y-1.5 leading-relaxed">
                    <p className="text-white font-medium">Быстрая настройка в TikTok for Developers:</p>
                    <ol className="list-decimal list-inside space-y-1">
                      <li>Откройте <span className="font-mono text-white">developers.tiktok.com</span> и создайте приложение (Desktop или Web).</li>
                      <li>Подключите продукты: <span className="font-mono text-white">Login Kit</span> и <span className="font-mono text-white">Content Posting API</span>.</li>
                      <li>Добавьте scopes: <span className="font-mono text-white">user.info.basic</span>, <span className="font-mono text-white">video.upload</span>, <span className="font-mono text-white">video.publish</span>.</li>
                      <li>Вставьте <span className="font-mono text-white">Redirect URI</span> ниже в настройки Login Kit и скопируйте сюда <span className="font-mono text-white">Client Key</span> и <span className="font-mono text-white">Client Secret</span>.</li>
                    </ol>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[#8A8A8A]">Client Key</label>
                    <input
                      type="text"
                      value={clientKey}
                      onChange={(e) => setClientKey(e.target.value)}
                      placeholder="awxxxxxxxxxxxxxx"
                      className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-xs text-white placeholder-[#555555]"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] text-[#8A8A8A]">Client Secret</label>
                      {settings.has_client_secret && !clearSecret && (
                        <button
                          type="button"
                          onClick={() => {
                            setClearSecret(true);
                            setClientSecret('');
                          }}
                          className="text-[10px] text-[#7A7A7A] hover:text-white"
                        >
                          Очистить
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        type={showSecret ? 'text' : 'password'}
                        value={clientSecret}
                        onChange={(e) => {
                          setClientSecret(e.target.value);
                          setClearSecret(false);
                        }}
                        placeholder={
                          settings.has_client_secret && !clearSecret
                            ? `Сохранён (${settings.client_secret_masked})`
                            : 'Вставьте Client Secret…'
                        }
                        className="w-full h-8 pl-2.5 pr-8 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-xs text-white placeholder-[#555555]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[#737373] hover:text-white"
                      >
                        {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-[11px] text-[#8A8A8A]">Redirect URI (для Login Kit)</label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={redirectUri}
                        onChange={(e) => setRedirectUri(e.target.value)}
                        className="flex-1 min-w-0 h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-[11px] text-[#D4D4D4]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(redirectUri).catch(() => {});
                          setCopiedUri(true);
                          setTimeout(() => setCopiedUri(false), 1500);
                        }}
                        className="h-8 px-2.5 rounded border border-[#2C2C2C] hover:border-white bg-[#141414] text-xs text-white shrink-0 flex items-center gap-1"
                        title="Скопировать Redirect URI"
                      >
                        {copiedUri ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[#8A8A8A]">Тип PKCE</label>
                    <MonoSelect
                      size="sm"
                      value={pkceEncoding}
                      options={[
                        { value: 'hex', label: 'Desktop (hex)' },
                        { value: 'base64url', label: 'Web (base64url)' },
                      ]}
                      onChange={(v) => setPkceEncoding(v as 'hex' | 'base64url')}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-[11px] text-[#8A8A8A]">Хештеги по умолчанию</label>
                    <input
                      type="text"
                      value={defaultHashtags}
                      onChange={(e) => setDefaultHashtags(e.target.value)}
                      placeholder="#shorts #fyp #рекомендации"
                      className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none text-xs text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[#8A8A8A]">Интервал очереди (ч)</label>
                    <input
                      type="number"
                      min={0.25}
                      max={168}
                      step={0.5}
                      value={defaultInterval}
                      onChange={(e) => setDefaultInterval(Math.max(0.25, Number(e.target.value) || 3))}
                      className="w-full h-8 px-2.5 rounded bg-[#141414] border border-[#2C2C2C] focus:border-white focus:outline-none font-mono text-xs text-white tabular-nums"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[#222222] bg-[#0A0A0A] flex items-center justify-between gap-3 shrink-0">
          {tab === 'publish' && (
            <>
              <span className="font-mono text-[10px] text-[#737373]">
                {activeAccount
                  ? `Аккаунт: ${activeAccount.display_name} · ${publishMode === 'inbox' ? 'Черновики' : 'Прямая публикация'}`
                  : 'Подключите аккаунт TikTok для отправки'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-3 rounded border border-[#2C2C2C] hover:border-white text-xs text-[#CCCCCC] hover:text-white"
                >
                  Закрыть
                </button>
                <button
                  type="button"
                  disabled={submitting || !project || selectedClips.length === 0}
                  onClick={handleEnqueueSubmit}
                  className="h-8 px-4 rounded bg-white hover:bg-[#E4E4E4] text-black text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : scheduleMode === 'now' ? (
                    <Send className="w-3.5 h-3.5" strokeWidth={2} />
                  ) : (
                    <CalendarClock className="w-3.5 h-3.5" strokeWidth={2} />
                  )}
                  <span>
                    {scheduleMode === 'now'
                      ? `Опубликовать сейчас (${selectedClips.length})`
                      : `В очередь по расписанию (${selectedClips.length})`}
                  </span>
                </button>
              </div>
            </>
          )}

          {tab === 'queue' && (
            <>
              <span className="font-mono text-[10px] text-[#737373]">
                Всего записей: {posts.length} · активных: {activeQueueCount}
              </span>
              <button
                type="button"
                onClick={onClose}
                className="h-8 px-3 rounded border border-[#2C2C2C] hover:border-white text-xs text-[#CCCCCC] hover:text-white"
              >
                Закрыть
              </button>
            </>
          )}

          {tab === 'accounts' && (
            <>
              <span className="font-mono text-[10px] text-[#737373]">
                Токены хранятся локально в SQLite и обновляются автоматически
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-3 rounded border border-[#2C2C2C] hover:border-white text-xs text-[#CCCCCC] hover:text-white"
                >
                  Закрыть
                </button>
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => handleSaveSettings()}
                  className="h-8 px-4 rounded bg-white hover:bg-[#E4E4E4] text-black text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
                >
                  {savingSettings && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Сохранить настройки</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
