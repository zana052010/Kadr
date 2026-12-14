import {
  BannerConfig,
  BannerInterval,
  CameraKeyframe,
  FacecamRect,
  SplitCamMode,
  WordToken,
} from '../types/studio';

/**
 * Exact mirror of Python `compute_banner_intervals` in `backend/services/renderer.py`.
 * Returns intervals in clip-relative seconds [0 .. clipDuration].
 */
export function computeBannerIntervals(
  banner: BannerConfig,
  clipDuration: number,
): BannerInterval[] {
  if (!banner.enabled || !banner.banner_id || clipDuration <= 0.4) {
    return [];
  }

  if (banner.mode === 'manual') {
    const out: BannerInterval[] = [];
    for (const iv of banner.manual_intervals) {
      const st = Math.max(0, Math.min(clipDuration, iv.start));
      const en = Math.max(st + 0.2, Math.min(clipDuration, iv.end));
      if (en > st + 0.15) {
        out.push({ start: Number(st.toFixed(3)), end: Number(en.toFixed(3)) });
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }

  const count = Math.floor(banner.appearances);
  if (count <= 0) return [];

  let padS = Math.min(banner.pad_start, clipDuration * 0.25);
  let padE = Math.min(banner.pad_end, clipDuration * 0.25);
  let usable = clipDuration - padS - padE;
  if (usable <= 0.5) {
    padS = 0;
    padE = 0;
    usable = clipDuration;
  }

  let dur = banner.duration;
  if (count * dur > usable * 0.92) {
    dur = Math.max(0.5, (usable * 0.85) / count);
  }

  const gap = (usable - count * dur) / (count + 1);
  const intervals: BannerInterval[] = [];
  for (let i = 0; i < count; i++) {
    const st = padS + gap * (i + 1) + dur * i;
    const en = Math.min(clipDuration, st + dur);
    if (en > st + 0.15) {
      intervals.push({ start: Number(st.toFixed(3)), end: Number(en.toFixed(3)) });
    }
  }
  return intervals;
}

/**
 * Compute live visual opacity + vertical slide offset (in px) for previewing banner animation.
 */
export function evaluateBannerFrame(
  banner: BannerConfig,
  intervals: BannerInterval[],
  relTime: number,
  stageHeight: number,
  alwaysVisible: boolean,
): { visible: boolean; opacity: number; translateY: number; activeIndex: number } {
  const activeIndex = intervals.findIndex((iv) => relTime >= iv.start && relTime <= iv.end);

  if (activeIndex === -1) {
    if (alwaysVisible && banner.enabled && banner.banner_id) {
      return { visible: true, opacity: banner.opacity * 0.82, translateY: 0, activeIndex: -1 };
    }
    return { visible: false, opacity: 0, translateY: 0, activeIndex: -1 };
  }

  const iv = intervals[activeIndex];
  const d = Math.min(banner.fade_duration, (iv.end - iv.start) * 0.35);

  let opacity = banner.opacity;
  let translateY = 0;

  if (banner.animation === 'fade' && d > 0.02) {
    if (relTime - iv.start < d) {
      opacity *= Math.max(0, (relTime - iv.start) / d);
    } else if (iv.end - relTime < d) {
      opacity *= Math.max(0, (iv.end - relTime) / d);
    }
  } else if ((banner.animation === 'slide_top' || banner.animation === 'slide_bottom') && d > 0.02) {
    const offscreen = banner.animation === 'slide_top' ? -stageHeight * 0.45 : stageHeight * 0.45;
    if (relTime - iv.start < d) {
      const p = Math.max(0, Math.min(1, (relTime - iv.start) / d));
      const ease = 1 - Math.pow(1 - p, 3);
      translateY = offscreen * (1 - ease);
    } else if (iv.end - relTime < d) {
      const p = Math.max(0, Math.min(1, (iv.end - relTime) / d));
      const ease = 1 - Math.pow(1 - p, 3);
      translateY = offscreen * (1 - ease);
    }
  }

  return { visible: true, opacity, translateY, activeIndex };
}

/**
 * Exact mirror of Python `focus_x_to_crop_offset` in `backend/services/vision.py`.
 */
export function focusXToCropOffset(
  focusX: number,
  srcW: number,
  srcH: number,
  targetAspect: number,
): number {
  const srcAr = srcW / Math.max(1, srcH);
  if (srcAr <= targetAspect + 0.0001) return 0.5;
  const vis = targetAspect / srcAr;
  const denom = Math.max(0.0001, 1 - vis);
  const offset = (focusX - vis * 0.5) / denom;
  return Math.max(0, Math.min(1, offset));
}

export interface SplitLayoutResult {
  camH: number;
  gameH: number;
  effRatio: number;
  camAspect: number;
  useFitBackdrop: boolean;
}

/**
 * Exact mirror of Python `compute_split_layout` in `backend/services/renderer.py`.
 */
export function computeSplitLayout(
  stageW: number,
  stageH: number,
  srcW: number,
  srcH: number,
  facecam: FacecamRect,
  splitRatio: number,
  splitCamMode: SplitCamMode = 'auto',
  dividerH = 2,
): SplitLayoutResult {
  const fx = Math.max(0, Math.min(0.92, facecam.x));
  const fy = Math.max(0, Math.min(0.92, facecam.y));
  const fw = Math.max(0.08, Math.min(1 - fx, facecam.w));
  const fh = Math.max(0.08, Math.min(1 - fy, facecam.h));

  const camSrcW = Math.max(16, Math.max(1, srcW) * fw);
  const camSrcH = Math.max(16, Math.max(1, srcH) * fh);
  const camAspect = camSrcW / camSrcH;

  let effRatio: number;
  if (splitCamMode === 'auto') {
    const idealRatio = stageW / camAspect / Math.max(1, stageH);
    effRatio = Math.max(0.18, Math.min(0.56, idealRatio));
  } else {
    effRatio = Math.max(0.18, Math.min(0.58, splitRatio));
  }

  const camH = Math.max(40, Math.round(stageH * effRatio));
  const gameH = Math.max(40, stageH - camH - dividerH);
  const paneAr = stageW / Math.max(1, camH);

  let useFitBackdrop = false;
  if (splitCamMode === 'fit') {
    useFitBackdrop = true;
  } else if (splitCamMode === 'auto') {
    useFitBackdrop = Math.abs(paneAr - camAspect) / Math.max(camAspect, 0.0001) > 0.03;
  }

  return { camH, gameH, effRatio, camAspect, useFitBackdrop };
}

/**
 * Exact mirror of Python `compute_split_game_crop_x` in `backend/services/renderer.py`.
 * Ensures the bottom gameplay frame in 9:16_split never duplicates the corner webcam by default.
 */
export function computeSplitGameCropX(
  cropOffsetX: number,
  facecam: FacecamRect,
  srcW: number,
  srcH: number,
  gameAspect: number,
): number {
  const srcAr = srcW / Math.max(1, srcH);
  if (srcAr <= gameAspect + 0.0001) return 0.5;
  const vis = gameAspect / srcAr;
  const maxLeft = Math.max(0.0001, 1 - vis);
  const cx = Math.max(0, Math.min(1, cropOffsetX));

  if (Math.abs(cx - 0.5) < 0.02) {
    let left = 0.5 * maxLeft;
    const right = left + vis;
    const fcCenter = facecam.x + facecam.w * 0.5;
    if (fcCenter < 0.42) {
      const minLeft = Math.min(maxLeft, facecam.x + facecam.w);
      if (left < minLeft) left = minLeft;
    } else if (fcCenter > 0.58) {
      const maxRight = Math.max(vis, facecam.x);
      if (right > maxRight) left = Math.max(0, maxRight - vis);
    }
    return Math.max(0, Math.min(1, left / maxLeft));
  }
  return cx;
}

export interface CameraFrameEval {
  focusX: number;
  focusY: number;
  cropOffsetX: number;
  target: 'face' | 'motion' | 'center';
  box: number[] | null;
}

/**
 * Interpolate live camera tracking state at clip-relative time `relTime`.
 */
export function evaluateCameraTrack(
  track: CameraKeyframe[],
  relTime: number,
  srcW: number,
  srcH: number,
  targetAspect: number,
  fallbackCropX: number,
  enabled: boolean,
): CameraFrameEval {
  if (!enabled || !track || track.length === 0) {
    return {
      focusX: fallbackCropX,
      focusY: 0.45,
      cropOffsetX: fallbackCropX,
      target: 'center',
      box: null,
    };
  }

  let k0 = track[0];
  let k1 = track[track.length - 1];

  if (relTime <= k0.t) {
    return {
      focusX: k0.x,
      focusY: k0.y,
      cropOffsetX: focusXToCropOffset(k0.x, srcW, srcH, targetAspect),
      target: k0.target,
      box: k0.box,
    };
  }
  if (relTime >= k1.t) {
    return {
      focusX: k1.x,
      focusY: k1.y,
      cropOffsetX: focusXToCropOffset(k1.x, srcW, srcH, targetAspect),
      target: k1.target,
      box: k1.box,
    };
  }

  for (let i = 0; i < track.length - 1; i++) {
    if (relTime >= track[i].t && relTime <= track[i + 1].t) {
      k0 = track[i];
      k1 = track[i + 1];
      break;
    }
  }

  const dt = Math.max(0.001, k1.t - k0.t);
  const alpha = Math.max(0, Math.min(1, (relTime - k0.t) / dt));
  const fx = k0.x + (k1.x - k0.x) * alpha;
  const fy = k0.y + (k1.y - k0.y) * alpha;
  const nearest = alpha < 0.5 ? k0 : k1;

  return {
    focusX: fx,
    focusY: fy,
    cropOffsetX: focusXToCropOffset(fx, srcW, srcH, targetAspect),
    target: nearest.target,
    box: nearest.box,
  };
}

export interface WordGroup {
  id: string;
  start: number;
  end: number;
  words: WordToken[];
}

/**
 * Exact mirror of Python `group_words_for_display` in `backend/services/subtitles.py`.
 */
export function groupWordsForDisplay(
  words: WordToken[],
  clipStart: number,
  clipEnd: number,
  wordsPerLine: number,
): WordGroup[] {
  const wpl = Math.max(1, Math.min(8, Math.round(wordsPerLine)));
  const relWords = words.filter(
    (w) => w.end > clipStart + 0.01 && w.start < clipEnd - 0.01 && w.text.trim().length > 0,
  );
  const groups: WordGroup[] = [];
  let cur: WordToken[] = [];

  for (const w of relWords) {
    if (cur.length > 0) {
      const prev = cur[cur.length - 1];
      const pause = w.start - prev.end;
      const prevEnded = /[.!?…]$/.test(prev.text.trim());
      if (cur.length >= wpl || pause >= 0.5 || prevEnded) {
        groups.push({
          id: cur[0].id,
          start: cur[0].start,
          end: cur[cur.length - 1].end,
          words: cur,
        });
        cur = [];
      }
    }
    cur.push(w);
  }

  if (cur.length > 0) {
    groups.push({
      id: cur[0].id,
      start: cur[0].start,
      end: cur[cur.length - 1].end,
      words: cur,
    });
  }
  return groups;
}
