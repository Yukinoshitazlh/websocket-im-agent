/**
 * 脉信 PulseIM 运行时环境检测、服务器地址解耦与桌面端桥接工具
 * - Web 浏览器同源部署：默认空 BaseUrl（走同源相对路径 /api、/uploads），零侵入现有部署；
 * - Tauri 2 桌面客户端：自动识别 tauri:// / tauri.localhost，支持可配置云端/私有服务器地址，
 *   并将登录态持久化到 localStorage（重开软件免重登）。
 */

const SERVER_URL_STORAGE_KEY = 'pulseim_server_url';
const CUSTOM_WS_URL_STORAGE_KEY = 'pulseim_ws_url';
const AUTH_TOKEN_KEY = 'im_token';
const AUTH_USER_KEY = 'im_user';

export const DEFAULT_DESKTOP_SERVER_URL = 'http://127.0.0.1:8080';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.__TAURI_INTERNALS__ ||
      window.__TAURI__ ||
      window.location.protocol === 'tauri:' ||
      window.location.hostname === 'tauri.localhost'
  );
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProto.replace(/\/+$/, '');
}

export function normalizeWsUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export function getConfiguredServerBaseUrl(): string {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(SERVER_URL_STORAGE_KEY);
    if (saved && saved.trim()) {
      return normalizeBaseUrl(saved);
    }
  }
  const envUrl = (import.meta as any).env?.VITE_API_BASE_URL as string | undefined;
  if (envUrl && envUrl.trim()) {
    return normalizeBaseUrl(envUrl);
  }
  if (isTauriRuntime()) {
    return DEFAULT_DESKTOP_SERVER_URL;
  }
  return '';
}

export function getConfiguredCustomWsUrl(): string {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(CUSTOM_WS_URL_STORAGE_KEY);
    if (saved && saved.trim()) {
      return normalizeWsUrl(saved);
    }
  }
  const envWs = (import.meta as any).env?.VITE_WS_URL as string | undefined;
  if (envWs && envWs.trim()) {
    return normalizeWsUrl(envWs);
  }
  return '';
}

export function saveServerEndpoints(serverUrl: string, customWsUrl = ''): {
  serverUrl: string;
  wsUrl: string;
} {
  const normalizedServer = normalizeBaseUrl(serverUrl);
  const normalizedWs = normalizeWsUrl(customWsUrl);
  if (typeof localStorage !== 'undefined') {
    if (normalizedServer) {
      localStorage.setItem(SERVER_URL_STORAGE_KEY, normalizedServer);
    } else {
      localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    }
    if (normalizedWs) {
      localStorage.setItem(CUSTOM_WS_URL_STORAGE_KEY, normalizedWs);
    } else {
      localStorage.removeItem(CUSTOM_WS_URL_STORAGE_KEY);
    }
  }
  return {
    serverUrl: getConfiguredServerBaseUrl(),
    wsUrl: resolveDefaultWsUrl()
  };
}

export function isLocalDevTarget(): boolean {
  if (typeof window === 'undefined') return true;
  const serverBase = getConfiguredServerBaseUrl();
  if (serverBase) {
    try {
      const parsed = new URL(serverBase);
      return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    } catch {
      return false;
    }
  }
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

export function resolveApiUrl(path: string): string {
  if (!path) return path;
  if (/^https?:\/\//i.test(path)) return path;
  const base = getConfiguredServerBaseUrl();
  if (!base) return path;
  return path.startsWith('/') ? `${base}${path}` : `${base}/${path}`;
}

export function resolveAssetUrl(url?: string | null): string {
  if (!url) return '';
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  const base = getConfiguredServerBaseUrl();
  if (!base) return url;
  return url.startsWith('/') ? `${base}${url}` : `${base}/${url}`;
}

export function deriveWsUrlFromServerBase(serverBase: string): string {
  if (!serverBase) return '';
  try {
    const parsed = new URL(serverBase);
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const isLocalHost = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    // 本地开发态 im-server 运行在 :8080，Netty 网关默认运行在 :9001
    if (isLocalHost && (parsed.port === '8080' || parsed.port === '5173')) {
      return `ws://${parsed.hostname}:9001/ws`;
    }
    return `${wsProtocol}//${parsed.host}/ws`;
  } catch {
    return '';
  }
}

export function resolveDefaultWsUrl(): string {
  const custom = getConfiguredCustomWsUrl();
  if (custom) return custom;

  const serverBase = getConfiguredServerBaseUrl();
  if (serverBase) {
    const derived = deriveWsUrlFromServerBase(serverBase);
    if (derived) return derived;
  }

  if (typeof window !== 'undefined' && !isTauriRuntime()) {
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${window.location.host}/ws`;
    }
  }
  return 'ws://127.0.0.1:9001/ws';
}

/**
 * 桌面端持久化登录态到 localStorage（重启应用免重登）；
 * 浏览器端沿用 sessionStorage（支持同浏览器多标签页登录不同账号联调）。
 */
function getAuthStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  return isTauriRuntime() ? window.localStorage : window.sessionStorage;
}

export function readStoredToken(): string {
  try {
    return getAuthStorage()?.getItem(AUTH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function readStoredUserRaw(): string | null {
  try {
    return getAuthStorage()?.getItem(AUTH_USER_KEY) || null;
  } catch {
    return null;
  }
}

export function persistAuthToken(token: string): void {
  try {
    getAuthStorage()?.setItem(AUTH_TOKEN_KEY, token);
  } catch {
    // ignore storage errors
  }
}

export function persistAuthUserRaw(rawJson: string): void {
  try {
    getAuthStorage()?.setItem(AUTH_USER_KEY, rawJson);
  } catch {
    // ignore storage errors
  }
}

export function clearStoredAuthSession(): void {
  try {
    if (isTauriRuntime()) {
      window.localStorage.removeItem(AUTH_TOKEN_KEY);
      window.localStorage.removeItem(AUTH_USER_KEY);
    } else {
      window.sessionStorage.removeItem(AUTH_TOKEN_KEY);
      window.sessionStorage.removeItem(AUTH_USER_KEY);
      window.sessionStorage.removeItem('im_ws_url');
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * 在 Tauri 桌面端将主窗口唤起到前台聚焦
 */
export async function focusDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    if (typeof window !== 'undefined') window.focus();
    return;
  }
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    await win.unminimize();
    await win.show();
    await win.setFocus();
  } catch {
    // ignore when window API unavailable
  }
}

/**
 * 同步未读消息数到桌面端窗口标题 / 任务栏角标与托盘提示
 */
export async function syncDesktopUnreadCount(count: number): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('sync_unread_badge', { count });
  } catch {
    // fallback silently if native command not present
  }
}

/**
 * 使用系统默认浏览器打开外部链接或附件下载 URL
 */
export async function openExternalResource(url: string): Promise<boolean> {
  const resolved = resolveAssetUrl(url);
  if (!resolved) return false;
  if (!isTauriRuntime()) {
    window.open(resolved, '_blank', 'noopener,noreferrer');
    return true;
  }
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(resolved);
    return true;
  } catch {
    window.open(resolved, '_blank', 'noopener,noreferrer');
    return true;
  }
}
