import type { ApiResult, FileUploadResp } from '../types/im';
import { resolveApiUrl } from './runtime';

let unauthorizedHandler: ((message: string) => void) | null = null;
let refreshTokenHandler: (() => Promise<string | null>) | null = null;
let activeRefreshPromise: Promise<string | null> | null = null;

const CHUNK_THRESHOLD_BYTES = 4 * 1024 * 1024; // >4MB 自动启用分片上传
const CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 每片 2MB

export function setUnauthorizedHandler(handler: (message: string) => void) {
  unauthorizedHandler = handler;
}

export function setRefreshTokenHandler(handler: (() => Promise<string | null>) | null) {
  refreshTokenHandler = handler;
}

async function runSingleFlightRefresh(): Promise<string | null> {
  if (!refreshTokenHandler) return null;
  if (!activeRefreshPromise) {
    activeRefreshPromise = refreshTokenHandler().finally(() => {
      activeRefreshPromise = null;
    });
  }
  return activeRefreshPromise;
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
  const res = await fetch(resolveApiUrl(path), { ...options, headers });
  const json = (await res.json()) as ApiResult<T>;
  if (json.code !== 200) {
    // Access Token 过期（4010）：单飞锁静默轮换 Refresh Token 并自动重放当前请求
    if (
      token &&
      json.code === 4010 &&
      !_retryingAfterRefresh &&
      !path.includes('/api/auth/refresh') &&
      refreshTokenHandler
    ) {
      const freshToken = await runSingleFlightRefresh();
      if (freshToken) {
        return apiRequest<T>(path, freshToken, options, true);
      }
    }
    if (token && json.code === 4010 && unauthorizedHandler) {
      unauthorizedHandler(json.message || '登录状态已失效，请重新登录');
    }
    throw new Error(json.message || '请求失败');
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

function uploadFormWithXhr<T>(
  path: string,
  token: string,
  form: FormData,
  onProgress?: (percent: number) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveApiUrl(path), true);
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
          reject(new Error(json.message || '文件上传失败'));
          return;
        }
        onProgress?.(100);
        resolve(json.data);
      } catch {
        reject(new Error('文件上传响应解析失败'));
      }
    };
    xhr.onerror = () => reject(new Error('网络异常，文件上传失败'));
    xhr.send(form);
  });
}

/**
 * 统一文件上传入口：
 * 1. 先做 SHA-256 秒传探测；
 * 2. <= 4MB 走 XHR 单次直传（带实时进度条）；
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
  onProgress?.(3);
  const sha256 = await computeFileSha256(file);
  if (sha256) {
    try {
      const hit = await apiRequest<FileUploadResp | null>(
        `/api/files/instant-check?sha256=${encodeURIComponent(sha256)}`,
        token
      );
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
    }>('/api/files/chunk/init', token, {
      method: 'POST',
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        sha256: sha256 || undefined,
        totalChunks,
        durationSec
      })
    });
    if (init.instantHit && init.file) {
      onProgress?.(100);
      return { ...init.file, fileName: file.name || init.file.fileName, instantHit: true };
    }
    const uploadId = init.uploadId!;
    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE_BYTES;
      const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
      const blob = file.slice(start, end);
      const form = new FormData();
      form.append('uploadId', uploadId);
      form.append('chunkIndex', String(i));
      form.append('chunk', blob, `part_${i}.bin`);
      await uploadFormWithXhr('/api/files/chunk/upload', token, form, (partPct) => {
        const overall = Math.min(96, Math.round(((i + partPct / 100) / totalChunks) * 95));
        onProgress?.(overall);
      });
    }
    onProgress?.(98);
    const merged = await apiRequest<FileUploadResp>('/api/files/chunk/complete', token, {
      method: 'POST',
      body: JSON.stringify({ uploadId })
    });
    onProgress?.(100);
    return { ...merged, fileName: file.name || merged.fileName };
  }

  const form = new FormData();
  form.append('file', file);
  if (durationSec && durationSec > 0) {
    form.append('durationSec', String(Math.round(durationSec)));
  }
  return uploadFormWithXhr<FileUploadResp>('/api/files/upload', token, form, onProgress);
}
