/**
 * 脉信 PulseIM 运行时环境检测、多端设备标识、系统密钥链桥接、无边框窗口控制与更新/日志工具
 */

const SERVER_URL_STORAGE_KEY = 'pulseim_server_url';
const CUSTOM_WS_URL_STORAGE_KEY = 'pulseim_ws_url';
const AUTH_TOKEN_KEY = 'im_token';
const AUTH_REFRESH_KEY = 'im_refresh_token';
const AUTH_USER_KEY = 'im_user';
const LAST_LOGIN_PROFILE_KEY = 'pulseim_last_login_profile';
const DEVICE_ID_KEY = 'pulseim_device_id';

export interface LastLoginProfile {
  account: string;
  nickname: string;
  username: string;
  avatar?: string | null;
  rememberSession?: boolean;
}

export function readLastLoginProfile(): LastLoginProfile | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_LOGIN_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastLoginProfile> | null;
    if (!parsed || !parsed.account) return null;
    return {
      account: String(parsed.account),
      nickname: String(parsed.nickname || parsed.username || parsed.account),
      username: String(parsed.username || parsed.account),
      avatar: parsed.avatar ?? null,
      rememberSession: parsed.rememberSession !== false
    };
  } catch {
    return null;
  }
}

export function saveLastLoginProfile(profile: LastLoginProfile): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_LOGIN_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // ignore storage errors
  }
}

export function clearLastLoginProfile(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(LAST_LOGIN_PROFILE_KEY);
  } catch {
    // ignore
  }
}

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

export interface ClientDeviceIdentity {
  deviceId: string;
  platform: 'DESKTOP' | 'WEB' | 'MOBILE';
  deviceName: string;
}

export function getOrCreateDeviceIdentity(): ClientDeviceIdentity {
  const isDesktop = isTauriRuntime();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isMobile = !isDesktop && /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const platform: 'DESKTOP' | 'WEB' | 'MOBILE' = isDesktop ? 'DESKTOP' : isMobile ? 'MOBILE' : 'WEB';

  let deviceId = '';
  try {
    // Web 端使用 sessionStorage 优先允许同浏览器多标签页模拟不同设备，Desktop 用 localStorage 持久固定设备 ID
    const store = isDesktop ? window.localStorage : window.localStorage;
    deviceId = store.getItem(DEVICE_ID_KEY) || '';
    if (!deviceId) {
      const rand =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
          : Math.random().toString(36).slice(2) + Date.now().toString(36);
      deviceId = `${platform.toLowerCase()}-${rand}`;
      store.setItem(DEVICE_ID_KEY, deviceId);
    }
  } catch {
    deviceId = `${platform.toLowerCase()}-${Date.now()}`;
  }

  let deviceName = 'Web 浏览器';
  if (isDesktop) {
    if (/Windows/i.test(ua)) deviceName = 'PulseIM Windows 桌面端';
    else if (/Macintosh|Mac OS/i.test(ua)) deviceName = 'PulseIM macOS 桌面端';
    else deviceName = 'PulseIM Linux 桌面端';
  } else if (isMobile) {
    deviceName = /iPhone|iPad/i.test(ua) ? 'iOS 移动浏览器' : 'Android 移动浏览器';
  } else {
    if (/Edg\//i.test(ua)) deviceName = 'Edge 浏览器';
    else if (/Chrome\//i.test(ua)) deviceName = 'Chrome 浏览器';
    else if (/Firefox\//i.test(ua)) deviceName = 'Firefox 浏览器';
    else if (/Safari\//i.test(ua)) deviceName = 'Safari 浏览器';
  }

  return { deviceId, platform, deviceName };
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
  const trimmed = url.trim();
  if (!trimmed) return '';
  const compact = trimmed.replace(/[\u0000-\u001F\u007F\s]+/g, '');
  if (/^(javascript:|vbscript:|data:text\/html)/i.test(compact)) {
    return '';
  }
  if (/^(https?:|data:image\/|blob:)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('//')) return '';
  const base = getConfiguredServerBaseUrl();
  if (!base) return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return trimmed.startsWith('/') ? `${base}${trimmed}` : `${base}/${trimmed}`;
}

export function deriveWsUrlFromServerBase(serverBase: string): string {
  if (!serverBase) return '';
  try {
    const parsed = new URL(serverBase);
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const isLocalHost = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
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

function getAuthStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  return isTauriRuntime() ? window.localStorage : window.sessionStorage;
}

export function readStoredToken(): string {
  try {
    return (
      getAuthStorage()?.getItem(AUTH_TOKEN_KEY) ||
      (typeof window !== 'undefined' ? window.sessionStorage.getItem(AUTH_TOKEN_KEY) || '' : '')
    );
  } catch {
    return '';
  }
}

export function readStoredRefreshTokenSync(): string {
  try {
    return getAuthStorage()?.getItem(AUTH_REFRESH_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * 桌面端优先从系统密钥链（Windows 凭据管理器 / macOS Keychain）读取 Refresh Token
 */
export async function loadSecureRefreshToken(): Promise<string> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const secret = await invoke<string | null>('read_secure_secret', { key: AUTH_REFRESH_KEY });
      if (secret && secret.trim()) {
        return secret.trim();
      }
    } catch {
      // fallback to localStorage if OS keyring unavailable
    }
  }
  return readStoredRefreshTokenSync();
}

export async function persistSecureRefreshToken(refreshToken: string): Promise<void> {
  if (!refreshToken) return;
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('store_secure_secret', { key: AUTH_REFRESH_KEY, value: refreshToken });
      // 成功写入系统密钥链后，不在 localStorage 保留明文 Refresh Token
      window.localStorage.removeItem(AUTH_REFRESH_KEY);
      return;
    } catch {
      // fallback silently if keyring unavailable
    }
  }
  try {
    getAuthStorage()?.setItem(AUTH_REFRESH_KEY, refreshToken);
  } catch {
    // ignore storage errors
  }
}

export async function clearSecureRefreshToken(): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('delete_secure_secret', { key: AUTH_REFRESH_KEY });
    } catch {
      // ignore
    }
  }
  try {
    window.localStorage.removeItem(AUTH_REFRESH_KEY);
    window.sessionStorage.removeItem(AUTH_REFRESH_KEY);
  } catch {
    // ignore
  }
}

export function readStoredUserRaw(): string | null {
  try {
    return (
      getAuthStorage()?.getItem(AUTH_USER_KEY) ||
      (typeof window !== 'undefined' ? window.sessionStorage.getItem(AUTH_USER_KEY) : null)
    );
  } catch {
    return null;
  }
}

export function persistAuthToken(token: string, remember = true): void {
  try {
    if (!remember && typeof window !== 'undefined') {
      window.localStorage.removeItem(AUTH_TOKEN_KEY);
      window.sessionStorage.setItem(AUTH_TOKEN_KEY, token);
      return;
    }
    getAuthStorage()?.setItem(AUTH_TOKEN_KEY, token);
  } catch {
    // ignore storage errors
  }
}

export function persistAuthUserRaw(rawJson: string, remember = true): void {
  try {
    if (!remember && typeof window !== 'undefined') {
      window.localStorage.removeItem(AUTH_USER_KEY);
      window.sessionStorage.setItem(AUTH_USER_KEY, rawJson);
      return;
    }
    getAuthStorage()?.setItem(AUTH_USER_KEY, rawJson);
  } catch {
    // ignore storage errors
  }
}

export function clearStoredAuthSession(opts?: { keepRefreshToken?: boolean }): void {
  const keepRefresh = Boolean(opts?.keepRefreshToken);
  try {
    window.localStorage.removeItem(AUTH_TOKEN_KEY);
    window.localStorage.removeItem(AUTH_USER_KEY);
    window.sessionStorage.removeItem(AUTH_TOKEN_KEY);
    window.sessionStorage.removeItem(AUTH_USER_KEY);
    if (!keepRefresh) {
      window.localStorage.removeItem(AUTH_REFRESH_KEY);
      window.sessionStorage.removeItem(AUTH_REFRESH_KEY);
    }
    if (!isTauriRuntime()) {
      window.sessionStorage.removeItem('im_ws_url');
    }
  } catch {
    // ignore storage errors
  }
  if (!keepRefresh) {
    void clearSecureRefreshToken();
  }
}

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
    // ignore
  }
}

export async function minimizeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().minimize();
  } catch {
    // ignore
  }
}

export async function toggleMaximizeDesktopWindow(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    const maximized = await win.isMaximized();
    if (maximized) {
      await win.unmaximize();
      return false;
    }
    await win.maximize();
    return true;
  } catch {
    return false;
  }
}

export async function closeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().close();
  } catch {
    // ignore
  }
}

export function getPopoutConversationIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('popout');
    return id && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

export function isRtcWindowFromUrl(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('rtc') === '1';
  } catch {
    return false;
  }
}

export async function openDesktopRtcWindow(
  title = '脉信通话',
  width = 360,
  height = 540
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_rtc_call_window', { title, width, height });
    return true;
  } catch {
    return false;
  }
}

export async function setDesktopWindowFullscreen(fullscreen: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setFullscreen(fullscreen);
    return true;
  } catch {
    return false;
  }
}

export async function isDesktopWindowFullscreen(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    return await getCurrentWindow().isFullscreen();
  } catch {
    return false;
  }
}

export async function openDesktopChatPopout(
  convId: string,
  title: string,
  screenX?: number,
  screenY?: number
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_chat_popout', {
      convId,
      title,
      x: typeof screenX === 'number' && Number.isFinite(screenX) ? Math.round(screenX) : null,
      y: typeof screenY === 'number' && Number.isFinite(screenY) ? Math.round(screenY) : null
    });
    return true;
  } catch {
    return false;
  }
}

export async function setDesktopWindowAlwaysOnTop(pinned: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setAlwaysOnTop(pinned);
    return true;
  } catch {
    return false;
  }
}

export async function startDesktopWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  } catch {
    // ignore
  }
}

export async function setDesktopMainWindowMode(
  mode: 'auth' | 'workbench',
  opts?: { width?: number; height?: number; recenter?: boolean }
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { Effect, EffectState, getCurrentWindow, LogicalSize } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    if (mode === 'auth') {
      const w = Math.max(340, Math.min(520, Math.round(opts?.width ?? 368)));
      const h = Math.max(440, Math.min(760, Math.round(opts?.height ?? 508)));
      try {
        if (await win.isMaximized()) {
          await win.unmaximize();
        }
      } catch {
        // ignore
      }
      await win.setMinSize(new LogicalSize(340, 440)).catch(() => {});
      await win.setResizable(false).catch(() => {});
      await win.setSize(new LogicalSize(w, h)).catch(() => {});
      await win
        .setEffects({
          effects: [Effect.Acrylic, Effect.Mica, Effect.UnderWindowBackground],
          state: EffectState.Active,
          radius: 20
        })
        .catch(() => {});
      if (opts?.recenter !== false) {
        await win.center().catch(() => {});
      }
    } else {
      const w = Math.max(920, Math.min(2400, Math.round(opts?.width ?? 1240)));
      const h = Math.max(620, Math.min(1600, Math.round(opts?.height ?? 820)));
      await win.clearEffects().catch(() => {});
      await win.setResizable(true).catch(() => {});
      await win.setMinSize(new LogicalSize(920, 620)).catch(() => {});
      await win.setSize(new LogicalSize(w, h)).catch(() => {});
      if (opts?.recenter !== false) {
        await win.center().catch(() => {});
      }
    }
  } catch {
    // ignore
  }
}

export async function emitDesktopEvent(event: string, payload: unknown): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { emit } = await import('@tauri-apps/api/event');
    await emit(event, payload);
  } catch {
    // ignore
  }
}

export async function listenDesktopEvent<T>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  try {
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<T>(event, (ev) => {
      handler(ev.payload);
    });
    return unlisten;
  } catch {
    return () => {};
  }
}

export async function syncDesktopUnreadCount(count: number): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('sync_unread_badge', { count });
  } catch {
    // ignore
  }
}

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

export interface DirectDownloadResult {
  fileName: string;
  savedPath?: string;
}

function inferDownloadFileName(url: string, preferredName?: string, contentDisposition?: string | null): string {
  const cleanPreferred = (preferredName || '').trim();
  if (cleanPreferred) return cleanPreferred;

  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1].trim());
      } catch {
        // ignore decode error
      }
    }
    const asciiMatch = contentDisposition.match(/filename="?([^";]+)"?/i);
    if (asciiMatch?.[1]) {
      return asciiMatch[1].trim();
    }
  }

  try {
    const parsed = new URL(url, window.location.origin);
    const seg = parsed.pathname.split('/').pop();
    if (seg) return decodeURIComponent(seg);
  } catch {
    // ignore URL parse error
  }
  return 'download';
}

function triggerBrowserBlobDownload(bytes: Uint8Array<ArrayBuffer>, fileName: string): void {
  // 使用 application/octet-stream 强制浏览器/WebView2 直接触发本地下载，而非新标签预览
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
}

/**
 * 直接下载文件到本地（不跳转外部浏览器、不新开预览标签页）：
 * - 桌面端优先通过原生 Tauri 命令直接写入系统「下载」目录并返回绝对路径；
 * - Web 端或旧版桌面壳自动走内存 Blob + <a download> 直接触发原生下载。
 */
export async function downloadFileDirectly(
  url: string,
  fileName?: string,
  onProgress?: (percent: number) => void
): Promise<DirectDownloadResult> {
  const resolved = resolveAssetUrl(url);
  if (!resolved) {
    throw new Error('文件链接无效');
  }

  const res = await fetch(resolved, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`下载失败（HTTP ${res.status}）`);
  }

  const finalName = inferDownloadFileName(resolved, fileName, res.headers.get('Content-Disposition'));
  const totalBytes = Number(res.headers.get('Content-Length') || 0);

  let bytes: Uint8Array<ArrayBuffer>;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        received += value.byteLength;
        if (totalBytes > 0 && onProgress) {
          onProgress(Math.min(99, Math.round((received / totalBytes) * 100)));
        }
      }
    }
    const merged = new Uint8Array(new ArrayBuffer(received));
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    bytes = merged;
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  onProgress?.(100);

  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const savedPath = await invoke<string>('save_file_to_downloads', bytes, {
        headers: {
          'x-file-name': encodeURIComponent(finalName)
        }
      });
      return { fileName: finalName, savedPath };
    } catch {
      // 兼容尚未重新打包原生壳的旧版 Tauri：回退至 WebView2 内置 Blob 直下（同样不跳外部浏览器）
    }
  }

  triggerBrowserBlobDownload(bytes, finalName);
  return { fileName: finalName };
}

export async function getDesktopAppVersion(): Promise<string> {
  if (!isTauriRuntime()) return '4.2.2-web';
  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    return await getVersion();
  } catch {
    return '4.2.2';
  }
}

export interface DesktopUpdateProgress {
  percent: number;
  downloaded: number;
  total: number;
}

export interface DesktopUpdateResult {
  available: boolean;
  currentVersion?: string;
  version?: string;
  body?: string;
  install?: (onProgress?: (progress: DesktopUpdateProgress) => void) => Promise<void>;
}

/**
 * 复用官方 tauri-plugin-updater 检查 GitHub Releases 最新版本并支持热更新重启
 */
export async function checkDesktopUpdate(): Promise<DesktopUpdateResult> {
  const currentVersion = await getDesktopAppVersion();
  if (!isTauriRuntime()) return { available: false, currentVersion };
  const { check } = await import('@tauri-apps/plugin-updater');
  const update = await check();
  if (!update) {
    return { available: false, currentVersion };
  }
  return {
    available: true,
    currentVersion,
    version: update.version,
    body: update.body || '',
    install: async (onProgress) => {
      let downloaded = 0;
      let total = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength || 0;
          onProgress?.({ percent: 0, downloaded: 0, total });
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength;
          const percent = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0;
          onProgress?.({ percent, downloaded, total });
        } else if (event.event === 'Finished') {
          onProgress?.({ percent: 100, downloaded: total || downloaded, total: total || downloaded });
        }
      });
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    }
  };
}

/**
 * 导出客户端诊断日志（桌面端打包本地 tauri-plugin-log 滚动日志；Web 端导出运行时环境报告）
 */
export async function exportDiagnosticLogs(extraSummary: Record<string, unknown> = {}): Promise<string> {
  let nativeLogs = '';
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      nativeLogs = (await invoke<string>('collect_diagnostic_logs')) || '';
    } catch {
      nativeLogs = '(无法读取原生日志文件)';
    }
  }
  const report = [
    '=== PulseIM Diagnostic Report ===',
    `Time: ${new Date().toISOString()}`,
    `Runtime: ${isTauriRuntime() ? 'Tauri 2 Desktop' : 'Web Browser'}`,
    `UserAgent: ${typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'}`,
    `ServerBaseUrl: ${getConfiguredServerBaseUrl() || '(same-origin)'}`,
    `Summary: ${JSON.stringify(extraSummary, null, 2)}`,
    '',
    '=== Native Logs (tail) ===',
    nativeLogs || '(暂无原生日志记录)'
  ].join('\n');

  const blob = new Blob([report], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pulseim-diagnostic-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return a.download;
}

export async function logDesktopInfo(msg: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { info } = await import('@tauri-apps/plugin-log');
    await info(msg);
  } catch {
    // ignore
  }
}
