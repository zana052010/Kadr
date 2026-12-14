import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AiSettingsPublic,
  AspectMode,
  BannerAsset,
  BannerConfig,
  Clip,
  EngineCapabilities,
  FacecamRect,
  JobState,
  ProjectDetail,
  ProjectSummary,
  SplitCamMode,
  SplitGameMode,
  SubtitlePreset,
  SubtitleStyle,
  TikTokAccountPublic,
  TikTokPostItem,
  TikTokSettingsPublic,
} from './types/studio';
import { api, connectJobsSocket, getApiBase, initApiBase } from './lib/api';
import { TopBar } from './components/TopBar';
import { ProjectsView } from './components/ProjectsView';
import { EditorView } from './components/EditorView';
import { LibraryModal } from './components/LibraryModal';
import { AiSettingsModal } from './components/AiSettingsModal';
import { TikTokModal, TikTokModalTab } from './components/TikTokModal';
import { JobOverlay } from './components/JobOverlay';

const DEFAULT_AI_SETTINGS: AiSettingsPublic = {
  provider_preset: 'openrouter',
  base_url: 'https://openrouter.ai/api/v1',
  model: 'openrouter/free',
  temperature: 0.35,
  has_api_key: false,
  api_key_masked: '',
};

const DEFAULT_TIKTOK_SETTINGS: TikTokSettingsPublic = {
  client_key: '',
  has_client_secret: false,
  client_secret_masked: '',
  redirect_uri: 'http://127.0.0.1:3455/callback',
  pkce_encoding: 'hex',
  default_publish_mode: 'inbox',
  default_privacy_level: 'SELF_ONLY',
  default_disable_comment: false,
  default_disable_duet: false,
  default_disable_stitch: false,
  default_hashtags: '#shorts #fyp #рекомендации',
  scheduler_enabled: true,
  schedule_interval_hours: 3,
};

export default function App() {
  const [ready, setReady] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [aiSettings, setAiSettings] = useState<AiSettingsPublic>(DEFAULT_AI_SETTINGS);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectDetail | null>(null);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [banners, setBanners] = useState<BannerAsset[]>([]);
  const [presets, setPresets] = useState<SubtitlePreset[]>([]);
  const [activeJob, setActiveJob] = useState<JobState | null>(null);
  const [showLibrary, setShowLibrary] = useState(false);
  const [showAiSettings, setShowAiSettings] = useState(false);
  const [showReclipModal, setShowReclipModal] = useState(false);
  const [showTikTok, setShowTikTok] = useState(false);
  const [tiktokTab, setTiktokTab] = useState<TikTokModalTab>('publish');
  const [tiktokClipIds, setTiktokClipIds] = useState<string[]>([]);
  const [tiktokSettings, setTiktokSettings] = useState<TikTokSettingsPublic>(DEFAULT_TIKTOK_SETTINGS);
  const [tiktokAccounts, setTiktokAccounts] = useState<TikTokAccountPublic[]>([]);
  const [tiktokPosts, setTiktokPosts] = useState<TikTokPostItem[]>([]);

  // Export preferences
  const [exportDir, setExportDir] = useState('');
  const [quality, setQuality] = useState<'high' | 'standard' | 'compact'>('standard');
  const [encoder, setEncoder] = useState<'auto' | 'nvenc' | 'cpu'>('auto');

  const saveTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const pendingPatchesRef = useRef<Record<string, Partial<Clip> & { resync_words?: boolean }>>({});
  const inFlightSavesRef = useRef<Record<string, Promise<void>>>({});
  const wsCleanupRef = useRef<(() => void) | null>(null);

  const formatErr = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('Failed to fetch') || raw.includes('NetworkError')) {
      return `Нет связи с локальным движком KADR (${getApiBase()}). Запустите приложение через ./start.sh или нажмите «Повторить».`;
    }
    return raw;
  };

  const refreshProjects = useCallback(async () => {
    const list = await api.projects();
    setProjects(list);
  }, []);

  const refreshLibraries = useCallback(async () => {
    const [b, p] = await Promise.all([api.banners(), api.presets()]);
    setBanners(b);
    setPresets(p);
  }, []);

  const openProject = useCallback(async (projectId: string, preserveClipId?: string | null) => {
    try {
      const detail = await api.project(projectId);
      setActiveProject(detail);
      if (preserveClipId && detail.clips.some((c) => c.id === preserveClipId)) {
        setActiveClipId(preserveClipId);
      } else {
        setActiveClipId(detail.clips[0]?.id || null);
      }
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  }, []);

  // Bootstrap API connection & WebSocket
  useEffect(() => {
    let cancelled = false;

    (async () => {
      await initApiBase();
      try {
        const [caps, projs, b, p, ai, ttSettings, ttAccounts, ttPosts] = await Promise.all([
          api.capabilities(),
          api.projects(),
          api.banners(),
          api.presets(),
          api.getAiSettings(),
          api.getTikTokSettings().catch(() => DEFAULT_TIKTOK_SETTINGS),
          api.listTikTokAccounts().catch(() => [] as TikTokAccountPublic[]),
          api.listTikTokPosts().catch(() => [] as TikTokPostItem[]),
        ]);
        if (cancelled) return;
        setCapabilities(caps);
        setAiSettings(ai);
        setTiktokSettings(ttSettings);
        setTiktokAccounts(ttAccounts);
        setTiktokPosts(ttPosts);
        setExportDir(caps.default_export_dir);
        setProjects(projs);
        setBanners(b);
        setPresets(p);
        setReady(true);

        wsCleanupRef.current?.();
        wsCleanupRef.current = connectJobsSocket((job) => {
          setActiveJob(job);
        });
      } catch (err) {
        if (cancelled) return;
        setErrorBanner(
          `Не удалось подключиться к локальному движку KADR (${String(err)}). Убедитесь, что Python-бэкенд запущен.`,
        );
        setReady(true);
      }
    })();

    return () => {
      cancelled = true;
      wsCleanupRef.current?.();
      wsCleanupRef.current = null;
    };
  }, []);

  // React to job completions cleanly
  const handledDoneJobRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeJob || activeJob.status !== 'completed') return;
    if (handledDoneJobRef.current === activeJob.id) return;
    handledDoneJobRef.current = activeJob.id;

    if (activeJob.kind === 'import_url' || activeJob.kind === 'import_file') {
      refreshProjects();
      if (activeJob.result?.project_id) {
        openProject(activeJob.result.project_id);
      }
    } else if (activeJob.kind === 'reclip' && activeJob.project_id) {
      openProject(activeJob.project_id);
      refreshProjects();
    } else if (activeJob.kind === 'vision' && activeJob.project_id) {
      openProject(activeJob.project_id, activeClipId);
    } else if (activeJob.kind === 'export' && activeJob.project_id) {
      openProject(activeJob.project_id, activeClipId);
    }
  }, [activeJob, activeClipId, openProject, refreshProjects]);

  const busy = activeJob?.status === 'queued' || activeJob?.status === 'running';
  const activeClip = activeProject?.clips.find((c) => c.id === activeClipId) || activeProject?.clips[0] || null;
  const selectedClipCount = activeProject ? activeProject.clips.filter((c) => c.selected).length : 0;

  // Optimistic + debounced clip save
  const handlePatchClip = useCallback(
    (clipId: string, patch: Partial<Clip>, resyncWords = false) => {
      if (!activeProject) return;
      const projId = activeProject.id;

      setActiveProject((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
        };
      });

      const merged = {
        ...(pendingPatchesRef.current[clipId] || {}),
        ...patch,
        ...(resyncWords ? { resync_words: true } : {}),
      };
      pendingPatchesRef.current[clipId] = merged;

      if (saveTimersRef.current[clipId]) {
        clearTimeout(saveTimersRef.current[clipId]);
      }

      saveTimersRef.current[clipId] = setTimeout(() => {
        const toSend = pendingPatchesRef.current[clipId];
        delete pendingPatchesRef.current[clipId];
        delete saveTimersRef.current[clipId];
        if (!toSend) return;
        let p: Promise<void> | null = null;
        p = (async () => {
          try {
            const updated = await api.updateClip(projId, clipId, toSend);
            if (toSend.resync_words || toSend.start !== undefined || toSend.end !== undefined) {
              setActiveProject((prev) =>
                prev
                  ? {
                      ...prev,
                      clips: prev.clips.map((c) => {
                        if (c.id !== clipId) return c;
                        const newer = pendingPatchesRef.current[clipId];
                        return {
                          ...c,
                          start: newer?.start !== undefined ? c.start : updated.start,
                          end: newer?.end !== undefined ? c.end : updated.end,
                          words: newer?.words !== undefined ? c.words : updated.words,
                          camera_track:
                            newer?.camera_track !== undefined ? c.camera_track : updated.camera_track,
                          last_export_path: updated.last_export_path,
                        };
                      }),
                    }
                  : prev,
              );
            } else if (updated.last_export_path === null) {
              setActiveProject((prev) =>
                prev
                  ? {
                      ...prev,
                      clips: prev.clips.map((c) =>
                        c.id === clipId ? { ...c, last_export_path: null } : c,
                      ),
                    }
                  : prev,
              );
            }
          } catch (err) {
            setErrorBanner(formatErr(err));
          } finally {
            if (inFlightSavesRef.current[clipId] === p) {
              delete inFlightSavesRef.current[clipId];
            }
          }
        })();
        inFlightSavesRef.current[clipId] = p;
      }, 280);
    },
    [activeProject],
  );

  const handleImportUrl = async (payload: Parameters<typeof api.importUrl>[0]) => {
    try {
      setErrorBanner(null);
      const job = await api.importUrl(payload);
      setActiveJob(job);
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleImportLocalPath = async (payload: Parameters<typeof api.importLocalPath>[0]) => {
    try {
      setErrorBanner(null);
      const job = await api.importLocalPath(payload);
      setActiveJob(job);
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleImportUpload = async (file: File, opts: Parameters<typeof api.importUpload>[1]) => {
    try {
      setErrorBanner(null);
      const job = await api.importUpload(file, opts);
      setActiveJob(job);
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleDeleteProject = async (id: string) => {
    try {
      await api.deleteProject(id);
      setProjects((prev) => prev.filter((p) => p.id !== id));
      if (activeProject?.id === id) {
        setActiveProject(null);
        setActiveClipId(null);
      }
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleAddClip = async (start: number, end: number) => {
    if (!activeProject) return;
    try {
      const created = await api.createClip(activeProject.id, {
        title: `Клип #${String(activeProject.clips.length + 1).padStart(2, '0')}`,
        start,
        end,
        aspect_mode: activeClip?.aspect_mode || '9:16_crop',
      });
      setActiveProject((prev) => (prev ? { ...prev, clips: [...prev.clips, created] } : prev));
      setActiveClipId(created.id);
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleDeleteClip = async (clipId: string) => {
    if (!activeProject) return;
    try {
      await api.deleteClip(activeProject.id, clipId);
      setActiveProject((prev) => {
        if (!prev) return prev;
        const remaining = prev.clips.filter((c) => c.id !== clipId);
        if (activeClipId === clipId) {
          setActiveClipId(remaining[0]?.id || null);
        }
        return { ...prev, clips: remaining };
      });
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const flushPendingSaves = useCallback(async () => {
    if (!activeProject) return;
    for (const [cid, timer] of Object.entries(saveTimersRef.current)) {
      clearTimeout(timer);
      delete saveTimersRef.current[cid];
      const pending = pendingPatchesRef.current[cid];
      delete pendingPatchesRef.current[cid];
      if (pending) {
        let p: Promise<void> | null = null;
        p = api
          .updateClip(activeProject.id, cid, pending)
          .then(() => {})
          .finally(() => {
            if (inFlightSavesRef.current[cid] === p) {
              delete inFlightSavesRef.current[cid];
            }
          });
        inFlightSavesRef.current[cid] = p;
      }
    }
    const inflight = Object.values(inFlightSavesRef.current);
    if (inflight.length > 0) {
      await Promise.allSettled(inflight);
    }
  }, [activeProject]);

  const handleApplyBannerAll = async (banner: BannerConfig) => {
    if (!activeProject) return;
    try {
      await flushPendingSaves();
      await api.applyBannerAll(activeProject.id, banner);
      setActiveProject((prev) =>
        prev
          ? {
              ...prev,
              clips: prev.clips.map((c) => ({ ...c, banner: { ...banner }, last_export_path: null })),
            }
          : prev,
      );
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleApplySubtitlesAll = async (style: SubtitleStyle) => {
    if (!activeProject) return;
    try {
      await flushPendingSaves();
      await api.applySubtitlesAll(activeProject.id, style);
      setActiveProject((prev) =>
        prev
          ? {
              ...prev,
              clips: prev.clips.map((c) => ({
                ...c,
                subtitle_style: { ...style },
                last_export_path: null,
              })),
            }
          : prev,
      );
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleApplyFacecamAll = async (payload: {
    facecam_rect: FacecamRect;
    split_ratio: number;
    split_cam_mode: SplitCamMode;
    split_game_mode: SplitGameMode;
  }) => {
    if (!activeProject) return;
    try {
      await flushPendingSaves();
      await api.applyFacecamAll(activeProject.id, payload);
      setActiveProject((prev) =>
        prev
          ? {
              ...prev,
              clips: prev.clips.map((c) => ({
                ...c,
                facecam_rect: { ...payload.facecam_rect },
                split_ratio: payload.split_ratio,
                split_cam_mode: payload.split_cam_mode,
                split_game_mode: payload.split_game_mode,
                last_export_path: null,
              })),
            }
          : prev,
      );
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleUploadBanner = async (file: File): Promise<BannerAsset | null> => {
    try {
      const created = await api.uploadBanner(file);
      setBanners((prev) => [created, ...prev]);
      return created;
    } catch (err) {
      setErrorBanner(String(err));
      return null;
    }
  };

  const handleDeleteBanner = async (id: string) => {
    try {
      await api.deleteBanner(id);
      setBanners((prev) => prev.filter((b) => b.id !== id));
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleSavePreset = async (name: string, style: SubtitleStyle) => {
    try {
      const created = await api.createPreset(name, style);
      setPresets((prev) => [...prev, created]);
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleDeletePreset = async (id: string) => {
    try {
      await api.deletePreset(id);
      setPresets((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handlePickExportDir = async () => {
    if (window.kadrDesktop?.pickDirectory) {
      const picked = await window.kadrDesktop.pickDirectory(exportDir);
      if (picked) setExportDir(picked);
    }
  };

  const handleExport = async (clipIds: string[]) => {
    if (!activeProject || clipIds.length === 0) return;
    await flushPendingSaves();
    try {
      const job = await api.exportClips(activeProject.id, {
        clip_ids: clipIds,
        output_dir: exportDir || undefined,
        quality,
        encoder,
      });
      setActiveJob(job);
    } catch (err) {
      setErrorBanner(formatErr(err));
    }
  };

  const handleOpenFolder = async (targetPath: string) => {
    if (window.kadrDesktop?.showInFolder) {
      await window.kadrDesktop.showInFolder(targetPath);
    } else {
      await navigator.clipboard?.writeText(targetPath).catch(() => {});
      setErrorBanner(`Путь скопирован: ${targetPath}`);
    }
  };

  const openTikTokModal = useCallback(
    (tab: TikTokModalTab, clipIds: string[] = []) => {
      setTiktokTab(tab);
      setTiktokClipIds(clipIds);
      setShowTikTok(true);
      Promise.all([
        api.getTikTokSettings().catch(() => null),
        api.listTikTokAccounts().catch(() => null),
        api.listTikTokPosts().catch(() => null),
      ]).then(([s, a, ps]) => {
        if (s) setTiktokSettings(s);
        if (a) setTiktokAccounts(a);
        if (ps) setTiktokPosts(ps);
      });
    },
    [],
  );

  const handleTikTokDataUpdated = useCallback(
    ({
      settings: s,
      accounts: a,
      posts: ps,
    }: {
      settings?: TikTokSettingsPublic;
      accounts?: TikTokAccountPublic[];
      posts?: TikTokPostItem[];
    }) => {
      if (s) setTiktokSettings(s);
      if (a) setTiktokAccounts(a);
      if (ps) setTiktokPosts(ps);
    },
    [],
  );

  const tiktokActiveCount = tiktokPosts.filter((p) =>
    ['scheduled', 'rendering', 'uploading', 'processing'].includes(p.status),
  ).length;

  // Light background poll when scheduled/active TikTok posts exist while modal is closed
  useEffect(() => {
    if (!ready || showTikTok || tiktokActiveCount === 0) return;
    const timer = setInterval(async () => {
      try {
        const list = await api.listTikTokPosts();
        setTiktokPosts(list);
      } catch {
        // ignore
      }
    }, 12000);
    return () => clearInterval(timer);
  }, [ready, showTikTok, tiktokActiveCount]);

  if (!ready) {
    return (
      <div className="h-screen w-screen bg-[#080808] flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 bg-white text-black rounded flex items-center justify-center font-mono text-sm font-bold">
          K
        </div>
        <span className="font-mono text-xs text-[#737373] tracking-widest uppercase">
          Запуск KADR…
        </span>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-[#080808] text-[#F5F5F5] overflow-hidden">
      <TopBar
        project={activeProject}
        activeAspect={activeClip?.aspect_mode || null}
        selectedClipCount={selectedClipCount}
        capabilities={capabilities}
        aiSettings={aiSettings}
        bannerCount={banners.length}
        tiktokAccountCount={tiktokAccounts.length}
        tiktokActiveCount={tiktokActiveCount}
        onBackToProjects={async () => {
          await flushPendingSaves();
          setActiveProject(null);
          setActiveClipId(null);
          refreshProjects().catch((err) => setErrorBanner(formatErr(err)));
        }}
        onOpenLibrary={() => {
          refreshLibraries();
          setShowLibrary(true);
        }}
        onOpenAiSettings={() => setShowAiSettings(true)}
        onOpenTikTok={() =>
          openTikTokModal(
            activeProject && tiktokAccounts.length > 0 ? 'publish' : tiktokAccounts.length > 0 ? 'queue' : 'accounts',
            activeClip ? [activeClip.id] : [],
          )
        }
        onChangeAspect={(mode: AspectMode) => {
          if (activeClip) handlePatchClip(activeClip.id, { aspect_mode: mode });
        }}
        onOpenReclip={() => setShowReclipModal(true)}
        onExportActive={() => activeClip && handleExport([activeClip.id])}
        onExportSelected={() => {
          if (!activeProject) return;
          handleExport(activeProject.clips.filter((c) => c.selected).map((c) => c.id));
        }}
        busy={busy}
      />

      {errorBanner && (
        <div className="shrink-0 bg-[#151515] border-b border-[#343434] px-4 py-2 flex items-center justify-between gap-3 text-xs text-[#E5E5E5]">
          <span className="truncate">{errorBanner}</span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={async () => {
                try {
                  const [caps, projs, b, p, ai, ttSettings, ttAccounts, ttPosts] = await Promise.all([
                    api.capabilities(),
                    api.projects(),
                    api.banners(),
                    api.presets(),
                    api.getAiSettings(),
                    api.getTikTokSettings().catch(() => DEFAULT_TIKTOK_SETTINGS),
                    api.listTikTokAccounts().catch(() => [] as TikTokAccountPublic[]),
                    api.listTikTokPosts().catch(() => [] as TikTokPostItem[]),
                  ]);
                  setCapabilities(caps);
                  setAiSettings(ai);
                  setTiktokSettings(ttSettings);
                  setTiktokAccounts(ttAccounts);
                  setTiktokPosts(ttPosts);
                  setExportDir((prev) => prev || caps.default_export_dir);
                  setProjects(projs);
                  setBanners(b);
                  setPresets(p);
                  if (!wsCleanupRef.current) {
                    wsCleanupRef.current = connectJobsSocket((job) => {
                      setActiveJob(job);
                    });
                  }
                  setErrorBanner(null);
                } catch (err) {
                  setErrorBanner(formatErr(err));
                }
              }}
              className="font-mono text-[11px] text-white hover:underline"
            >
              Повторить
            </button>
            <button
              onClick={() => setErrorBanner(null)}
              className="font-mono text-[11px] text-[#969696] hover:text-white"
            >
              Закрыть
            </button>
          </div>
        </div>
      )}

      {activeProject ? (
        <EditorView
          project={activeProject}
          activeClip={activeClip}
          banners={banners}
          presets={presets}
          capabilities={capabilities}
          aiSettings={aiSettings}
          exportDir={exportDir}
          quality={quality}
          encoder={encoder}
          busy={busy}
          showReclipModal={showReclipModal}
          onCloseReclipModal={() => setShowReclipModal(false)}
          onOpenAiSettings={() => setShowAiSettings(true)}
          onRunReclip={async (opts) => {
            try {
              await flushPendingSaves();
              const job = await api.reclip(activeProject.id, opts);
              setActiveJob(job);
            } catch (err) {
              setErrorBanner(formatErr(err));
            }
          }}
          onAnalyzeVision={async () => {
            try {
              await flushPendingSaves();
              const job = await api.analyzeVision(activeProject.id);
              setActiveJob(job);
            } catch (err) {
              setErrorBanner(formatErr(err));
            }
          }}
          onSelectClip={setActiveClipId}
          onAddClip={handleAddClip}
          onDeleteClip={handleDeleteClip}
          onPatchClip={handlePatchClip}
          onApplyBannerAll={handleApplyBannerAll}
          onApplySubtitlesAll={handleApplySubtitlesAll}
          onApplyFacecamAll={handleApplyFacecamAll}
          onUploadBanner={handleUploadBanner}
          onDeleteBanner={handleDeleteBanner}
          onSavePreset={handleSavePreset}
          onDeletePreset={handleDeletePreset}
          onChangeExportDir={setExportDir}
          onPickExportDir={handlePickExportDir}
          onChangeQuality={setQuality}
          onChangeEncoder={setEncoder}
          onExportActive={() => activeClip && handleExport([activeClip.id])}
          onExportSelected={() =>
            handleExport(activeProject.clips.filter((c) => c.selected).map((c) => c.id))
          }
          onPublishActiveTikTok={() =>
            activeClip && openTikTokModal(tiktokAccounts.length > 0 ? 'publish' : 'accounts', [activeClip.id])
          }
          onPublishSelectedTikTok={() =>
            openTikTokModal(
              tiktokAccounts.length > 0 ? 'publish' : 'accounts',
              activeProject.clips.filter((c) => c.selected).map((c) => c.id),
            )
          }
          onOpenFolder={handleOpenFolder}
        />
      ) : (
        <ProjectsView
          projects={projects}
          aiSettings={aiSettings}
          busy={busy}
          onOpenProject={(id) => openProject(id)}
          onDeleteProject={handleDeleteProject}
          onOpenAiSettings={() => setShowAiSettings(true)}
          onImportUrl={handleImportUrl}
          onImportLocalPath={handleImportLocalPath}
          onImportFileUpload={handleImportUpload}
        />
      )}

      <LibraryModal
        open={showLibrary}
        banners={banners}
        presets={presets}
        onClose={() => setShowLibrary(false)}
        onUploadBanner={async (f) => {
          await handleUploadBanner(f);
        }}
        onDeleteBanner={handleDeleteBanner}
        onDeletePreset={handleDeletePreset}
      />

      <AiSettingsModal
        open={showAiSettings}
        settings={aiSettings}
        onClose={() => setShowAiSettings(false)}
        onSave={async (payload) => {
          const saved = await api.saveAiSettings(payload);
          setAiSettings(saved);
          return saved;
        }}
        onTest={(payload) => api.testAiSettings(payload)}
        onFetchModels={(payload) => api.fetchAiModels(payload)}
      />

      <TikTokModal
        open={showTikTok}
        initialTab={tiktokTab}
        initialClipIds={tiktokClipIds}
        project={activeProject}
        aiSettings={aiSettings}
        quality={quality}
        encoder={encoder}
        settings={tiktokSettings}
        accounts={tiktokAccounts}
        posts={tiktokPosts}
        onClose={() => setShowTikTok(false)}
        onDataUpdated={handleTikTokDataUpdated}
        onFlushPendingSaves={flushPendingSaves}
      />

      <JobOverlay
        job={activeJob}
        onCancel={async (jobId) => {
          try {
            const cancelled = await api.cancelJob(jobId);
            setActiveJob(cancelled);
          } catch (err) {
            setErrorBanner(formatErr(err));
          }
        }}
        onDismiss={() => setActiveJob(null)}
        onOpenFolder={handleOpenFolder}
      />
    </div>
  );
}
