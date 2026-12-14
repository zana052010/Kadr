export function parseHexRgb(hex: string | undefined): [number, number, number] {
  let clean = (hex || '').trim().replace(/^#/, '');
  if (clean.length === 3 && /^[0-9a-fA-F]{3}$/.test(clean)) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    clean = '00FF00';
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

export function normalizeHex(hex: string | undefined): string {
  const [r, g, b] = parseHexRgb(hex);
  return rgbToHex(Math.round(r * 255), Math.round(g * 255), Math.round(b * 255));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

/**
 * Matches backend `renderer.py` spill heuristic:
 * 0 = none, 1 = green key, 2 = blue key
 */
export function detectSpillMode(r: number, g: number, b: number): 0 | 1 | 2 {
  if (g > Math.max(r, b) + 0.14) return 1;
  if (b > Math.max(r, g) + 0.14) return 2;
  return 0;
}

function getSourceDimensions(el: HTMLImageElement | HTMLVideoElement): { w: number; h: number } | null {
  if (el instanceof HTMLVideoElement) {
    if (el.readyState < 2 || el.videoWidth <= 0 || el.videoHeight <= 0) return null;
    return { w: el.videoWidth, h: el.videoHeight };
  }
  if (!el.complete || el.naturalWidth <= 0 || el.naturalHeight <= 0) return null;
  return { w: el.naturalWidth, h: el.naturalHeight };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) * 0.5);
}

/**
 * Sample pixels near all 4 corners of a banner image/video frame and pick the median color.
 */
export function detectCornerChromaColor(el: HTMLImageElement | HTMLVideoElement): string | null {
  const dims = getSourceDimensions(el);
  if (!dims) return null;
  try {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(el, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;

    const coords = [
      [1, 1], [3, 1], [1, 3],
      [size - 2, 1], [size - 4, 1], [size - 2, 3],
      [1, size - 2], [3, size - 2], [1, size - 4],
      [size - 2, size - 2], [size - 4, size - 2], [size - 2, size - 4],
    ];

    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    for (const [x, y] of coords) {
      const idx = (y * size + x) * 4;
      if (data[idx + 3] < 20) continue;
      rs.push(data[idx]);
      gs.push(data[idx + 1]);
      bs.push(data[idx + 2]);
    }
    if (rs.length === 0) return null;
    return rgbToHex(median(rs), median(gs), median(bs));
  } catch {
    return null;
  }
}

/**
 * Sample a single point (normalized 0..1 coordinates) on a banner image/video frame.
 */
export function samplePixelColor(
  el: HTMLImageElement | HTMLVideoElement,
  normX: number,
  normY: number,
): string | null {
  const dims = getSourceDimensions(el);
  if (!dims) return null;
  try {
    const sw = Math.min(320, dims.w);
    const sh = Math.max(1, Math.round((sw * dims.h) / dims.w));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(el, 0, 0, sw, sh);

    const cx = Math.max(0, Math.min(sw - 1, Math.round(normX * (sw - 1))));
    const cy = Math.max(0, Math.min(sh - 1, Math.round(normY * (sh - 1))));
    const x0 = Math.max(0, cx - 1);
    const y0 = Math.max(0, cy - 1);
    const x1 = Math.min(sw - 1, cx + 1);
    const y1 = Math.min(sh - 1, cy + 1);
    const patch = ctx.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1).data;

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    for (let i = 0; i < patch.length; i += 4) {
      rSum += patch[i];
      gSum += patch[i + 1];
      bSum += patch[i + 2];
      count += 1;
    }
    if (count === 0) return null;
    return rgbToHex(rSum / count, gSum / count, bSum / count);
  } catch {
    return null;
  }
}
