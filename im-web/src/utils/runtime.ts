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

let lastRawServerUrl: string | null | undefined = undefined;
let lastNormalizedServerUrl = '';

export function getConfiguredServerBaseUrl(): string {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(SERVER_URL_STORAGE_KEY);
    if (saved && saved.trim()) {
      if (saved === lastRawServerUrl) {
        return lastNormalizedServerUrl;
      }
      lastRawServerUrl = saved;
      lastNormalizedServerUrl = normalizeBaseUrl(saved);
      return lastNormalizedServerUrl;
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

const MAX_ASSET_URL_CACHE_ENTRIES = 256;
// 与 serverBase 无关的绝对地址 / 拦截结果缓存（避免频繁触碰 localStorage）
const staticAssetUrlCache = new Map<string, string>();
// 依赖 serverBase 的相对路径缓存（按 base 自动失效）
const relAssetUrlCache = new Map<string, string>();
let assetUrlCacheBase = '';

function putBoundedUrlCache(cache: Map<string, string>, key: string, val: string): void {
  if (cache.size >= MAX_ASSET_URL_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, val);
}

function classifyAndResolveAssetUrl(
  url: string,
  getBase: () => string
): { resolved: string; dependsOnBase: boolean } {
  const trimmed = url.trim();
  const len = trimmed.length;
  if (len === 0) return { resolved: '', dependsOnBase: false };

  // 单遍 charCode 扫描：拦截内嵌 ASCII 控制字符并定位首个 ':' 与是否含空白（零正则/零拷贝快路径）
  let colonIdx = -1;
  let hasWhitespace = false;
  for (let i = 0; i < len; i++) {
    const c = trimmed.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) {
      return { resolved: '', dependsOnBase: false };
    }
    if (c === 0x20) {
      hasWhitespace = true;
    } else if (colonIdx === -1 && c === 58 /* ':' */) {
      colonIdx = i;
    }
  }

  // 协议相对链接直接拦截（含 '//evil.com' 与 WHATWG 浏览器等价反斜杠 '/\evil.com'）
  if (trimmed.charCodeAt(0) === 47 /* '/' */ && len > 1 && (trimmed.charCodeAt(1) === 47 || trimmed.charCodeAt(1) === 92)) {
    return { resolved: '', dependsOnBase: false };
  }

  // 无冒号的纯路径：直接拼接基础地址（零协议正则开销）
  if (colonIdx === -1) {
    const base = getBase();
    const resolved = !base
      ? trimmed.charCodeAt(0) === 47
        ? trimmed
        : `/${trimmed}`
      : trimmed.charCodeAt(0) === 47
        ? `${base}${trimmed}`
        : `${base}/${trimmed}`;
    return { resolved, dependsOnBase: true };
  }

  // 含冒号时检查是否具有显式协议前缀 [A-Za-z][A-Za-z0-9+.-]*:
  const schemeRaw = hasWhitespace ? trimmed.slice(0, colonIdx).replace(/\s+/g, '') : trimmed.slice(0, colonIdx);
  let isExplicitScheme = schemeRaw.length > 0;
  if (isExplicitScheme) {
    const f0 = schemeRaw.charCodeAt(0);
    isExplicitScheme = (f0 >= 65 && f0 <= 90) || (f0 >= 97 && f0 <= 122);
    for (let i = 1; isExplicitScheme && i < schemeRaw.length; i++) {
      const ch = schemeRaw.charCodeAt(i);
      isExplicitScheme =
        (ch >= 65 && ch <= 90) ||
        (ch >= 97 && ch <= 122) ||
        (ch >= 48 && ch <= 57) ||
        ch === 43 ||
        ch === 45 ||
        ch === 46;
    }
  }

  if (isExplicitScheme) {
    const scheme = schemeRaw.toLowerCase();
    if ((scheme === 'https' || scheme === 'http') && !hasWhitespace) {
      if (trimmed.charCodeAt(colonIdx + 1) === 47 && trimmed.charCodeAt(colonIdx + 2) === 47) {
        return { resolved: trimmed, dependsOnBase: false };
      }
      return { resolved: '', dependsOnBase: false };
    }
    if (scheme === 'data') {
      const compact = hasWhitespace ? trimmed.replace(/\s+/g, '') : trimmed;
      const lower = compact.toLowerCase();
      if (lower.startsWith('data:image/') && !lower.startsWith('data:image/svg') && lower.indexOf(';', 11) > 11) {
        return { resolved: trimmed, dependsOnBase: false };
      }
      return { resolved: '', dependsOnBase: false };
    }
    if (scheme === 'blob' && !hasWhitespace) {
      const rest = trimmed.slice(colonIdx + 1).toLowerCase();
      if (
        (rest.startsWith('https://') && rest.length > 8) ||
        (rest.startsWith('http://') && rest.length > 7) ||
        (rest.startsWith('tauri://') && rest.length > 8)
      ) {
        return { resolved: trimmed, dependsOnBase: false };
      }
      return { resolved: '', dependsOnBase: false };
    }
    // 拦截其余显式未知/高危协议（javascript: / vbscript: / file: / ftp: 等）
    return { resolved: '', dependsOnBase: false };
  }

  // 非协议冒号（例如带冒号的相对路径参数），按站内相对路径处理
  const base = getBase();
  const resolved = !base
    ? trimmed.charCodeAt(0) === 47
      ? trimmed
      : `/${trimmed}`
    : trimmed.charCodeAt(0) === 47
      ? `${base}${trimmed}`
      : `${base}/${trimmed}`;
  return { resolved, dependsOnBase: true };
}

export function resolveAssetUrl(url?: string | null): string {
  if (!url) return '';
  if (url.length <= 2048) {
    const staticHit = staticAssetUrlCache.get(url);
    if (staticHit !== undefined) return staticHit;
  }
  let baseLoaded = false;
  let base = '';
  const getBase = () => {
    if (!baseLoaded) {
      base = getConfiguredServerBaseUrl();
      baseLoaded = true;
      if (base !== assetUrlCacheBase) {
        relAssetUrlCache.clear();
        assetUrlCacheBase = base;
      }
    }
    return base;
  };
  if (url.length <= 2048 && relAssetUrlCache.has(url)) {
    getBase();
    const relHit = relAssetUrlCache.get(url);
    if (relHit !== undefined) return relHit;
  }
  const { resolved, dependsOnBase } = classifyAndResolveAssetUrl(url, getBase);
  if (url.length <= 2048) {
    if (dependsOnBase) {
      putBoundedUrlCache(relAssetUrlCache, url, resolved);
    } else {
      putBoundedUrlCache(staticAssetUrlCache, url, resolved);
    }
  }
  return resolved;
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

export function isDesktopChildWindow(): boolean {
  if (!isTauriRuntime() || typeof window === 'undefined') return false;
  if (Boolean(getPopoutConversationIdFromUrl()) || isRtcWindowFromUrl()) {
    return true;
  }
  const internals = window.__TAURI_INTERNALS__ as
    | { metadata?: { currentWindow?: { label?: string } } }
    | undefined;
  const label = internals?.metadata?.currentWindow?.label;
  return Boolean(label && label !== 'main');
}

export class SecureSecretError extends Error {
  readonly key: string;
  readonly cause?: unknown;

  constructor(key: string, message: string, cause?: unknown) {
    super(message);
    this.name = 'SecureSecretError';
    this.key = key;
    this.cause = cause;
  }
}

export type SecureSecretReadResult =
  | { status: 'found'; value: string }
  | { status: 'missing' }
  | { status: 'error'; error: SecureSecretError };

/**
 * 读取系统安全密钥链，并严格区分「确无记录（null -> missing）」与「系统/IPC 异常（throw -> error）」，
 * 防止密钥链临时锁定或权限拒绝时被静默视作无密钥而覆盖原有凭据/私钥。
 */
export async function readDesktopSecureSecretStatus(key: string): Promise<SecureSecretReadResult> {
  if (!isTauriRuntime()) {
    return { status: 'missing' };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = await invoke<string | null>('read_secure_secret', { key });
    if (typeof raw === 'string' && raw.length > 0) {
      return { status: 'found', value: raw };
    }
    return { status: 'missing' };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err || '未知错误');
    return {
      status: 'error',
      error: new SecureSecretError(key, `系统安全密钥链读取失败（${key}）：${detail}`, err)
    };
  }
}

function getAuthStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  if (isDesktopChildWindow()) return window.sessionStorage;
  return isTauriRuntime() ? window.localStorage : window.sessionStorage;
}

export function readStoredToken(): string {
  try {
    if (isDesktopChildWindow()) {
      return (
        (typeof window !== 'undefined' ? window.sessionStorage.getItem(AUTH_TOKEN_KEY) || '' : '') ||
        (typeof window !== 'undefined' ? window.localStorage.getItem(AUTH_TOKEN_KEY) || '' : '')
      );
    }
    return (
      getAuthStorage()?.getItem(AUTH_TOKEN_KEY) ||
      (typeof window !== 'undefined' ? window.sessionStorage.getItem(AUTH_TOKEN_KEY) || '' : '')
    );
  } catch {
    return '';
  }
}

export function readStoredRefreshTokenSync(): string {
  if (isDesktopChildWindow()) return '';
  try {
    return getAuthStorage()?.getItem(AUTH_REFRESH_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * 桌面端优先从系统密钥链（Windows 凭据管理器 / macOS Keychain）读取 Refresh Token。
 * 子窗（popout-* / rtc-call）严禁直接访问主窗刷新令牌密钥，必须通过事件委托主窗执行续期。
 */
export async function loadSecureRefreshToken(): Promise<string> {
  if (isDesktopChildWindow()) {
    return '';
  }
  if (isTauriRuntime()) {
    const res = await readDesktopSecureSecretStatus(AUTH_REFRESH_KEY);
    if (res.status === 'found' && res.value.trim()) {
      return res.value.trim();
    }
    if (res.status === 'error') {
      const fallback = readStoredRefreshTokenSync();
      if (fallback) return fallback;
      throw res.error;
    }
  }
  return readStoredRefreshTokenSync();
}

export async function persistSecureRefreshToken(refreshToken: string): Promise<void> {
  if (!refreshToken || isDesktopChildWindow()) return;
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
  if (isDesktopChildWindow()) {
    try {
      window.sessionStorage.removeItem(AUTH_REFRESH_KEY);
    } catch {
      // ignore
    }
    return;
  }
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
    if (isDesktopChildWindow()) {
      return (
        (typeof window !== 'undefined' ? window.sessionStorage.getItem(AUTH_USER_KEY) : null) ||
        (typeof window !== 'undefined' ? window.localStorage.getItem(AUTH_USER_KEY) : null)
      );
    }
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
    if (isDesktopChildWindow() && typeof window !== 'undefined') {
      window.sessionStorage.setItem(AUTH_TOKEN_KEY, token);
      return;
    }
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
    if (isDesktopChildWindow() && typeof window !== 'undefined') {
      window.sessionStorage.setItem(AUTH_USER_KEY, rawJson);
      return;
    }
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

/**
 * 桌面端子窗仅写入本窗 sessionStorage，绝不删改与主窗共享的 localStorage，
 * 避免影响 rememberSession=true 场景下的持久化登录态。
 */
export function persistChildWindowSession(token: string, rawUserJson: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.sessionStorage.setItem(AUTH_TOKEN_KEY, token);
    window.sessionStorage.setItem(AUTH_USER_KEY, rawUserJson);
  } catch {
    // ignore storage errors
  }
}

export function clearStoredAuthSession(opts?: { keepRefreshToken?: boolean }): void {
  // 桌面端子窗严禁清理与主窗共享的 localStorage 及 OS 密钥链
  if (isDesktopChildWindow()) {
    try {
      window.sessionStorage.removeItem(AUTH_TOKEN_KEY);
      window.sessionStorage.removeItem(AUTH_USER_KEY);
      window.sessionStorage.removeItem(AUTH_REFRESH_KEY);
    } catch {
      // ignore storage errors
    }
    return;
  }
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

export async function isDesktopRtcWindowOpen(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return Boolean(await invoke<boolean>('is_rtc_window_open'));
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

export async function listenDesktopWindowMaximized(
  handler: (maximized: boolean) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    const report = async () => {
      try {
        handler(await win.isMaximized());
      } catch {
        // ignore
      }
    };
    await report();
    const unlisten = await win.onResized(() => {
      void report();
    });
    return unlisten;
  } catch {
    return () => {};
  }
}

export async function syncDesktopWindowTheme(theme: 'light' | 'dark'): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTheme(theme);
  } catch {
    // ignore
  }
}

export type DesktopResizeDirection =
  | 'East'
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'West';

export async function startDesktopWindowResize(direction: DesktopResizeDirection): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startResizeDragging(direction);
  } catch {
    // ignore
  }
}

let windowModeChain: Promise<void> = Promise.resolve();

export function setDesktopMainWindowMode(
  mode: 'auth' | 'workbench',
  opts?: { width?: number; height?: number; recenter?: boolean }
): Promise<void> {
  if (!isTauriRuntime()) return Promise.resolve();
  // 严格串行化窗口尺寸/居中/可缩放切换，杜绝 App 与 AuthView 并发 IPC 乱序导致登录窗被截断
  const run = async (): Promise<void> => {
    try {
      const { getCurrentWindow, LogicalSize } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const currentTheme =
        typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark'
          ? 'dark'
          : 'light';

      // 关闭 Windows 原生 DWM 阴影与固定 8px Acrylic 雾化层，使底层透明玻璃自由呈现 32px 大圆角与真实清透桌面穿透感
      await win.setShadow(false).catch(() => {});
      await win.clearEffects().catch(() => {});
      await win.setTheme(currentTheme).catch(() => {});

      if (mode === 'auth') {
        // 预留四周 12px 透明阴影安全区（共 +24px），确保 28px 大圆角登录窗柔和投影不被裁切
        const halo = 24;
        const w = Math.max(340, Math.min(520, Math.round(opts?.width ?? 368))) + halo;
        const h = Math.max(440, Math.min(760, Math.round(opts?.height ?? 508))) + halo;
        try {
          if (await win.isMaximized()) {
            await win.unmaximize();
          }
        } catch {
          // ignore
        }
        await win.setMinSize(new LogicalSize(340 + halo, 440 + halo)).catch(() => {});
        await win.setResizable(false).catch(() => {});
        await win.setSize(new LogicalSize(w, h)).catch(() => {});
        if (opts?.recenter !== false) {
          await win.center().catch(() => {});
        }
      } else {
        // 预留四周 14px 透明阴影安全区（共 +28px），保证 32px 大圆角透明底盘完整悬浮
        const halo = 28;
        const w = Math.max(960, Math.min(2400, Math.round(opts?.width ?? 1260))) + halo;
        const h = Math.max(640, Math.min(1600, Math.round(opts?.height ?? 820))) + halo;
        await win.setResizable(true).catch(() => {});
        await win.setMinSize(new LogicalSize(960 + halo, 640 + halo)).catch(() => {});
        await win.setSize(new LogicalSize(w, h)).catch(() => {});
        if (opts?.recenter !== false) {
          await win.center().catch(() => {});
        }
      }
    } catch {
      // ignore
    }
  };
  windowModeChain = windowModeChain.then(run, run);
  return windowModeChain;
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

export async function forwardDesktopToast(
  text: string,
  type: 'info' | 'success' | 'error' = 'info',
  options?: Record<string, unknown>
): Promise<void> {
  if (!text) return;
  await emitDesktopEvent('pulseim:forward-toast', { text, type, options });
}

export async function focusDesktopConversation(conversationId: string): Promise<void> {
  const cid = String(conversationId || '').trim();
  if (!cid) return;
  await emitDesktopEvent('pulseim:focus-conversation', { conversationId: cid });
}

export async function syncDesktopUnreadCount(count: number): Promise<void> {
  if (!isTauriRuntime() || isDesktopChildWindow()) return;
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

const STREAM_DOWNLOAD_BATCH_BYTES = 512 * 1024;

function isMissingTauriCommandError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message || err || '').toLowerCase();
  return msg.includes('not found') && msg.includes('command');
}

function mergeByteChunks(parts: Uint8Array[], totalLength: number): Uint8Array<ArrayBuffer> {
  if (parts.length === 1 && parts[0].buffer instanceof ArrayBuffer && parts[0].byteOffset === 0 && parts[0].byteLength === parts[0].buffer.byteLength) {
    return parts[0] as Uint8Array<ArrayBuffer>;
  }
  const merged = new Uint8Array(new ArrayBuffer(totalLength));
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

/**
 * 直接下载文件到本地（不跳转外部浏览器、不新开预览标签页）：
 * - 桌面端优先通过原生流式分片命令（begin/append/finish_download_file）以 <=512KB 低内存峰值直存系统「下载」目录；
 * - 真实写入/超限错误直接上抛提示，仅在旧版桌面壳缺少原生命令时平滑回退至单次写入或 Blob 下载。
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

  if (isTauriRuntime() && res.body && typeof res.body.getReader === 'function') {
    const { invoke } = await import('@tauri-apps/api/core');
    let downloadId: string | null = null;
    let missingStreamingCmd = false;
    try {
      downloadId = await invoke<string>('begin_download_file', { fileName: finalName });
    } catch (err) {
      if (isMissingTauriCommandError(err)) {
        missingStreamingCmd = true;
      } else {
        await res.body.cancel().catch(() => {});
        throw err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!missingStreamingCmd && downloadId) {
      const reader = res.body.getReader();
      let received = 0;
      let batchParts: Uint8Array[] = [];
      let batchBytes = 0;

      const flushBatch = async () => {
        if (batchBytes === 0) return;
        const payload = mergeByteChunks(batchParts, batchBytes);
        batchParts = [];
        batchBytes = 0;
        await invoke('append_download_chunk', payload, {
          headers: { 'x-download-id': downloadId! }
        });
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            batchParts.push(value);
            batchBytes += value.byteLength;
            received += value.byteLength;
            if (batchBytes >= STREAM_DOWNLOAD_BATCH_BYTES) {
              await flushBatch();
            }
            if (totalBytes > 0 && onProgress) {
              onProgress(Math.min(99, Math.round((received / totalBytes) * 100)));
            }
          }
        }
        await flushBatch();
        const savedPath = await invoke<string>('finish_download_file', { downloadId });
        onProgress?.(100);
        return { fileName: finalName, savedPath };
      } catch (err) {
        await reader.cancel().catch(() => {});
        await invoke('abort_download_file', { downloadId }).catch(() => {});
        throw err instanceof Error ? err : new Error(String(err));
      }
    }
  }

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
    bytes = mergeByteChunks(chunks, received);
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
    } catch (err) {
      if (!isMissingTauriCommandError(err)) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      // 仅在尚未重新打包原生壳的旧版 Tauri 缺少该命令时回退至 Blob 直下
    }
  }

  triggerBrowserBlobDownload(bytes, finalName);
  return { fileName: finalName };
}

export async function getDesktopAppVersion(): Promise<string> {
  if (!isTauriRuntime()) return '4.3.5-web';
  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    return await getVersion();
  } catch {
    return '4.3.5';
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
  dispose?: () => Promise<void>;
}

export type DesktopUpdateInfo = DesktopUpdateResult;

/**
 * 复用官方 tauri-plugin-updater 检查 GitHub Releases 最新版本并支持热更新重启：
 * - 提供幂等 `dispose()` 释放原生 `Update` 资源句柄（rid），杜绝重复检查/重试泄漏；
 * - Windows 平台 `downloadAndInstall()` 会自动拉起 NSIS 安装器并退出主进程；若因用户取消 UAC 等原因
 *   未退出进程，不再盲目调用 `relaunch()`，而是正常返回交由调用方恢复可关闭/可重试态。
 */
export async function checkDesktopUpdate(): Promise<DesktopUpdateResult> {
  const currentVersion = await getDesktopAppVersion();
  if (!isTauriRuntime()) return { available: false, currentVersion };
  const { check } = await import('@tauri-apps/plugin-updater');
  const update = await check();
  if (!update) {
    return { available: false, currentVersion };
  }
  let disposed = false;
  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    try {
      const closable = update as { close?: () => Promise<void> };
      if (typeof closable.close === 'function') {
        await closable.close();
      }
    } catch {
      // ignore native handle close failure
    }
  };
  return {
    available: true,
    currentVersion,
    version: update.version,
    body: update.body || '',
    dispose,
    install: async (onProgress) => {
      if (disposed) {
        throw new Error('更新安装包句柄已释放，请重新检查更新');
      }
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
      const isWindows =
        typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent || '');
      if (!isWindows) {
        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
      }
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

  const fileName = `pulseim-diagnostic-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;

  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const encoded = new TextEncoder().encode(report);
      const savedPath = await invoke<string>('save_file_to_downloads', encoded, {
        headers: {
          'x-file-name': encodeURIComponent(fileName)
        }
      });
      return savedPath || fileName;
    } catch {
      // fallback to browser download below if native command unavailable
    }
  }

  const blob = new Blob([report], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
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
