import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Crop } from 'lucide-react';
import { BannerAsset, Clip, FacecamRect, ProjectDetail } from '../types/studio';
import { api } from '../lib/api';
import {
  computeBannerIntervals,
  computeSplitGameCropX,
  computeSplitLayout,
  evaluateBannerFrame,
  evaluateCameraTrack,
  groupWordsForDisplay,
} from '../lib/schedule';
import { hexToRgba } from '../lib/format';
import { ChromaMedia } from './ChromaMedia';

interface VideoStageProps {
  project: ProjectDetail;
  clip: Clip;
  bannerAsset: BannerAsset | null;
  videoRef: React.RefObject<HTMLVideoElement>;
  currentTime: number;
  playing: boolean;
  muted: boolean;
  alwaysShowBanner: boolean;
  showVisionHud: boolean;
  editingFacecam: boolean;
  selectedOverlay: 'banner' | 'subtitle' | null;
  onSelectOverlay: (which: 'banner' | 'subtitle' | null) => void;
  onToggleEditingFacecam: () => void;
  onUpdateFacecamRect: (rect: FacecamRect) => void;
  onUpdateBannerLayout: (patch: { x?: number; y?: number; width?: number }) => void;
  onUpdateSubtitlePos: (patch: { x?: number; y?: number }) => void;
  onTogglePlay: () => void;
}

type FacecamDragMode = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const QUICK_CAM_CORNERS: { label: string; rect: FacecamRect }[] = [
  { label: 'Лев. верх', rect: { x: 0.0, y: 0.0, w: 0.28, h: 0.34 } },
  { label: 'Прав. верх', rect: { x: 0.72, y: 0.0, w: 0.28, h: 0.34 } },
  { label: 'Лев. низ', rect: { x: 0.0, y: 0.66, w: 0.28, h: 0.34 } },
  { label: 'Прав. низ', rect: { x: 0.72, y: 0.66, w: 0.28, h: 0.34 } },
];

export const VideoStage: React.FC<VideoStageProps> = ({
  project,
  clip,
  bannerAsset,
  videoRef,
  currentTime,
  playing,
  muted,
  alwaysShowBanner,
  showVisionHud,
  editingFacecam,
  selectedOverlay,
  onSelectOverlay,
  onToggleEditingFacecam,
  onUpdateFacecamRect,
  onUpdateBannerLayout,
  onUpdateSubtitlePos,
  onTogglePlay,
}) => {
  const outerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mirrorVideoRef = useRef<HTMLVideoElement>(null);
  const camBgVideoRef = useRef<HTMLVideoElement>(null);
  const splitBgVideoRef = useRef<HTMLVideoElement>(null);
  const [stageSize, setStageSize] = useState({ width: 320, height: 568 });
  const [snapGuide, setSnapGuide] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });
  const [draggingType, setDraggingType] = useState<
    'banner-move' | 'banner-resize' | 'subtitle-move' | 'facecam-edit' | null
  >(null);

  const isFacecamEditor = clip.aspect_mode === '9:16_split' && editingFacecam;

  const aspectRatio = useMemo(() => {
    if (isFacecamEditor) {
      return project.width > 0 && project.height > 0 ? project.width / project.height : 16 / 9;
    }
    if (
      clip.aspect_mode === '9:16_crop' ||
      clip.aspect_mode === '9:16_blur' ||
      clip.aspect_mode === '9:16_split'
    ) {
      return 9 / 16;
    }
    if (clip.aspect_mode === '1:1_crop') return 1;
    return project.width > 0 && project.height > 0 ? project.width / project.height : 16 / 9;
  }, [isFacecamEditor, clip.aspect_mode, project.width, project.height]);

  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const compute = () => {
      const pad = 24;
      const availW = Math.max(200, el.clientWidth - pad * 2);
      const availH = Math.max(200, el.clientHeight - pad * 2);
      let w = availW;
      let h = w / aspectRatio;
      if (h > availH) {
        h = availH;
        w = h * aspectRatio;
      }
      setStageSize({ width: Math.round(w), height: Math.round(h) });
    };
    compute();
    const obs = new ResizeObserver(compute);
    obs.observe(el);
    return () => obs.disconnect();
  }, [aspectRatio]);

  // Sync mirror video(s) for 9:16_blur backdrop OR 9:16_split top webcam + blurred fit backdrops
  const needsMirror = !isFacecamEditor && (clip.aspect_mode === '9:16_blur' || clip.aspect_mode === '9:16_split');
  useEffect(() => {
    const fg = videoRef.current;
    if (!fg || !needsMirror) return;
    for (const mv of [mirrorVideoRef.current, camBgVideoRef.current, splitBgVideoRef.current]) {
      if (!mv) continue;
      if (Math.abs(mv.currentTime - currentTime) > 0.12) {
        mv.currentTime = currentTime;
      }
      if (playing && mv.paused) {
        mv.play().catch(() => {});
      } else if (!playing && !mv.paused) {
        mv.pause();
      }
    }
  }, [currentTime, playing, needsMirror, clip.split_game_mode, clip.split_cam_mode, videoRef]);

  const clipDuration = Math.max(0.2, clip.end - clip.start);
  const relTime = Math.max(0, Math.min(clipDuration, currentTime - clip.start));

  // Split-screen dimensions (exact mirror of Python renderer `compute_split_layout`)
  const splitLayout = useMemo(() => {
    if (clip.aspect_mode !== '9:16_split') {
      return {
        camH: 0,
        gameH: stageSize.height,
        effRatio: clip.split_ratio,
        camAspect: 16 / 9,
        useFitBackdrop: false,
      };
    }
    return computeSplitLayout(
      stageSize.width,
      stageSize.height,
      project.width || 1920,
      project.height || 1080,
      clip.facecam_rect,
      clip.split_ratio,
      clip.split_cam_mode || 'auto',
      2,
    );
  }, [
    clip.aspect_mode,
    stageSize.width,
    stageSize.height,
    project.width,
    project.height,
    clip.facecam_rect,
    clip.split_ratio,
    clip.split_cam_mode,
  ]);
  const splitCamH = splitLayout.camH;
  const splitGameH = splitLayout.gameH;

  // Live smart camera tracking evaluation
  const effectiveCropAspect = useMemo(() => {
    if (clip.aspect_mode === '9:16_split') {
      return stageSize.width / Math.max(1, splitGameH);
    }
    return aspectRatio;
  }, [clip.aspect_mode, stageSize.width, splitGameH, aspectRatio]);

  const cameraEval = useMemo(
    () =>
      evaluateCameraTrack(
        clip.camera_track,
        relTime,
        project.width || 1920,
        project.height || 1080,
        effectiveCropAspect,
        clip.crop_offset_x,
        clip.smart_track,
      ),
    [
      clip.camera_track,
      relTime,
      project.width,
      project.height,
      effectiveCropAspect,
      clip.crop_offset_x,
      clip.smart_track,
    ],
  );

  // Exact CSS geometry for top streamer webcam box in 9:16_split (matches FFmpeg auto / fit / cover 1:1)
  const facecamRenderGeom = useMemo(() => {
    if (clip.aspect_mode !== '9:16_split') {
      return {
        clipBoxStyle: {} as React.CSSProperties,
        fgVideoStyle: {} as React.CSSProperties,
        bgVideoStyle: {} as React.CSSProperties,
      };
    }
    const srcW = Math.max(1, project.width || 1920);
    const srcH = Math.max(1, project.height || 1080);
    const fc = clip.facecam_rect;
    const fx = Math.max(0, Math.min(0.92, fc.x));
    const fy = Math.max(0, Math.min(0.92, fc.y));
    const fw = Math.max(0.08, Math.min(1 - fx, fc.w));
    const fh = Math.max(0.08, Math.min(1 - fy, fc.h));

    const cropPxW = srcW * fw;
    const cropPxH = srcH * fh;
    const camMode = clip.split_cam_mode || 'auto';

    // Cover backdrop style (used by 'cover' mode or blurred fill behind 'fit')
    const coverScale = Math.max(stageSize.width / cropPxW, splitCamH / cropPxH);
    const coverFullW = srcW * coverScale;
    const coverFullH = srcH * coverScale;
    const coverCenterX = (fx + fw * 0.5) * coverFullW;
    const coverCenterY = (fy + fh * 0.5) * coverFullH;
    const bgVideoStyle: React.CSSProperties = {
      width: `${coverFullW}px`,
      height: `${coverFullH}px`,
      maxWidth: 'none',
      left: `${stageSize.width * 0.5 - coverCenterX}px`,
      top: `${splitCamH * 0.5 - coverCenterY}px`,
    };

    if (camMode === 'cover') {
      return {
        clipBoxStyle: { width: `${stageSize.width}px`, height: `${splitCamH}px` },
        fgVideoStyle: bgVideoStyle,
        bgVideoStyle,
      };
    }

    // 'auto' or 'fit': 100% of webcam box visible with zero edge cropping and zero game bleed
    const fitScale = Math.min(stageSize.width / cropPxW, splitCamH / cropPxH);
    const boxW = splitLayout.useFitBackdrop ? Math.round(cropPxW * fitScale) : stageSize.width;
    const boxH = splitLayout.useFitBackdrop ? Math.round(cropPxH * fitScale) : splitCamH;
    const scaleX = boxW / cropPxW;
    const scaleY = boxH / cropPxH;
    const fullW = srcW * scaleX;
    const fullH = srcH * scaleY;

    return {
      clipBoxStyle: {
        width: `${boxW}px`,
        height: `${boxH}px`,
      },
      fgVideoStyle: {
        width: `${fullW}px`,
        height: `${fullH}px`,
        maxWidth: 'none',
        left: `${-fx * fullW}px`,
        top: `${-fy * fullH}px`,
      },
      bgVideoStyle,
    };
  }, [
    clip.aspect_mode,
    clip.facecam_rect,
    clip.split_cam_mode,
    project.width,
    project.height,
    stageSize.width,
    splitCamH,
    splitLayout.useFitBackdrop,
  ]);

  const splitGameCropX = useMemo(() => {
    if (clip.aspect_mode !== '9:16_split') return clip.crop_offset_x;
    return computeSplitGameCropX(
      clip.crop_offset_x,
      clip.facecam_rect,
      project.width || 1920,
      project.height || 1080,
      stageSize.width / Math.max(1, splitGameH),
    );
  }, [
    clip.aspect_mode,
    clip.crop_offset_x,
    clip.facecam_rect,
    project.width,
    project.height,
    stageSize.width,
    splitGameH,
  ]);

  // Project tracked bounding box / reticle point from source coordinates into visible viewport
  const projectedHud = useMemo(() => {
    if (!showVisionHud || clip.aspect_mode === '9:16_split') return null;
    const srcAr = (project.width || 1920) / Math.max(1, project.height || 1080);
    const isCropped = clip.aspect_mode === '9:16_crop' || clip.aspect_mode === '1:1_crop';

    const viewTop = 0;
    const viewH = stageSize.height;
    const viewW = stageSize.width;

    // Map source normalized (sx, sy) -> stage pixels
    const mapPoint = (sx: number, sy: number) => {
      if (isCropped && srcAr > effectiveCropAspect + 0.001) {
        const visW = effectiveCropAspect / srcAr;
        const leftSrc = (1 - visW) * cameraEval.cropOffsetX;
        const nx = (sx - leftSrc) / visW;
        return { px: nx * viewW, py: viewTop + sy * viewH, scaleX: 1 / visW, scaleY: 1 };
      }
      // Letterboxed (original or 9:16_blur foreground)
      let fgW = viewW;
      let fgH = viewW / srcAr;
      if (fgH > viewH) {
        fgH = viewH;
        fgW = fgH * srcAr;
      }
      const offX = (viewW - fgW) * 0.5;
      const offY = viewTop + (viewH - fgH) * 0.5;
      return {
        px: offX + sx * fgW,
        py: offY + sy * fgH,
        scaleX: fgW / viewW,
        scaleY: fgH / viewH,
      };
    };

    const pt = mapPoint(cameraEval.focusX, cameraEval.focusY);
    let boxPx: { left: number; top: number; width: number; height: number } | null = null;
    if (cameraEval.box && cameraEval.box.length === 4) {
      const [bx, by, bw, bh] = cameraEval.box;
      const p0 = mapPoint(bx, by);
      const p1 = mapPoint(bx + bw, by + bh);
      boxPx = {
        left: p0.px,
        top: p0.py,
        width: Math.max(24, p1.px - p0.px),
        height: Math.max(24, p1.py - p0.py),
      };
    }

    let facecamBoxPx: { left: number; top: number; width: number; height: number } | null = null;
    if (clip.aspect_mode === 'original' || clip.aspect_mode === '9:16_blur') {
      const fc = clip.facecam_rect;
      const p0 = mapPoint(fc.x, fc.y);
      const p1 = mapPoint(fc.x + fc.w, fc.y + fc.h);
      facecamBoxPx = {
        left: p0.px,
        top: p0.py,
        width: Math.max(20, p1.px - p0.px),
        height: Math.max(20, p1.py - p0.py),
      };
    }

    return {
      point: pt,
      box: boxPx,
      facecamBox: facecamBoxPx,
      target: cameraEval.target,
    };
  }, [
    showVisionHud,
    project.width,
    project.height,
    clip.aspect_mode,
    clip.facecam_rect,
    splitCamH,
    splitGameH,
    stageSize.width,
    stageSize.height,
    effectiveCropAspect,
    cameraEval,
  ]);

  // Banner live state
  const bannerIntervals = useMemo(
    () => computeBannerIntervals(clip.banner, clipDuration),
    [clip.banner, clipDuration],
  );
  const bannerEval = useMemo(
    () => evaluateBannerFrame(clip.banner, bannerIntervals, relTime, stageSize.height, alwaysShowBanner),
    [clip.banner, bannerIntervals, relTime, stageSize.height, alwaysShowBanner],
  );

  // Subtitles live state
  const wordGroups = useMemo(
    () => groupWordsForDisplay(clip.words, clip.start, clip.end, clip.subtitle_style.words_per_line),
    [clip.words, clip.start, clip.end, clip.subtitle_style.words_per_line],
  );

  const activeGroupInfo = useMemo(() => {
    if (!clip.subtitle_style.enabled || wordGroups.length === 0) return null;
    for (const grp of wordGroups) {
      if (currentTime >= grp.start - 0.03 && currentTime <= grp.end + 0.08) {
        let activeIdx = 0;
        for (let i = 0; i < grp.words.length; i++) {
          if (currentTime >= grp.words[i].start - 0.02) activeIdx = i;
        }
        return { group: grp, activeIdx, previewGhost: false };
      }
    }
    if (!playing && selectedOverlay === 'subtitle') {
      const nearest = wordGroups.reduce((best, g) =>
        Math.abs(g.start - currentTime) < Math.abs(best.start - currentTime) ? g : best,
      );
      return { group: nearest, activeIdx: 0, previewGhost: true };
    }
    return null;
  }, [clip.subtitle_style.enabled, wordGroups, currentTime, playing, selectedOverlay]);

  const refScale = Math.min(stageSize.width, stageSize.height) / 1080;
  const subFontPx = Math.max(10, clip.subtitle_style.font_size * refScale);
  const subOutlinePx = Math.max(0.5, clip.subtitle_style.outline_width * refScale);

  // Pointer drag handlers
  const startBannerDrag = (e: React.PointerEvent) => {
    e.stopPropagation();
    onSelectOverlay('banner');
    setDraggingType('banner-move');
    const startX = e.clientX;
    const startY = e.clientY;
    const initX = clip.banner.x;
    const initY = clip.banner.y;

    const onMove = (ev: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      let nx = initX + (ev.clientX - startX) / rect.width;
      let ny = initY + (ev.clientY - startY) / rect.height;
      nx = Math.max(0.05, Math.min(0.95, nx));
      ny = Math.max(0.05, Math.min(0.95, ny));
      const snapX = Math.abs(nx - 0.5) < 0.022;
      const snapY = Math.abs(ny - 0.5) < 0.022;
      if (snapX) nx = 0.5;
      if (snapY) ny = 0.5;
      setSnapGuide({ x: snapX, y: snapY });
      onUpdateBannerLayout({ x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) });
    };

    const onUp = () => {
      setDraggingType(null);
      setSnapGuide({ x: false, y: false });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startBannerResize = (e: React.PointerEvent, dir: 1 | -1) => {
    e.stopPropagation();
    onSelectOverlay('banner');
    setDraggingType('banner-resize');
    const startX = e.clientX;
    const initW = clip.banner.width;

    const onMove = (ev: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      const delta = ((ev.clientX - startX) * dir * 2) / rect.width;
      const nw = Math.max(0.1, Math.min(1.0, initW + delta));
      onUpdateBannerLayout({ width: Number(nw.toFixed(3)) });
    };

    const onUp = () => {
      setDraggingType(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startSubtitleDrag = (e: React.PointerEvent) => {
    e.stopPropagation();
    onSelectOverlay('subtitle');
    setDraggingType('subtitle-move');
    const startX = e.clientX;
    const startY = e.clientY;
    const initX = clip.subtitle_style.x;
    const initY = clip.subtitle_style.y;

    const onMove = (ev: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      let nx = initX + (ev.clientX - startX) / rect.width;
      let ny = initY + (ev.clientY - startY) / rect.height;
      nx = Math.max(0.1, Math.min(0.9, nx));
      ny = Math.max(0.08, Math.min(0.92, ny));
      const snapX = Math.abs(nx - 0.5) < 0.025;
      if (snapX) nx = 0.5;
      setSnapGuide({ x: snapX, y: false });
      onUpdateSubtitlePos({ x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) });
    };

    const onUp = () => {
      setDraggingType(null);
      setSnapGuide({ x: false, y: false });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startFacecamDrag = (e: React.PointerEvent, mode: FacecamDragMode) => {
    e.stopPropagation();
    e.preventDefault();
    setDraggingType('facecam-edit');
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const init = { ...clip.facecam_rect };
    const initR = init.x + init.w;
    const initB = init.y + init.h;
    const minSize = 0.08;
    const snapEdge = (v: number) => (v < 0.014 ? 0 : v > 0.986 ? 1 : v);

    const onMove = (ev: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 1 || rect.height <= 1) return;
      const dx = (ev.clientX - startClientX) / rect.width;
      const dy = (ev.clientY - startClientY) / rect.height;

      let nx = init.x;
      let ny = init.y;
      let nr = initR;
      let nb = initB;

      if (mode === 'move') {
        nx = Math.max(0, Math.min(1 - init.w, init.x + dx));
        ny = Math.max(0, Math.min(1 - init.h, init.y + dy));
        if (nx < 0.014) nx = 0;
        else if (nx + init.w > 0.986) nx = 1 - init.w;
        if (ny < 0.014) ny = 0;
        else if (ny + init.h > 0.986) ny = 1 - init.h;
        nr = nx + init.w;
        nb = ny + init.h;
      } else {
        if (mode.includes('w')) {
          nx = snapEdge(Math.max(0, Math.min(initR - minSize, init.x + dx)));
        }
        if (mode.includes('e')) {
          nr = snapEdge(Math.min(1, Math.max(init.x + minSize, initR + dx)));
        }
        if (mode.includes('n')) {
          ny = snapEdge(Math.max(0, Math.min(initB - minSize, init.y + dy)));
        }
        if (mode.includes('s')) {
          nb = snapEdge(Math.min(1, Math.max(init.y + minSize, initB + dy)));
        }
      }

      const nw = Math.max(minSize, Math.min(1 - nx, nr - nx));
      const nh = Math.max(minSize, Math.min(1 - ny, nb - ny));
      onUpdateFacecamRect({
        x: Number(nx.toFixed(4)),
        y: Number(ny.toFixed(4)),
        w: Number(nw.toFixed(4)),
        h: Number(nh.toFixed(4)),
      });
    };

    const onUp = () => {
      setDraggingType(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const videoSrc = api.mediaProjectVideo(project.id);
  const outlineShadow =
    !clip.subtitle_style.box_enabled && subOutlinePx > 0.2
      ? [
          `${subOutlinePx}px 0 0 ${clip.subtitle_style.outline_color}`,
          `-${subOutlinePx}px 0 0 ${clip.subtitle_style.outline_color}`,
          `0 ${subOutlinePx}px 0 ${clip.subtitle_style.outline_color}`,
          `0 -${subOutlinePx}px 0 ${clip.subtitle_style.outline_color}`,
          `${subOutlinePx * 0.75}px ${subOutlinePx * 0.75}px 0 ${clip.subtitle_style.outline_color}`,
          `-${subOutlinePx * 0.75}px ${subOutlinePx * 0.75}px 0 ${clip.subtitle_style.outline_color}`,
          `${subOutlinePx * 0.75}px -${subOutlinePx * 0.75}px 0 ${clip.subtitle_style.outline_color}`,
          `-${subOutlinePx * 0.75}px -${subOutlinePx * 0.75}px 0 ${clip.subtitle_style.outline_color}`,
          `0 ${subOutlinePx * 1.4}px ${subOutlinePx * 2.2}px rgba(0,0,0,0.65)`,
        ].join(', ')
      : undefined;

  const targetLabel =
    cameraEval.target === 'face'
      ? 'ЛИЦО'
      : cameraEval.target === 'motion'
        ? 'ЭКШЕН'
        : 'ЦЕНТР';

  return (
    <div
      ref={outerRef}
      onClick={() => onSelectOverlay(null)}
      className="flex-1 min-h-0 bg-[#070707] relative flex items-center justify-center overflow-hidden select-none"
      style={{
        backgroundImage: 'radial-gradient(rgba(255,255,255,0.045) 1px, transparent 1px)',
        backgroundSize: '20px 20px',
      }}
    >
      {/* Frame stage */}
      <div
        ref={stageRef}
        style={{ width: stageSize.width, height: stageSize.height }}
        className="relative bg-black border border-[#2C2C2C] shadow-[0_24px_60px_rgba(0,0,0,0.85)] overflow-hidden"
      >
        {isFacecamEditor ? (
          /* Interactive 16:9 Source Frame Webcam Region Picker */
          <div className="absolute inset-0">
            <video
              ref={videoRef}
              src={videoSrc}
              muted={muted}
              playsInline
              preload="auto"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePlay();
              }}
              className="absolute inset-0 w-full h-full object-contain cursor-pointer"
            />

            {/* Draggable & resizable webcam bounding rectangle with outside scrim */}
            <div
              onPointerDown={(e) => startFacecamDrag(e, 'move')}
              onClick={(e) => e.stopPropagation()}
              style={{
                left: `${clip.facecam_rect.x * 100}%`,
                top: `${clip.facecam_rect.y * 100}%`,
                width: `${clip.facecam_rect.w * 100}%`,
                height: `${clip.facecam_rect.h * 100}%`,
                boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.68)',
              }}
              className="absolute z-20 border-2 border-white cursor-move"
            >
              {/* Subtle thirds grid lines for precise framing */}
              <div className="pointer-events-none absolute inset-0">
                <span className="absolute top-1/3 inset-x-0 h-px bg-white/25" />
                <span className="absolute top-2/3 inset-x-0 h-px bg-white/25" />
                <span className="absolute left-1/3 inset-y-0 w-px bg-white/25" />
                <span className="absolute left-2/3 inset-y-0 w-px bg-white/25" />
                <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/85 border border-white/30 font-mono text-[9px] text-white uppercase tracking-wider">
                  ВЕБ-КАМЕРА
                </span>
              </div>

              {/* 4 corner resize handles */}
              <div
                onPointerDown={(e) => startFacecamDrag(e, 'nw')}
                className="absolute -left-2 -top-2 w-4 h-4 bg-white border-2 border-black cursor-nwse-resize"
                title="Потянуть угол"
              />
              <div
                onPointerDown={(e) => startFacecamDrag(e, 'ne')}
                className="absolute -right-2 -top-2 w-4 h-4 bg-white border-2 border-black cursor-nesw-resize"
                title="Потянуть угол"
              />
              <div
                onPointerDown={(e) => startFacecamDrag(e, 'sw')}
                className="absolute -left-2 -bottom-2 w-4 h-4 bg-white border-2 border-black cursor-nesw-resize"
                title="Потянуть угол"
              />
              <div
                onPointerDown={(e) => startFacecamDrag(e, 'se')}
                className="absolute -right-2 -bottom-2 w-4 h-4 bg-white border-2 border-black cursor-nwse-resize"
                title="Потянуть угол"
              />

              {/* 4 edge resize handles */}
              <div
                onPointerDown={(e) => startFacecamDrag(e, 'n')}
                className="absolute left-4 right-4 -top-1.5 h-3 cursor-ns-resize flex items-center justify-center"
              >
                <span className="w-7 h-1 rounded-full bg-white border border-black" />
              </div>
              <div
                onPointerDown={(e) => startFacecamDrag(e, 's')}
                className="absolute left-4 right-4 -bottom-1.5 h-3 cursor-ns-resize flex items-center justify-center"
              >
                <span className="w-7 h-1 rounded-full bg-white border border-black" />
              </div>
              <div
                onPointerDown={(e) => startFacecamDrag(e, 'w')}
                className="absolute top-4 bottom-4 -left-1.5 w-3 cursor-ew-resize flex items-center justify-center"
              >
                <span className="h-7 w-1 rounded-full bg-white border border-black" />
              </div>
              <div
                onPointerDown={(e) => startFacecamDrag(e, 'e')}
                className="absolute top-4 bottom-4 -right-1.5 w-3 cursor-ew-resize flex items-center justify-center"
              >
                <span className="h-7 w-1 rounded-full bg-white border border-black" />
              </div>
            </div>

            {/* Floating Webcam Picker HUD Bar */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute top-2.5 inset-x-2.5 z-30 flex flex-wrap items-center justify-between gap-2 pointer-events-none"
            >
              <div className="pointer-events-auto px-2.5 py-1 rounded bg-black/90 border border-white/25 font-mono text-[10px] text-white tabular-nums flex items-center gap-2">
                <Crop className="w-3 h-3 shrink-0" />
                <span>
                  {Math.round((project.width || 1920) * clip.facecam_rect.w)}×
                  {Math.round((project.height || 1080) * clip.facecam_rect.h)}px ·{' '}
                  {Math.round(clip.facecam_rect.w * 100)}%×{Math.round(clip.facecam_rect.h * 100)}%
                </span>
              </div>

              <div className="pointer-events-auto flex items-center gap-1 bg-black/90 border border-white/20 rounded p-1">
                {QUICK_CAM_CORNERS.map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => onUpdateFacecamRect({ ...c.rect })}
                    className="h-6 px-2 rounded hover:bg-[#222222] text-[10px] text-[#D4D4D4] hover:text-white transition-colors"
                  >
                    {c.label}
                  </button>
                ))}
                {project.detected_facecam && (
                  <button
                    type="button"
                    onClick={() => onUpdateFacecamRect({ ...project.detected_facecam! })}
                    className="h-6 px-2 rounded border border-[#3A3A3A] hover:border-white text-[10px] font-mono text-white"
                  >
                    Авто
                  </button>
                )}
                <button
                  type="button"
                  onClick={onToggleEditingFacecam}
                  className="h-6 px-2.5 rounded bg-white hover:bg-[#E5E5E5] text-black text-[11px] font-semibold flex items-center gap-1 ml-1"
                >
                  <Check className="w-3 h-3" strokeWidth={2.6} />
                  <span>Готово</span>
                </button>
              </div>
            </div>
          </div>
        ) : clip.aspect_mode === '9:16_split' ? (
          /* 9:16 Stream / Gameplay Split-Screen: Top Facecam (full uncropped by default) + Bottom Gameplay */
          <div className="absolute inset-0 flex flex-col">
            <div
              style={{ height: splitCamH }}
              onClick={(e) => {
                e.stopPropagation();
                onTogglePlay();
              }}
              className="relative w-full overflow-hidden bg-black cursor-pointer shrink-0 flex items-center justify-center group"
            >
              {/* Blurred webcam backdrop only when needed ('fit' mode or extreme aspect clamp) */}
              {splitLayout.useFitBackdrop && (
                <video
                  ref={camBgVideoRef}
                  src={videoSrc}
                  muted
                  playsInline
                  preload="auto"
                  style={facecamRenderGeom.bgVideoStyle}
                  className="absolute pointer-events-none scale-110 blur-lg brightness-75"
                />
              )}

              {/* Exact inner clip box showing 100% of selected webcam rect with zero game bleed */}
              <div
                style={facecamRenderGeom.clipBoxStyle}
                className="relative overflow-hidden shrink-0 pointer-events-none"
              >
                <video
                  ref={mirrorVideoRef}
                  src={videoSrc}
                  muted
                  playsInline
                  preload="auto"
                  style={facecamRenderGeom.fgVideoStyle}
                  className="absolute pointer-events-none"
                />
              </div>

              {showVisionHud && (
                <span className="pointer-events-none absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 border border-white/25 font-mono text-[8px] tracking-wider text-white uppercase">
                  ВЕБ-КАМЕРА ·{' '}
                  {(clip.split_cam_mode || 'auto') === 'cover'
                    ? 'КРОП'
                    : (clip.split_cam_mode || 'auto') === 'fit'
                      ? 'ВПИСАНА'
                      : 'ЦЕЛИКОМ'}
                </span>
              )}

              {/* Quick 1-click button to visually adjust webcam box on 16:9 frame */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleEditingFacecam();
                }}
                className="absolute bottom-1.5 right-1.5 z-20 px-2 py-0.5 rounded bg-black/85 hover:bg-white text-white hover:text-black border border-white/30 font-mono text-[9px] uppercase tracking-wider flex items-center gap-1 transition-colors"
                title="Выделить рамку веб-камеры мышкой на исходном кадре 16:9"
              >
                <Crop className="w-2.5 h-2.5" strokeWidth={2} />
                <span>Рамка вебки</span>
              </button>
            </div>

            <div className="h-[2px] w-full bg-black shrink-0" />

            <div className="relative flex-1 w-full overflow-hidden bg-black">
              {clip.split_game_mode === 'fit' && (
                <video
                  ref={splitBgVideoRef}
                  src={videoSrc}
                  muted
                  playsInline
                  preload="auto"
                  className="absolute inset-0 w-full h-full object-cover scale-110 blur-xl brightness-75 pointer-events-none"
                />
              )}
              <video
                ref={videoRef}
                src={videoSrc}
                muted={muted}
                playsInline
                preload="auto"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePlay();
                }}
                style={{
                  objectPosition:
                    clip.split_game_mode === 'fit'
                      ? '50% 50%'
                      : `${splitGameCropX * 100}% 50%`,
                }}
                className={`absolute inset-0 w-full h-full cursor-pointer ${
                  clip.split_game_mode === 'fit' ? 'object-contain' : 'object-cover'
                }`}
              />
              {showVisionHud && (
                <span className="pointer-events-none absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 border border-white/25 font-mono text-[8px] tracking-wider text-white uppercase">
                  {clip.split_game_mode === 'fit' ? 'ГЕЙМПЛЕЙ · 16:9' : 'ГЕЙМПЛЕЙ · ЦЕНТР'}
                </span>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Blurred backdrop for 9:16_blur */}
            {clip.aspect_mode === '9:16_blur' && (
              <video
                ref={mirrorVideoRef}
                src={videoSrc}
                muted
                playsInline
                preload="auto"
                className="absolute inset-0 w-full h-full object-cover scale-110 blur-xl brightness-75 pointer-events-none"
              />
            )}

            {/* Primary video with live dynamic tracking crop */}
            <video
              ref={videoRef}
              src={videoSrc}
              muted={muted}
              playsInline
              preload="auto"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePlay();
              }}
              style={{
                objectPosition:
                  clip.aspect_mode === '9:16_crop' || clip.aspect_mode === '1:1_crop'
                    ? `${cameraEval.cropOffsetX * 100}% 50%`
                    : '50% 50%',
              }}
              className={`absolute inset-0 w-full h-full cursor-pointer ${
                clip.aspect_mode === '9:16_crop' || clip.aspect_mode === '1:1_crop'
                  ? 'object-cover'
                  : 'object-contain'
              }`}
            />
          </>
        )}

        {/* Monochrome Leica-style Vision Tracking HUD */}
        {projectedHud && (
          <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
            {/* Detected face / subject bracket box */}
            {projectedHud.box && (
              <div
                style={{
                  left: projectedHud.box.left,
                  top: projectedHud.box.top,
                  width: projectedHud.box.width,
                  height: projectedHud.box.height,
                }}
                className="absolute border border-white/55 transition-[left,top,width,height] duration-100"
              >
                <span className="absolute -top-px -left-px w-2.5 h-2.5 border-t-2 border-l-2 border-white" />
                <span className="absolute -top-px -right-px w-2.5 h-2.5 border-t-2 border-r-2 border-white" />
                <span className="absolute -bottom-px -left-px w-2.5 h-2.5 border-b-2 border-l-2 border-white" />
                <span className="absolute -bottom-px -right-px w-2.5 h-2.5 border-b-2 border-r-2 border-white" />
              </div>
            )}

            {/* Focus crosshair dot */}
            <div
              style={{
                left: projectedHud.point.px,
                top: projectedHud.point.py,
                transform: 'translate(-50%, -50%)',
              }}
              className="absolute w-4 h-4 flex items-center justify-center"
            >
              <span className="w-4 h-px bg-white/75 absolute" />
              <span className="h-4 w-px bg-white/75 absolute" />
              <span className="w-1.5 h-1.5 rounded-full bg-white border border-black" />
            </div>

            {/* Facecam region guide when viewing unsplit original/blur frame */}
            {projectedHud.facecamBox && (project.detected_facecam || clip.aspect_mode === 'original') && (
              <div
                style={{
                  left: projectedHud.facecamBox.left,
                  top: projectedHud.facecamBox.top,
                  width: projectedHud.facecamBox.width,
                  height: projectedHud.facecamBox.height,
                }}
                className="absolute border border-dashed border-white/60"
              >
                <span className="absolute top-1 left-1 px-1 bg-black/80 font-mono text-[8px] text-white uppercase">
                  CAM
                </span>
              </div>
            )}

            {/* Compact monochrome tracking telemetry pill */}
            {!draggingType && (
              <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/80 border border-white/25 font-mono text-[9px] text-white tracking-wide flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-white" />
                <span>
                  {clip.smart_track ? `ТРЕК · ${targetLabel}` : 'РУЧНОЙ КРОП'}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Magnetic snap guides */}
        {snapGuide.x && (
          <div className="pointer-events-none absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-px border-l border-dashed border-white/80 z-30" />
        )}
        {snapGuide.y && (
          <div className="pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 h-px border-t border-dashed border-white/80 z-30" />
        )}

        {/* Live Subtitle Overlay (hidden while editing 16:9 webcam crop box) */}
        {!isFacecamEditor && activeGroupInfo && (
          <div
            onPointerDown={startSubtitleDrag}
            onClick={(e) => e.stopPropagation()}
            style={{
              left: `${clip.subtitle_style.x * 100}%`,
              top: `${clip.subtitle_style.y * 100}%`,
              maxWidth: `${clip.subtitle_style.max_width * 100}%`,
              transform: 'translate(-50%, -50%)',
              opacity: activeGroupInfo.previewGhost ? 0.65 : 1,
            }}
            className={`absolute z-20 cursor-move px-2 py-1 rounded transition-shadow ${
              selectedOverlay === 'subtitle'
                ? 'ring-1 ring-white ring-dashed bg-white/[0.04]'
                : 'hover:ring-1 hover:ring-white/40'
            }`}
          >
            <div
              style={{
                fontFamily: clip.subtitle_style.font_family,
                fontSize: `${subFontPx}px`,
                fontWeight: clip.subtitle_style.bold ? 800 : 500,
                lineHeight: 1.18,
                textAlign: 'center',
                textTransform: clip.subtitle_style.uppercase ? 'uppercase' : 'none',
                backgroundColor: clip.subtitle_style.box_enabled
                  ? hexToRgba(clip.subtitle_style.box_color, clip.subtitle_style.box_opacity)
                  : 'transparent',
                padding: clip.subtitle_style.box_enabled
                  ? `${Math.max(4, 8 * refScale)}px ${Math.max(8, 14 * refScale)}px`
                  : 0,
                borderRadius: clip.subtitle_style.box_enabled ? `${Math.max(3, 6 * refScale)}px` : 0,
                textShadow: outlineShadow,
              }}
              className="flex flex-wrap items-center justify-center gap-x-[0.36em] gap-y-1 pointer-events-none"
            >
              {activeGroupInfo.group.words.map((w, idx) => {
                const isActive = idx === activeGroupInfo.activeIdx;
                return (
                  <span
                    key={w.id}
                    style={{
                      color: isActive
                        ? clip.subtitle_style.highlight_color
                        : clip.subtitle_style.text_color,
                      transform: isActive ? 'scale(1.07)' : 'scale(1)',
                      display: 'inline-block',
                      transition: 'transform 70ms ease, color 70ms ease',
                    }}
                  >
                    {w.text}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Live Ad Banner Overlay (hidden while editing 16:9 webcam crop box) */}
        {!isFacecamEditor && bannerAsset && bannerEval.visible && (
          <div
            onPointerDown={startBannerDrag}
            onClick={(e) => e.stopPropagation()}
            style={{
              left: `${clip.banner.x * 100}%`,
              top: `${clip.banner.y * 100}%`,
              width: `${clip.banner.width * 100}%`,
              transform: `translate(-50%, -50%) translateY(${bannerEval.translateY}px)`,
              opacity: bannerEval.opacity,
            }}
            className={`absolute z-30 cursor-move group ${
              selectedOverlay === 'banner'
                ? 'ring-1 ring-white'
                : 'hover:ring-1 hover:ring-white/60'
            }`}
          >
            <ChromaMedia
              src={api.mediaBanner(bannerAsset.id)}
              mediaType={bannerAsset.media_type}
              alt={bannerAsset.name}
              chromaEnabled={clip.banner.chroma_enabled ?? false}
              chromaColor={clip.banner.chroma_color ?? '#00FF00'}
              chromaSimilarity={clip.banner.chroma_similarity ?? 0.24}
              chromaBlend={clip.banner.chroma_blend ?? 0.08}
              chromaDespill={clip.banner.chroma_despill ?? 0.65}
              playing={playing && bannerEval.visible}
              active={bannerEval.visible}
              className="w-full h-auto block pointer-events-none"
            />

            {selectedOverlay === 'banner' && (
              <>
                <div
                  onPointerDown={(e) => startBannerResize(e, 1)}
                  className="absolute -right-1.5 -bottom-1.5 w-3 h-3 bg-white border border-black cursor-nwse-resize"
                  title="Изменить размер"
                />
                <div
                  onPointerDown={(e) => startBannerResize(e, -1)}
                  className="absolute -left-1.5 -bottom-1.5 w-3 h-3 bg-white border border-black cursor-nesw-resize"
                  title="Изменить размер"
                />
                <div
                  onPointerDown={(e) => startBannerResize(e, 1)}
                  className="absolute -right-1.5 -top-1.5 w-3 h-3 bg-white border border-black cursor-nesw-resize"
                  title="Изменить размер"
                />
                <div
                  onPointerDown={(e) => startBannerResize(e, -1)}
                  className="absolute -left-1.5 -top-1.5 w-3 h-3 bg-white border border-black cursor-nwse-resize"
                  title="Изменить размер"
                />
              </>
            )}
          </div>
        )}

        {/* Coordinate HUD while dragging */}
        {draggingType && draggingType !== 'facecam-edit' && (
          <div className="pointer-events-none absolute top-2 left-2 z-40 px-2 py-0.5 rounded bg-black/90 border border-white/25 font-mono text-[10px] text-white tabular-nums">
            {draggingType.startsWith('banner')
              ? `БАННЕР · X ${Math.round(clip.banner.x * 100)}% · Y ${Math.round(clip.banner.y * 100)}% · ШИР ${Math.round(clip.banner.width * 100)}%`
              : `СУБТИТРЫ · X ${Math.round(clip.subtitle_style.x * 100)}% · Y ${Math.round(clip.subtitle_style.y * 100)}%`}
          </div>
        )}

        {/* Active banner schedule badge */}
        {!isFacecamEditor && bannerAsset && clip.banner.enabled && bannerEval.activeIndex >= 0 && !draggingType && (
          <div className="pointer-events-none absolute top-2 right-2 z-40 px-1.5 py-0.5 rounded bg-black/80 border border-white/25 font-mono text-[9px] text-white">
            ПОКАЗ #{bannerEval.activeIndex + 1}/{bannerIntervals.length}
          </div>
        )}
      </div>
    </div>
  );
};
