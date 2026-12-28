import type {
  ChatMessage,
  ConversationMember,
  PinnedMessage,
  RtcSignalPayload
} from '../types/im';
import type { ToastOptions, ToastTone } from '../utils/userFeedback';
import {
  MAX_CACHED_MESSAGES_PER_THREAD,
  MAX_MEMORY_THREAD_CACHE,
  mergeMembersMonotonicWithWatermarks
} from './chatMessageDomain';

export const E2EE_CONVS_STORAGE_KEY = 'pulseim_e2ee_convs';
export const E2EE_CONVS_STORAGE_PREFIX = 'pulseim_e2ee_convs_';

function normalizeE2eeConvsMap(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k && v === true) {
      out[k] = true;
    }
  }
  return out;
}

export function e2eeConvsStorageKeyForUser(userId?: string | null): string {
  const clean = userId ? String(userId).trim() : '';
  return clean ? `${E2EE_CONVS_STORAGE_PREFIX}${clean}` : '';
}

/**
 * 按账号隔离读取端到端加密会话开关；首次加载时兼容迁移旧版全局键并清理旧键防跨账号污染。
 */
export function loadE2eeEnabledConvsForUser(userId?: string | null): Record<string, boolean> {
  const scopedKey = e2eeConvsStorageKeyForUser(userId);
  if (!scopedKey || typeof localStorage === 'undefined') return {};
  try {
    const scopedRaw = localStorage.getItem(scopedKey);
    if (scopedRaw !== null) {
      return normalizeE2eeConvsMap(safeJsonParse<Record<string, boolean>>(scopedRaw, {}));
    }
    const legacyRaw = localStorage.getItem(E2EE_CONVS_STORAGE_KEY);
    if (legacyRaw !== null) {
      const migrated = normalizeE2eeConvsMap(safeJsonParse<Record<string, boolean>>(legacyRaw, {}));
      localStorage.setItem(scopedKey, JSON.stringify(migrated));
      localStorage.removeItem(E2EE_CONVS_STORAGE_KEY);
      return migrated;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

export function saveE2eeEnabledConvsForUser(
  userId: string | null | undefined,
  nextMap: Record<string, boolean>
): void {
  const scopedKey = e2eeConvsStorageKeyForUser(userId);
  if (!scopedKey || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(scopedKey, JSON.stringify(normalizeE2eeConvsMap(nextMap)));
    localStorage.removeItem(E2EE_CONVS_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export interface MemoryThreadEntry {
  messages: ChatMessage[];
  hasMoreHistory: boolean;
  pins?: PinnedMessage[];
  members?: ConversationMember[];
}

export type ToastBridgeFn = (text: string, type: ToastTone, options?: ToastOptions) => void;
export type RtcSignalListener = (signal: RtcSignalPayload) => void;

export const terminatedAgentTasks = new Map<string, number>();
export const cancelAgentTimers = new Map<string, number>();
export const sendTimeoutTimers = new Map<string, number>();
export const memoryThreadCache = new Map<string, MemoryThreadEntry>();
export const pendingReadWatermarks = new Map<string, Map<string, number>>();

export function clearSendTimeoutTimer(clientMsgId: string): void {
  const timer = sendTimeoutTimers.get(clientMsgId);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    sendTimeoutTimers.delete(clientMsgId);
  }
}

let toastBridge: ToastBridgeFn | null = null;
const queuedToasts: Array<{ text: string; type: ToastTone; options?: ToastOptions }> = [];
const rtcSignalListeners = new Set<RtcSignalListener>();

export function registerRtcSignalListener(fn: RtcSignalListener): () => void {
  rtcSignalListeners.add(fn);
  return () => rtcSignalListeners.delete(fn);
}

export function emitRtcSignal(signal: RtcSignalPayload): void {
  rtcSignalListeners.forEach((fn) => fn(signal));
}

export function registerToastBridge(fn: ToastBridgeFn | null): void {
  toastBridge = fn;
  if (fn && queuedToasts.length > 0) {
    while (queuedToasts.length > 0) {
      const next = queuedToasts.shift();
      if (next) fn(next.text, next.type, next.options);
    }
  }
}

export function dispatchToast(text: string, type: ToastTone = 'info', options?: ToastOptions): void {
  if (toastBridge) {
    toastBridge(text, type, options);
  } else {
    queuedToasts.push({ text, type, options });
  }
}

export function markAgentTaskTerminated(taskId: string): void {
  const now = Date.now();
  terminatedAgentTasks.set(taskId, now);
  const timer = cancelAgentTimers.get(taskId);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    cancelAgentTimers.delete(taskId);
  }
  if (terminatedAgentTasks.size > 64) {
    for (const [k, ts] of terminatedAgentTasks.entries()) {
      if (now - ts > 5 * 60_000) {
        terminatedAgentTasks.delete(k);
      }
    }
  }
}

export function recordReadWatermark(convId: string, userId: string, lastReadSeq: number): void {
  const seq = Number(lastReadSeq || 0);
  if (!convId || !userId || seq <= 0) return;
  let byUser = pendingReadWatermarks.get(convId);
  if (!byUser) {
    byUser = new Map<string, number>();
    pendingReadWatermarks.set(convId, byUser);
  }
  const prev = byUser.get(userId) || 0;
  if (seq > prev) {
    byUser.set(userId, seq);
  }
}

export function mergeMembersMonotonic(
  convId: string,
  prevMembers: ConversationMember[] | undefined,
  incoming: ConversationMember[]
): ConversationMember[] {
  return mergeMembersMonotonicWithWatermarks(
    pendingReadWatermarks.get(convId),
    prevMembers,
    incoming
  );
}

export function writeMemoryThreadCache(convId: string, patch: Partial<MemoryThreadEntry>): void {
  if (!convId) return;
  const prev = memoryThreadCache.get(convId);
  const rawMsgs = patch.messages ?? prev?.messages ?? [];
  const trimmed = rawMsgs.length > MAX_CACHED_MESSAGES_PER_THREAD;
  const boundedMsgs = trimmed ? rawMsgs.slice(-MAX_CACHED_MESSAGES_PER_THREAD) : rawMsgs;
  memoryThreadCache.delete(convId);
  memoryThreadCache.set(convId, {
    messages: boundedMsgs,
    hasMoreHistory: trimmed ? true : (patch.hasMoreHistory ?? prev?.hasMoreHistory ?? true),
    pins: patch.pins !== undefined ? patch.pins : prev?.pins,
    members: patch.members !== undefined ? patch.members : prev?.members
  });
  while (memoryThreadCache.size > MAX_MEMORY_THREAD_CACHE) {
    const oldestKey = memoryThreadCache.keys().next().value;
    if (!oldestKey) break;
    memoryThreadCache.delete(oldestKey);
  }
}

export function clearChatRuntimeCaches(): void {
  memoryThreadCache.clear();
  pendingReadWatermarks.clear();
  terminatedAgentTasks.clear();
  for (const t of cancelAgentTimers.values()) {
    window.clearTimeout(t);
  }
  cancelAgentTimers.clear();
  for (const t of sendTimeoutTimers.values()) {
    window.clearTimeout(t);
  }
  sendTimeoutTimers.clear();
}

export function formatWsLabel(url: string): string {
  if (url.includes('9002')) return 'gateway-2 :9002';
  if (url.includes('9001')) return 'gateway-1 :9001';
  return '云端安全网关';
}

export function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
