import { apiRequest } from './api';
import { installContextMenuGuard } from './contextMenuGuard';
import { isDesktopChildWindow, isTauriRuntime, readStoredToken } from './runtime';

export type CallStatus = 'idle' | 'ringing-out' | 'ringing-in' | 'connecting' | 'connected';

export interface AcquiredMediaResult {
  stream: MediaStream | null;
  hasAudio: boolean;
  hasVideo: boolean;
  notice?: {
    text: string;
    tone: 'info' | 'warning';
  };
}

interface RtcIceConfigResponse {
  iceServers?: RTCIceServer[];
  hasTurn?: boolean;
  provider?: string;
  ttlSeconds?: number;
}

export const RTC_MIC_DEVICE_KEY = 'pulseim_rtc_mic_id';
export const RTC_SPEAKER_DEVICE_KEY = 'pulseim_rtc_speaker_id';
export const RTC_CAM_DEVICE_KEY = 'pulseim_rtc_cam_id';

let cachedRemoteIce: {
  token: string;
  iceServers: RTCIceServer[];
  hasTurn: boolean;
  expireAt: number;
} | null = null;

/**
 * 同步在 Web 浏览器中打开一个真正的独立 OS 弹出窗口（支持跨屏拖动、系统边框缩放与原生全屏），
 * 并将当前文档的样式与主题镜像到新窗口中，供 ReactDOM.createPortal 零断流挂载通话界面。
 */
export function openCallPopupWindow(
  title = '脉信通话',
  focusNow = true,
  width = 360,
  height = 540
): Window | null {
  if (typeof window === 'undefined' || isTauriRuntime()) return null;
  const availLeft = (window.screen as any)?.availLeft ?? 0;
  const availTop = (window.screen as any)?.availTop ?? 0;
  const availW = window.screen?.availWidth || 1440;
  const availH = window.screen?.availHeight || 900;
  const gap = 14;
  const rightCandidate = window.screenX + window.outerWidth + gap;
  const leftCandidate = window.screenX - width - gap;
  let left = rightCandidate;
  if (rightCandidate + width > availLeft + availW - 12) {
    left = leftCandidate >= availLeft + 12 ? leftCandidate : Math.max(availLeft + 12, availLeft + availW - width - 24);
  }
  const top = Math.max(
    availTop + 20,
    Math.min(availTop + availH - height - 32, Math.round(window.screenY))
  );
  const features = [
    'popup=yes',
    `width=${width}`,
    `height=${height}`,
    `left=${Math.round(left)}`,
    `top=${Math.round(top)}`,
    'resizable=yes',
    'scrollbars=no',
    'menubar=no',
    'toolbar=no',
    'location=no',
    'status=no'
  ].join(',');

  const win = window.open('', 'pulseim-rtc-call-window', features);
  if (!win) return null;

  try {
    hydratePopupDocument(win, title);
    if (focusNow) {
      win.focus();
    }
  } catch {
    // ignore cross-origin edge cases
  }
  return win;
}

export function hydratePopupDocument(win: Window, title: string): HTMLElement | null {
  const doc = win.document;
  doc.title = title;

  // 镜像根元素主题属性与类名
  const srcRoot = document.documentElement;
  const dstRoot = doc.documentElement;
  dstRoot.className = srcRoot.className;
  const theme = srcRoot.getAttribute('data-theme');
  const lgTheme = srcRoot.getAttribute('data-lg-theme');
  if (theme) dstRoot.setAttribute('data-theme', theme);
  else dstRoot.removeAttribute('data-theme');
  if (lgTheme) dstRoot.setAttribute('data-lg-theme', lgTheme);
  else dstRoot.removeAttribute('data-lg-theme');

  if (!doc.head.querySelector('meta[data-pulseim-rtc-hydrated]')) {
    doc.head.innerHTML = '';
    const marker = doc.createElement('meta');
    marker.setAttribute('data-pulseim-rtc-hydrated', '1');
    doc.head.appendChild(marker);

    // 复制所有样式表与内联样式（解析为绝对 URL，避免 about:blank 相对路径失效）
    document.head.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
      if (node.tagName === 'LINK') {
        const srcLink = node as HTMLLinkElement;
        const link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = srcLink.href;
        doc.head.appendChild(link);
      } else {
        const style = doc.createElement('style');
        style.textContent = node.textContent;
        doc.head.appendChild(style);
      }
    });

    const baseStyle = doc.createElement('style');
    baseStyle.textContent =
      'html, body, #pulseim-rtc-popup-root { width: 100%; height: 100%; margin: 0; padding: 0; overflow: hidden; background: #0b1020; }';
    doc.head.appendChild(baseStyle);
  }

  installContextMenuGuard(doc);

  let root = doc.getElementById('pulseim-rtc-popup-root');
  if (!root) {
    doc.body.innerHTML = '';
    root = doc.createElement('div');
    root.id = 'pulseim-rtc-popup-root';
    doc.body.appendChild(root);
  }
  return root;
}

function serverContainsTurn(server: RTCIceServer): boolean {
  const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
  return urls.some((u) => {
    const low = String(u || '').trim().toLowerCase();
    return low.startsWith('turn:') || low.startsWith('turns:');
  });
}

function deduplicateIceServers(list: RTCIceServer[]): RTCIceServer[] {
  const seen = new Set<string>();
  const out: RTCIceServer[] = [];
  for (const item of list) {
    if (!item || !item.urls) continue;
    const key = `${Array.isArray(item.urls) ? item.urls.join(',') : item.urls}|${item.username || ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function buildFallbackIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.chat.bilibili.com:3478' },
    { urls: 'stun:stun.hitv.com:3478' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ];
  const env = (import.meta as any).env || {};
  if (env.VITE_ICE_SERVERS_JSON) {
    try {
      const parsed = JSON.parse(String(env.VITE_ICE_SERVERS_JSON));
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && item.urls) servers.push(item as RTCIceServer);
        }
      }
    } catch {
      // ignore invalid JSON
    }
  }
  if (env.VITE_TURN_URL) {
    servers.push({
      urls: String(env.VITE_TURN_URL),
      username: env.VITE_TURN_USERNAME ? String(env.VITE_TURN_USERNAME) : undefined,
      credential: env.VITE_TURN_CREDENTIAL ? String(env.VITE_TURN_CREDENTIAL) : undefined
    });
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const customRaw = localStorage.getItem('pulseim_ice_servers');
      if (customRaw) {
        const parsed = JSON.parse(customRaw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && item.urls) servers.push(item as RTCIceServer);
          }
        }
      }
    } catch {
      // ignore invalid localStorage ICE override
    }
  }
  return deduplicateIceServers(servers);
}

export async function resolveRuntimeIceServers(
  token: string
): Promise<{ iceServers: RTCIceServer[]; hasTurn: boolean }> {
  const localServers = buildFallbackIceServers();
  const now = Date.now();
  // 优先使用最新已同步的会话令牌，避免独立通话窗携带陈旧 token 触发多余 4010
  const effectiveToken = readStoredToken() || token;

  if (
    effectiveToken &&
    cachedRemoteIce &&
    cachedRemoteIce.token === effectiveToken &&
    now < cachedRemoteIce.expireAt
  ) {
    const merged = deduplicateIceServers([...cachedRemoteIce.iceServers, ...localServers]);
    return {
      iceServers: merged,
      hasTurn: cachedRemoteIce.hasTurn || merged.some(serverContainsTurn)
    };
  }

  if (effectiveToken) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    // 独立通话窗遇到 4010 时需经主窗委托续期并重放一次，预留更充裕的超时预算仍保持快速降级
    const timeoutMs = isDesktopChildWindow() ? 4500 : 2500;
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const remote = await apiRequest<RtcIceConfigResponse>('/api/rtc/ice-servers', effectiveToken, {
        method: 'GET',
        signal: controller?.signal
      });
      if (remote && Array.isArray(remote.iceServers) && remote.iceServers.length > 0) {
        const ttlMs = Math.max(60, Math.min(remote.ttlSeconds || 240, 600)) * 1000;
        const remoteHasTurn = Boolean(remote.hasTurn) || remote.iceServers.some(serverContainsTurn);
        const latestToken = readStoredToken() || effectiveToken;
        cachedRemoteIce = {
          token: latestToken,
          iceServers: remote.iceServers,
          hasTurn: remoteHasTurn,
          expireAt: Date.now() + ttlMs
        };
        const merged = deduplicateIceServers([...remote.iceServers, ...localServers]);
        return {
          iceServers: merged,
          hasTurn: remoteHasTurn || merged.some(serverContainsTurn)
        };
      }
    } catch {
      // 拉取服务端 ICE 配置失败时自动降级到本地配置，不阻塞通话发起
    } finally {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    }
  }

  return {
    iceServers: localServers,
    hasTurn: localServers.some(serverContainsTurn)
  };
}

export function compareUserId(a: string, b: string): number {
  const sa = String(a || '').trim();
  const sb = String(b || '').trim();
  if (sa === sb) return 0;
  if (/^\d+$/.test(sa) && /^\d+$/.test(sb)) {
    if (sa.length !== sb.length) return sa.length < sb.length ? -1 : 1;
  }
  return sa < sb ? -1 : 1;
}

export function describeMediaDegradeReason(err: any, deviceLabel: string): string {
  const name = String(err?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `${deviceLabel}权限未开启或被系统隐私设置拦截`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${deviceLabel}正被其他软件占用或被隐私开关禁用`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `未检测到可用的${deviceLabel}`;
  }
  return `${deviceLabel}暂不可用`;
}

export function readSavedDeviceId(key: string): string {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) || '' : '';
  } catch {
    return '';
  }
}

export function saveDeviceId(key: string, id: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export function formatDeviceLabel(device: MediaDeviceInfo, fallbackPrefix: string, index: number): string {
  const raw = (device.label || '').trim();
  if (!raw) {
    if (device.deviceId === 'default') return `系统默认${fallbackPrefix}`;
    return `${fallbackPrefix} ${index + 1}`;
  }
  const cleaned = raw
    .replace(/\s*\([0-9a-fA-F]{4}:[0-9a-fA-F]{4}\)\s*$/g, '')
    .replace(/^Default\s*-\s*/i, '默认 · ')
    .replace(/^Communications\s*-\s*/i, '通信 · ')
    .trim();
  return cleaned || `${fallbackPrefix} ${index + 1}`;
}

/**
 * 微信式容错采集本地媒体流：
 * 1) 视频通话摄像头权限被拦截、被占用或无摄像头时，自动降级为「仅语音 + 观看对方画面」，绝不直接挂断；
 * 2) 麦克风同样不可用时，降级为「仅收听/观看模式」继续接通，并给出明确引导提示。
 */
export async function acquireLocalMediaStream(
  wantVideo: boolean,
  preferredMicId?: string,
  preferredCamId?: string
): Promise<AcquiredMediaResult> {
  const audioConstraint: boolean | MediaTrackConstraints = preferredMicId
    ? { deviceId: { ideal: preferredMicId } }
    : true;
  const videoConstraint: boolean | MediaTrackConstraints = wantVideo
    ? preferredCamId
      ? { deviceId: { ideal: preferredCamId } }
      : true
    : false;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraint,
      video: videoConstraint
    });
    return {
      stream,
      hasAudio: stream.getAudioTracks().length > 0,
      hasVideo: stream.getVideoTracks().length > 0
    };
  } catch (firstErr: any) {
    if (wantVideo) {
      const camReason = describeMediaDegradeReason(firstErr, '摄像头');
      try {
        const audioOnlyStream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: false
        });
        return {
          stream: audioOnlyStream,
          hasAudio: audioOnlyStream.getAudioTracks().length > 0,
          hasVideo: false,
          notice: {
            text: `${camReason}，已切换语音模式继续通话（仍可看到对方画面）`,
            tone: 'warning'
          }
        };
      } catch (secondErr: any) {
        const micReason = describeMediaDegradeReason(secondErr, '麦克风与摄像头');
        return {
          stream: null,
          hasAudio: false,
          hasVideo: false,
          notice: {
            text: `${micReason}，已以仅收听/观看模式接通（可在隐私设置授权后点击下方按钮开启）`,
            tone: 'warning'
          }
        };
      }
    }

    const micReason = describeMediaDegradeReason(firstErr, '麦克风');
    return {
      stream: null,
      hasAudio: false,
      hasVideo: false,
      notice: {
        text: `${micReason}，已以仅收听模式接通（可在隐私设置授权后点击麦克风开启）`,
        tone: 'warning'
      }
    };
  }
}

export function formatMediaError(err: any, wantVideo: boolean): string {
  const name = String(err?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return wantVideo
      ? '请允许麦克风与摄像头权限后再开启视频（请检查系统隐私与摄像头保护开关）'
      : '请允许麦克风权限后再开启语音（可在系统隐私设置中检查麦克风开关）';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return wantVideo
      ? '未检测到可用的摄像头或麦克风设备'
      : '未检测到可用的麦克风设备，请先连接麦克风或耳机';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风或摄像头正被其他软件占用，请释放后重试';
  }
  return err?.message ? `无法访问音视频设备：${err.message}` : '无法访问麦克风/摄像头设备';
}
