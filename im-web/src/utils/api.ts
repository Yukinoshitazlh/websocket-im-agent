import type { ApiResult, FileUploadResp } from '../types/im';
import { isDesktopChildWindow, readStoredToken, resolveApiUrl } from './runtime';

export class ApiError extends Error {
  readonly code?: number;
  readonly httpStatus?: number;
  readonly isNetworkError: boolean;

  constructor(
    message: string,
    opts?: { code?: number; httpStatus?: number; isNetworkError?: boolean }
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = opts?.code;
    this.httpStatus = opts?.httpStatus;
    this.isNetworkError = Boolean(opts?.isNetworkError);
  }
}

export type RefreshTokenResult =
  | { status: 'ok'; token: string }
  | { status: 'revoked'; message?: string }
  | { status: 'transient_error'; message?: string };

export type RefreshTokenHandler = (
  failedToken?: string
) => Promise<RefreshTokenResult | string | null>;

let unauthorizedHandler: ((message: string) => void) | null = null;
let refreshTokenHandler: RefreshTokenHandler | null = null;
let activeRefreshPromise: Promise<RefreshTokenResult> | null = null;

const CHUNK_THRESHOLD_BYTES = 4 * 1024 * 1024; // >4MB 自动启用分片上传
const CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 每片 2MB

export function setUnauthorizedHandler(handler: ((message: string) => void) | null) {
  unauthorizedHandler = handler;
}

export function setRefreshTokenHandler(handler: RefreshTokenHandler | null) {
  refreshTokenHandler = handler;
}

function normalizeRefreshResult(raw: RefreshTokenResult | string | null | undefined): RefreshTokenResult {
  if (typeof raw === 'string') {
    return raw.trim() ? { status: 'ok', token: raw.trim() } : { status: 'revoked' };
  }
  if (raw && typeof raw === 'object' && 'status' in raw) {
    if (raw.status === 'ok') {
      return raw.token ? { status: 'ok', token: raw.token } : { status: 'revoked' };
    }
    return raw;
  }
  return { status: 'revoked' };
}

async function runSingleFlightRefresh(failedToken?: string): Promise<RefreshTokenResult> {
  if (!refreshTokenHandler) return { status: 'revoked' };
  if (!activeRefreshPromise) {
    const execute = async (): Promise<RefreshTokenResult> => {
      const invokeHandler = async (): Promise<RefreshTokenResult> => {
        const latest = readStoredToken();
        if (failedToken && latest && latest !== failedToken) {
          return { status: 'ok', token: latest };
        }
        try {
          return normalizeRefreshResult(
            refreshTokenHandler ? await refreshTokenHandler(failedToken) : null
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : '登录续期遇到临时异常，请稍后重试';
          return { status: 'transient_error', message: msg };
        }
      };

      // 桌面端子窗委托主窗刷新，严禁抢占跨窗 Web Lock 避免与主窗刷新流程互锁死锁
      if (isDesktopChildWindow()) {
        return invokeHandler();
      }

      // 主窗 / Web 多标签页间使用 Web Locks 串行协调 Refresh Token 轮换，防止并发使用同一一次性 Refresh Token 互踢
      const navLocks = typeof navigator !== 'undefined' ? (navigator as any).locks : null;
      if (navLocks && typeof navLocks.request === 'function') {
        return navLocks.request('pulseim_auth_refresh_lock', invokeHandler);
      }
      return invokeHandler();
    };
    activeRefreshPromise = execute().finally(() => {
      activeRefreshPromise = null;
    });
  }
  return activeRefreshPromise;
}

/**
 * 暴露单飞刷新入口供桌面主窗处理来自独立子窗（popout-* / rtc-call）的 4010 委托续期请求
 */
export async function requestTokenRefresh(failedToken?: string): Promise<RefreshTokenResult> {
  return runSingleFlightRefresh(failedToken);
}

async function parseApiResponse<T>(res: Response): Promise<ApiResult<T>> {
  const text = await res.text();
  if (!text) {
    if (!res.ok) {
      throw new ApiError(`服务响应异常（HTTP ${res.status}）`, { httpStatus: res.status });
    }
    return { code: 200, message: 'ok', data: undefined as T };
  }
  try {
    return JSON.parse(text) as ApiResult<T>;
  } catch {
    throw new ApiError(
      res.ok ? '服务端响应格式异常' : `服务暂时不可用（HTTP ${res.status}），请稍后重试`,
      { httpStatus: res.status }
    );
  }
}

export async function apiRequest<T>(
  path: string,
  token: string,
  options: RequestInit = {},
  _retryingAfterRefresh = false
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...((options.headers as Record<string, string>) || {})
  };
  if (token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  let res: Response;
  try {
    res = await fetch(resolveApiUrl(path), { ...options, headers });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    const msg = err instanceof Error && err.message ? err.message : '网络连接异常，请稍后重试';
    throw new ApiError(msg, { isNetworkError: true });
  }
  const json = await parseApiResponse<T>(res);
  if (json.code !== 200) {
    // Access Token 过期（4010）：单飞锁静默轮换 Refresh Token 并自动重放当前请求
    if (
      token &&
      json.code === 4010 &&
      !_retryingAfterRefresh &&
      !path.includes('/api/auth/refresh') &&
      refreshTokenHandler
    ) {
      const refreshRes = await runSingleFlightRefresh(token);
      if (refreshRes.status === 'ok' && refreshRes.token) {
        return apiRequest<T>(path, refreshRes.token, options, true);
      }
      if (refreshRes.status === 'transient_error') {
        // 瞬时网络/5xx/超时故障绝不触发强踢登出或清空密钥链
        throw new ApiError(
          refreshRes.message || '网络波动导致登录续期暂未完成，请稍后重试',
          { httpStatus: 503, isNetworkError: true }
        );
      }
      const revokedMsg =
        (refreshRes.status === 'revoked' ? refreshRes.message : undefined) ||
        json.message ||
        '登录状态已失效，请重新登录';
      if (unauthorizedHandler) {
        unauthorizedHandler(revokedMsg);
      }
      throw new ApiError(revokedMsg, { code: 4010, httpStatus: res.status });
    }
    if (token && json.code === 4010 && unauthorizedHandler) {
      unauthorizedHandler(json.message || '登录状态已失效，请重新登录');
    }
    throw new ApiError(json.message || '请求失败', { code: json.code, httpStatus: res.status });
  }
  return json.data;
}

/**
 * 浏览器原生 WebCrypto 计算文件 SHA-256（支持零流量秒传检测）
 */
export async function computeFileSha256(file: File): Promise<string | null> {
  try {
    if (!window.crypto?.subtle) return null;
    // 超大文件跳过全量内存 Hash 以免卡顿，直接走分片上传
    if (file.size > 40 * 1024 * 1024) return null;
    const buffer = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

function sendXhrOnce<T>(
  path: string,
  token: string,
  form: FormData,
  onProgress?: (percent: number) => void
): Promise<{ ok: true; data: T } | { ok: false; code: number; message: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveApiUrl(path), true);
    xhr.timeout = 120_000;
    if (token) {
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    }
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText) as ApiResult<T>;
        if (json.code !== 200) {
          resolve({ ok: false, code: json.code, message: json.message || '文件上传失败' });
          return;
        }
        onProgress?.(100);
        resolve({ ok: true, data: json.data });
      } catch {
        reject(new Error(xhr.status >= 400 ? `文件上传失败（HTTP ${xhr.status}）` : '文件上传响应解析失败'));
      }
    };
    xhr.onerror = () => reject(new Error('网络异常，文件上传失败'));
    xhr.onabort = () => reject(new Error('文件上传已取消'));
    xhr.ontimeout = () => reject(new Error('文件上传超时，请检查网络后重试'));
    xhr.send(form);
  });
}

async function uploadFormWithXhr<T>(
  path: string,
  token: string,
  buildForm: () => FormData,
  onProgress?: (percent: number) => void
): Promise<{ data: T; tokenUsed: string }> {
  let activeToken = token;
  let first = await sendXhrOnce<T>(path, activeToken, buildForm(), onProgress);
  if (!first.ok && activeToken && first.code === 4010 && refreshTokenHandler) {
    const refreshRes = await runSingleFlightRefresh(activeToken);
    if (refreshRes.status === 'ok' && refreshRes.token) {
      activeToken = refreshRes.token;
      first = await sendXhrOnce<T>(path, activeToken, buildForm(), onProgress);
    } else if (refreshRes.status === 'transient_error') {
      throw new ApiError(
        refreshRes.message || '网络波动导致登录续期暂未完成，请稍后重试',
        { httpStatus: 503, isNetworkError: true }
      );
    } else {
      const revokedMsg =
        (refreshRes.status === 'revoked' ? refreshRes.message : undefined) ||
        first.message ||
        '登录状态已失效，请重新登录';
      if (unauthorizedHandler) {
        unauthorizedHandler(revokedMsg);
      }
      throw new ApiError(revokedMsg, { code: 4010 });
    }
  }
  if (!first.ok) {
    if (activeToken && first.code === 4010 && unauthorizedHandler) {
      unauthorizedHandler(first.message || '登录状态已失效，请重新登录');
    }
    throw new ApiError(first.message || '文件上传失败', { code: first.code });
  }
  return { data: first.data, tokenUsed: activeToken };
}

/**
 * 统一文件上传入口：
 * 1. 先做 SHA-256 秒传探测；
 * 2. <= 4MB 走 XHR 单次直传（带实时进度条与 4010 自动无感续期）；
 * 3. > 4MB（最高 100MB）自动切换 2MB 分片上传 + 进度条 + 服务端合并与缩略图生成。
 */
export async function uploadFileWithInstantCheck(
  file: File,
  token: string,
  options: {
    onProgress?: (percent: number) => void;
    durationSec?: number;
  } = {}
): Promise<FileUploadResp> {
  const { onProgress, durationSec } = options;
  let activeToken = token;
  const resolveLatestToken = () => readStoredToken() || activeToken;

  onProgress?.(3);
  const sha256 = await computeFileSha256(file);
  if (sha256) {
    try {
      const hit = await apiRequest<FileUploadResp | null>(
        `/api/files/instant-check?sha256=${encodeURIComponent(sha256)}`,
        resolveLatestToken()
      );
      activeToken = resolveLatestToken();
      if (hit) {
        onProgress?.(100);
        return {
          ...hit,
          fileName: file.name || hit.fileName,
          durationSec: hit.durationSec ?? durationSec,
          instantHit: true
        };
      }
    } catch {
      // 秒传探测异常时降级走正常上传
    }
  }

  // 大文件自动走分片上传
  if (file.size > CHUNK_THRESHOLD_BYTES) {
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE_BYTES);
    const init = await apiRequest<{
      instantHit?: boolean;
      file?: FileUploadResp;
      uploadId?: string;
    }>('/api/files/chunk/init', resolveLatestToken(), {
      method: 'POST',
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        sha256: sha256 || undefined,
        totalChunks,
        durationSec
      })
    });
    activeToken = resolveLatestToken();
    if (init.instantHit && init.file) {
      onProgress?.(100);
      return { ...init.file, fileName: file.name || init.file.fileName, instantHit: true };
    }
    const uploadId = init.uploadId!;
    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE_BYTES;
      const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
      const blob = file.slice(start, end);
      const res = await uploadFormWithXhr(
        '/api/files/chunk/upload',
        resolveLatestToken(),
        () => {
          const form = new FormData();
          form.append('uploadId', uploadId);
          form.append('chunkIndex', String(i));
          form.append('chunk', blob, `part_${i}.bin`);
          return form;
        },
        (partPct) => {
          const overall = Math.min(96, Math.round(((i + partPct / 100) / totalChunks) * 95));
          onProgress?.(overall);
        }
      );
      activeToken = res.tokenUsed;
    }
    onProgress?.(98);
    const merged = await apiRequest<FileUploadResp>('/api/files/chunk/complete', resolveLatestToken(), {
      method: 'POST',
      body: JSON.stringify({ uploadId })
    });
    onProgress?.(100);
    return { ...merged, fileName: file.name || merged.fileName };
  }

  const res = await uploadFormWithXhr<FileUploadResp>(
    '/api/files/upload',
    resolveLatestToken(),
    () => {
      const form = new FormData();
      form.append('file', file);
      if (durationSec && durationSec > 0) {
        form.append('durationSec', String(Math.round(durationSec)));
      }
      return form;
    },
    onProgress
  );
  return res.data;
}
