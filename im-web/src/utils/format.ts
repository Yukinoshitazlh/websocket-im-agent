import type { CallRecordMeta, FileMeta, ForwardBundleMeta } from '../types/im';

const AVATAR_PALETTE = [
  '#2457F5',
  '#0D7A5F',
  '#7C3AED',
  '#C2410C',
  '#0369A1',
  '#BE185D',
  '#4338CA',
  '#0F766E'
];

export function avatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function avatarInitial(name: string): string {
  const trimmed = (name || '?').trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '?';
}

export function formatTimeShort(ts?: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

let cachedTodayStart = 0;
let cachedTomorrowStart = 0;

function getLocalTodayStartMs(): number {
  const nowMs = Date.now();
  if (nowMs >= cachedTodayStart && nowMs < cachedTomorrowStart) {
    return cachedTodayStart;
  }
  const now = new Date(nowMs);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  cachedTodayStart = start;
  cachedTomorrowStart = start + 86_400_000;
  return start;
}

export function formatDateDivider(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const todayStart = getLocalTodayStartMs();
  const yesterdayStart = todayStart - 86_400_000;
  if (ts >= todayStart) {
    return `${hh}:${mm}`;
  }
  if (ts >= yesterdayStart) {
    return `昨天 ${hh}:${mm}`;
  }
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}`;
}

export function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseFileMeta(extra?: string | null): FileMeta | null {
  if (!extra || extra.charCodeAt(0) !== 123 /* '{' */) return null;
  try {
    const parsed = JSON.parse(extra);
    if (parsed && typeof parsed.url === 'string') {
      return parsed as FileMeta;
    }
  } catch {
    // ignore invalid json
  }
  return null;
}

export function parseForwardBundle(extra?: string | null): ForwardBundleMeta | null {
  if (!extra || extra.charCodeAt(0) !== 123 /* '{' */) return null;
  try {
    const parsed = JSON.parse(extra);
    if (parsed && Array.isArray(parsed.items)) {
      return parsed as ForwardBundleMeta;
    }
  } catch {
    // ignore invalid json
  }
  return null;
}

export function formatIsoDateTime(iso?: string | null): string {
  if (!iso) return '-';
  return iso.replace('T', ' ').slice(0, 19);
}

export function formatCallDuration(totalSec?: number | null): string {
  const safe = Math.max(0, Math.round(totalSec || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function parseCallRecordMeta(extra?: string | null): CallRecordMeta | null {
  if (!extra || extra.charCodeAt(0) !== 123 /* '{' */) return null;
  try {
    const parsed = JSON.parse(extra);
    if (parsed && typeof parsed.callStatus === 'string') {
      return parsed as CallRecordMeta;
    }
  } catch {
    // ignore invalid json
  }
  return null;
}

export function formatCallRecordLabel(
  meta: CallRecordMeta | null,
  isMine: boolean,
  fallbackContent?: string
): string {
  if (!meta) return fallbackContent || '通话结束';
  switch (meta.callStatus) {
    case 'COMPLETED':
      return `通话时长 ${formatCallDuration(meta.durationSec)}`;
    case 'REJECTED':
      return isMine ? '对方已拒绝' : '已拒绝';
    case 'CANCELLED':
      return isMine ? '已取消' : '对方已取消';
    case 'MISSED':
      return isMine ? '对方无应答' : '未接听';
    case 'BUSY':
      return isMine ? '对方忙线中' : '忙线未接听';
    default:
      return fallbackContent || '通话结束';
  }
}
