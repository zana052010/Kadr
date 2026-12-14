export interface DetectedTwitchUrl {
  kind: 'vod' | 'clip';
  id: string;
  startHint: number | null;
}

const VOD_RE = /(?:https?:\/\/)?(?:(?:www|m)\.)?twitch\.tv\/(?:videos\/(\d+)|[A-Za-z0-9_]+\/video\/(\d+))/i;
const CLIP_RE =
  /(?:https?:\/\/)?(?:clips\.twitch\.tv\/([A-Za-z0-9_-]+)|(?:(?:www|m)\.)?twitch\.tv\/[A-Za-z0-9_]+\/clip\/([A-Za-z0-9_-]+))/i;

export function parseTwitchTimestamp(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

export function detectTwitchUrl(url: string): DetectedTwitchUrl | null {
  const raw = (url || '').trim();
  if (!raw) return null;

  let startHint: number | null = null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    startHint = parseTwitchTimestamp(u.searchParams.get('t'));
  } catch {
    // ignore malformed partial URL while typing
  }

  const mv = raw.match(VOD_RE);
  if (mv) {
    return { kind: 'vod', id: mv[1] || mv[2], startHint };
  }
  const mc = raw.match(CLIP_RE);
  if (mc) {
    return { kind: 'clip', id: mc[1] || mc[2], startHint };
  }
  return null;
}

export function formatHms(seconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function parseHms(input: string): number | null {
  const s = (input || '').trim();
  if (!s) return null;
  if (/[hms]/i.test(s)) {
    return parseTwitchTimestamp(s);
  }
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    return Number(s);
  }
  const parts = s.split(':').map((p) => p.trim());
  if (parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p))) return null;
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  return null;
}
