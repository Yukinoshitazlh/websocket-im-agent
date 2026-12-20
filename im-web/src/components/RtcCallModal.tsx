import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownLeft,
  Expand,
  ExternalLink,
  GripHorizontal,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  MonitorUp,
  Phone,
  PhoneOff,
  Pin,
  Shrink,
  Video,
  VideoOff,
  X
} from 'lucide-react';
import { GlassButton, GlassSurface, Text, Tooltip } from '@ttqtt/liquid-glass-react';
import { registerRtcSignalListener, useChatStore } from '../stores/chat';
import type { RtcSignalPayload } from '../types/im';
import { apiRequest } from '../utils/api';
import { installContextMenuGuard } from '../utils/contextMenuGuard';
import {
  closeDesktopWindow,
  isDesktopWindowFullscreen,
  isTauriRuntime,
  minimizeDesktopWindow,
  setDesktopWindowAlwaysOnTop,
  setDesktopWindowFullscreen,
  startDesktopWindowDragging,
  toggleMaximizeDesktopWindow
} from '../utils/runtime';
import { UserAvatar } from './UserAvatar';

export interface OutgoingCallRequest {
  conversationId: string;
  peerUserId: string;
  peerNickname: string;
  peerAvatar?: string;
  callType: 'AUDIO' | 'VIDEO';
  /** Web 端点击视频通话按钮时同步打开的独立系统弹窗句柄（避免异步被浏览器拦截） */
  popupWindow?: Window | null;
}

interface RtcCallModalProps {
  outgoingRequest: OutgoingCallRequest | null;
  onClearOutgoing: () => void;
  /** Tauri 桌面端独立系统窗口模式 */
  standaloneMode?: 'desktop';
  /** Tauri 桌面端独立窗口启动时附带的来电 OFFER 信令 */
  initialOfferSignal?: RtcSignalPayload | null;
  onClearInitialOffer?: () => void;
  /** 独立窗口挂断后通知宿主关闭 */
  onStandaloneClose?: () => void;
}

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * 同步在 Web 浏览器中打开一个真正的独立 OS 弹出窗口（支持跨屏拖动、系统边框缩放与原生全屏），
 * 并将当前文档的样式与主题镜像到新窗口中，供 ReactDOM.createPortal 零断流挂载通话界面。
 */
export function openCallPopupWindow(title = '脉信视频通话', focusNow = true): Window | null {
  if (typeof window === 'undefined' || isTauriRuntime()) return null;
  const width = 860;
  const height = 580;
  const left = Math.max(40, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(40, Math.round(window.screenY + (window.outerHeight - height) / 2));
  const features = [
    'popup=yes',
    `width=${width}`,
    `height=${height}`,
    `left=${left}`,
    `top=${top}`,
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

function hydratePopupDocument(win: Window, title: string): HTMLElement | null {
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

type CallStatus = 'idle' | 'ringing-out' | 'ringing-in' | 'connecting' | 'connected';

interface RtcIceConfigResponse {
  iceServers?: RTCIceServer[];
  hasTurn?: boolean;
  provider?: string;
  ttlSeconds?: number;
}

let cachedRemoteIce: {
  token: string;
  iceServers: RTCIceServer[];
  hasTurn: boolean;
  expireAt: number;
} | null = null;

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

async function resolveRuntimeIceServers(
  token: string
): Promise<{ iceServers: RTCIceServer[]; hasTurn: boolean }> {
  const localServers = buildFallbackIceServers();
  const now = Date.now();

  if (token && cachedRemoteIce && cachedRemoteIce.token === token && now < cachedRemoteIce.expireAt) {
    const merged = deduplicateIceServers([...cachedRemoteIce.iceServers, ...localServers]);
    return {
      iceServers: merged,
      hasTurn: cachedRemoteIce.hasTurn || merged.some(serverContainsTurn)
    };
  }

  if (token) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), 2500) : null;
    try {
      const remote = await apiRequest<RtcIceConfigResponse>('/api/rtc/ice-servers', token, {
        method: 'GET',
        signal: controller?.signal
      });
      if (remote && Array.isArray(remote.iceServers) && remote.iceServers.length > 0) {
        const ttlMs = Math.max(60, Math.min(remote.ttlSeconds || 240, 600)) * 1000;
        const remoteHasTurn = Boolean(remote.hasTurn) || remote.iceServers.some(serverContainsTurn);
        cachedRemoteIce = {
          token,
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

function formatMediaError(err: any, wantVideo: boolean): string {
  const name = String(err?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return wantVideo
      ? '请允许麦克风与摄像头权限后再发起视频通话'
      : '请允许麦克风权限后再发起语音通话（可在系统隐私设置中检查麦克风开关）';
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

export function RtcCallModal({
  outgoingRequest,
  onClearOutgoing,
  standaloneMode,
  initialOfferSignal,
  onClearInitialOffer,
  onStandaloneClose
}: RtcCallModalProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const token = useChatStore((s) => s.token);
  const theme = useChatStore((s) => s.theme);
  const sendRtcSignal = useChatStore((s) => s.sendRtcSignal);
  const pushToast = useChatStore((s) => s.pushToast);

  const isDesktopStandalone = standaloneMode === 'desktop';

  const [status, setStatus] = useState<CallStatus>('idle');
  // 通话初始模式（语音或视频），与屏幕共享状态解耦，确保语音通话双方都能随时共享与停止共享屏幕
  const [baseCallType, setBaseCallType] = useState<'AUDIO' | 'VIDEO'>('AUDIO');
  const [peerInfo, setPeerInfo] = useState<{
    conversationId: string;
    userId: string;
    nickname: string;
    avatar?: string;
  } | null>(null);
  const [muted, setMuted] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [remoteHasVideo, setRemoteHasVideo] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [popupPortalContainer, setPopupPortalContainer] = useState<HTMLElement | null>(null);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null);
  const resizeStateRef = useRef<{
    pointerId: number;
    dir: ResizeDir;
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
    startWidth: number;
    startHeight: number;
  } | null>(null);
  const popupWinRef = useRef<Window | null>(null);
  const dockingBackRef = useRef(false);
  const onStandaloneCloseRef = useRef(onStandaloneClose);
  onStandaloneCloseRef.current = onStandaloneClose;

  // 所有外部回调与状态同时镜像到 Ref，确保 WebRTC 生命周期绝不因父组件重渲染而被误挂断
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const hasTurnRelayRef = useRef(false);
  const sendRtcSignalRef = useRef(sendRtcSignal);
  sendRtcSignalRef.current = sendRtcSignal;
  const pushToastRef = useRef(pushToast);
  pushToastRef.current = pushToast;
  const onClearOutgoingRef = useRef(onClearOutgoing);
  onClearOutgoingRef.current = onClearOutgoing;
  const baseCallTypeRef = useRef(baseCallType);
  baseCallTypeRef.current = baseCallType;
  const statusRef = useRef<CallStatus>('idle');
  statusRef.current = status;
  const peerRef = useRef(peerInfo);
  peerRef.current = peerInfo;
  const screenSharingRef = useRef(screenSharing);
  screenSharingRef.current = screenSharing;

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenSenderRef = useRef<RTCRtpSender | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingOfferRef = useRef<RtcSignalPayload | null>(null);
  /** 按 callId 分桶缓存提前到达的远端 ICE 候选，杜绝 OFFER 到达时误清空在途候选 */
  const pendingIceByCallIdRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  /** 本端 SDP（OFFER/ANSWER）真正发出前暂存本地 ICE 候选，确保对端严格先收 SDP 再收 ICE */
  const sdpSentRef = useRef(false);
  const outgoingIceQueueRef = useRef<RtcSignalPayload[]>([]);
  const callIdRef = useRef<string>('');
  const isCallerRef = useRef(false);
  const iceRestartTriedRef = useRef(false);
  const acceptingRef = useRef(false);
  const makingOfferRef = useRef(false);
  const disconnectGraceTimerRef = useRef<number | null>(null);
  const ringTimeoutRef = useRef<number | null>(null);
  const connectIceRestartTimerRef = useRef<number | null>(null);
  const connectTimeoutRef = useRef<number | null>(null);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const clearCallTimers = useCallback(() => {
    if (disconnectGraceTimerRef.current) {
      window.clearTimeout(disconnectGraceTimerRef.current);
      disconnectGraceTimerRef.current = null;
    }
    if (ringTimeoutRef.current) {
      window.clearTimeout(ringTimeoutRef.current);
      ringTimeoutRef.current = null;
    }
    if (connectIceRestartTimerRef.current) {
      window.clearTimeout(connectIceRestartTimerRef.current);
      connectIceRestartTimerRef.current = null;
    }
    if (connectTimeoutRef.current) {
      window.clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
  }, []);

  const attachStreams = useCallback(() => {
    const localMedia = screenStreamRef.current || localStreamRef.current;
    if (localVideoRef.current && localMedia) {
      if (localVideoRef.current.srcObject !== localMedia) {
        localVideoRef.current.srcObject = localMedia;
      }
      void localVideoRef.current.play().catch(() => {});
    }
    if (remoteVideoRef.current && remoteStreamRef.current) {
      if (remoteVideoRef.current.srcObject !== remoteStreamRef.current) {
        remoteVideoRef.current.srcObject = remoteStreamRef.current;
      }
      void remoteVideoRef.current.play().catch(() => {});
    }
    if (remoteAudioRef.current && remoteStreamRef.current) {
      if (remoteAudioRef.current.srcObject !== remoteStreamRef.current) {
        remoteAudioRef.current.srcObject = remoteStreamRef.current;
      }
      remoteAudioRef.current.muted = false;
      void remoteAudioRef.current.play().catch(() => {});
    }
  }, []);

  const teardownCall = useCallback(
    (notifyRemote = false, signalType: 'HANGUP' | 'REJECT' = 'HANGUP', reason?: string) => {
      clearCallTimers();
      const activePeer = peerRef.current;
      const activeCallId = callIdRef.current;
      if (notifyRemote && activePeer && activeCallId) {
        sendRtcSignalRef.current({
          callId: activeCallId,
          conversationId: activePeer.conversationId,
          toUserId: activePeer.userId,
          signalType,
          mediaType: baseCallTypeRef.current,
          reason
        });
      }
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
        screenStreamRef.current = null;
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      if (pcRef.current) {
        try {
          pcRef.current.onicecandidate = null;
          pcRef.current.ontrack = null;
          pcRef.current.onconnectionstatechange = null;
          pcRef.current.oniceconnectionstatechange = null;
          pcRef.current.close();
        } catch {
          // ignore
        }
        pcRef.current = null;
      }
      screenSenderRef.current = null;
      remoteStreamRef.current = null;
      pendingOfferRef.current = null;
      if (activeCallId) {
        pendingIceByCallIdRef.current.delete(activeCallId);
      }
      pendingIceByCallIdRef.current.delete('__default__');
      sdpSentRef.current = false;
      outgoingIceQueueRef.current = [];
      callIdRef.current = '';
      isCallerRef.current = false;
      iceRestartTriedRef.current = false;
      acceptingRef.current = false;
      makingOfferRef.current = false;
      statusRef.current = 'idle';
      peerRef.current = null;
      screenSharingRef.current = false;
      setAccepting(false);
      setStatus('idle');
      setPeerInfo(null);
      setMuted(false);
      setCameraOff(false);
      setScreenSharing(false);
      setRemoteHasVideo(false);
      setElapsedSec(0);
      setMinimized(false);
      setPos(null);
      setSize(null);
      setDragging(false);
      setResizing(false);
      setIsFullscreen(false);

      // 关闭 Web 独立系统弹窗（静默关闭，避免再次触发 hangup）
      if (popupWinRef.current) {
        dockingBackRef.current = true;
        try {
          if (!popupWinRef.current.closed) {
            popupWinRef.current.close();
          }
        } catch {
          // ignore
        }
        popupWinRef.current = null;
        setPopupPortalContainer(null);
        window.setTimeout(() => {
          dockingBackRef.current = false;
        }, 0);
      }

      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }

      if (isDesktopStandalone) {
        void setDesktopWindowFullscreen(false);
        onStandaloneCloseRef.current?.();
      }
    },
    [clearCallTimers, isDesktopStandalone]
  );

  const closeWebPopupWindow = useCallback((dockBack: boolean) => {
    const win = popupWinRef.current;
    if (!win) {
      setPopupPortalContainer(null);
      return;
    }
    dockingBackRef.current = dockBack;
    popupWinRef.current = null;
    setPopupPortalContainer(null);
    setIsFullscreen(false);
    try {
      if (!win.closed) {
        win.close();
      }
    } catch {
      // ignore
    }
    window.setTimeout(() => {
      dockingBackRef.current = false;
    }, 0);
  }, []);

  const adoptWebPopupWindow = useCallback(
    (win: Window, title: string) => {
      if (isDesktopStandalone || isTauriRuntime()) return;
      if (popupWinRef.current && popupWinRef.current !== win) {
        closeWebPopupWindow(true);
      }
      const root = hydratePopupDocument(win, title);
      if (!root) return;
      popupWinRef.current = win;
      setMinimized(false);
      setPopupPortalContainer(root);

      const handlePopupBeforeUnload = () => {
        if (popupWinRef.current !== win) return;
        popupWinRef.current = null;
        setPopupPortalContainer(null);
        setIsFullscreen(false);
        if (!dockingBackRef.current && statusRef.current !== 'idle') {
          teardownCall(true, statusRef.current === 'ringing-in' ? 'REJECT' : 'HANGUP');
        }
      };

      const handlePopupFullscreenChange = () => {
        try {
          setIsFullscreen(Boolean(win.document.fullscreenElement));
        } catch {
          setIsFullscreen(false);
        }
      };

      win.addEventListener('beforeunload', handlePopupBeforeUnload);
      win.document.addEventListener('fullscreenchange', handlePopupFullscreenChange);
      win.focus();
    },
    [closeWebPopupWindow, isDesktopStandalone, teardownCall]
  );

  const flushOutgoingIce = useCallback(() => {
    sdpSentRef.current = true;
    const queued = outgoingIceQueueRef.current;
    outgoingIceQueueRef.current = [];
    for (const pkt of queued) {
      sendRtcSignalRef.current(pkt);
    }
  }, []);

  const checkPeerConnected = useCallback(
    (pc: RTCPeerConnection | null) => {
      if (!pc || pcRef.current !== pc) return;
      const connState = pc.connectionState;
      const iceState = pc.iceConnectionState;

      if (connState === 'connected' || iceState === 'connected' || iceState === 'completed') {
        if (disconnectGraceTimerRef.current) {
          window.clearTimeout(disconnectGraceTimerRef.current);
          disconnectGraceTimerRef.current = null;
        }
        if (ringTimeoutRef.current) {
          window.clearTimeout(ringTimeoutRef.current);
          ringTimeoutRef.current = null;
        }
        if (connectIceRestartTimerRef.current) {
          window.clearTimeout(connectIceRestartTimerRef.current);
          connectIceRestartTimerRef.current = null;
        }
        if (connectTimeoutRef.current) {
          window.clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        if (statusRef.current !== 'connected') {
          statusRef.current = 'connected';
          setStatus('connected');
        }
        attachStreams();
        return;
      }

      if (connState === 'failed' || connState === 'closed' || iceState === 'failed' || iceState === 'closed') {
        if (statusRef.current !== 'idle') {
          pushToastRef.current('音视频通话连接已断开', 'info');
          teardownCall(false);
        }
        return;
      }

      if (connState === 'disconnected' || iceState === 'disconnected') {
        if (!disconnectGraceTimerRef.current && statusRef.current === 'connected') {
          disconnectGraceTimerRef.current = window.setTimeout(() => {
            disconnectGraceTimerRef.current = null;
            if (
              pcRef.current === pc &&
              (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected')
            ) {
              pushToastRef.current('网络波动导致通话断开', 'info');
              teardownCall(false);
            }
          }, 5000);
        }
      }
    },
    [attachStreams, teardownCall]
  );

  const createPeerConnection = useCallback(
    (
      conversationId: string,
      toUserId: string,
      activeCallType: 'AUDIO' | 'VIDEO',
      iceServers: RTCIceServer[]
    ) => {
      const pc = new RTCPeerConnection({
        iceServers,
        iceCandidatePoolSize: 2
      });
      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;

      const handleStateCheck = () => {
        checkPeerConnected(pc);
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate && callIdRef.current) {
          const icePkt: RtcSignalPayload = {
            callId: callIdRef.current,
            conversationId,
            toUserId,
            signalType: 'ICE',
            mediaType: activeCallType,
            candidate: JSON.stringify(ev.candidate.toJSON())
          };
          if (!sdpSentRef.current) {
            outgoingIceQueueRef.current.push(icePkt);
          } else {
            sendRtcSignalRef.current(icePkt);
          }
        }
      };

      pc.ontrack = (ev) => {
        const tracks = ev.streams[0]?.getTracks() || (ev.track ? [ev.track] : []);
        for (const track of tracks) {
          if (track.kind === 'video') {
            // 移除已结束的旧远端视频轨，避免复用黑帧
            remoteStream.getVideoTracks().forEach((oldTrack) => {
              if (oldTrack.id !== track.id && oldTrack.readyState === 'ended') {
                remoteStream.removeTrack(oldTrack);
              }
            });
            track.onunmute = () => {
              setRemoteHasVideo(true);
              attachStreams();
              checkPeerConnected(pc);
            };
            track.onended = () => {
              const hasOtherLive = remoteStream.getVideoTracks().some((t) => t.id !== track.id && t.readyState === 'live');
              if (!hasOtherLive) {
                setRemoteHasVideo(false);
              }
            };
            if (track.readyState === 'live') {
              setRemoteHasVideo(true);
            }
          } else if (track.kind === 'audio') {
            track.onunmute = () => {
              attachStreams();
              checkPeerConnected(pc);
            };
          }
          if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
            remoteStream.addTrack(track);
          }
        }
        attachStreams();
        checkPeerConnected(pc);
      };

      pc.onconnectionstatechange = handleStateCheck;
      pc.oniceconnectionstatechange = handleStateCheck;

      pcRef.current = pc;
      return pc;
    },
    [attachStreams, checkPeerConnected]
  );

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection, targetCallId?: string) => {
    const map = pendingIceByCallIdRef.current;
    const key = targetCallId || callIdRef.current;
    const queue: RTCIceCandidateInit[] = [];
    if (key && map.has(key)) {
      queue.push(...(map.get(key) || []));
      map.delete(key);
    }
    if (map.has('__default__')) {
      queue.push(...(map.get('__default__') || []));
      map.delete('__default__');
    }
    for (const cand of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore stale candidates
      }
    }
  }, []);

  const renegotiateWithPeer = useCallback(
    async (
      pc: RTCPeerConnection,
      mediaType: 'AUDIO' | 'VIDEO' | 'SCREEN',
      reason?: string,
      iceRestart = false
    ) => {
      const activePeer = peerRef.current;
      if (!activePeer || !callIdRef.current) return;
      makingOfferRef.current = true;
      // 暂存重协商期间产生的新 ufrag ICE 候选，确保 RENEGOTIATE SDP 先于新候选送达对端
      sdpSentRef.current = false;
      outgoingIceQueueRef.current = [];
      try {
        const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        await pc.setLocalDescription(offer);
        sendRtcSignalRef.current({
          callId: callIdRef.current,
          conversationId: activePeer.conversationId,
          toUserId: activePeer.userId,
          signalType: 'RENEGOTIATE',
          mediaType,
          sdp: offer.sdp || '',
          reason
        });
        flushOutgoingIce();
      } catch (err) {
        sdpSentRef.current = true;
        outgoingIceQueueRef.current = [];
        throw err;
      } finally {
        makingOfferRef.current = false;
      }
    },
    [flushOutgoingIce]
  );

  const armConnectingWatchdog = useCallback(
    (callId: string) => {
      if (connectIceRestartTimerRef.current) {
        window.clearTimeout(connectIceRestartTimerRef.current);
        connectIceRestartTimerRef.current = null;
      }
      if (connectTimeoutRef.current) {
        window.clearTimeout(connectTimeoutRef.current);
        connectTimeoutRef.current = null;
      }

      // 7 秒仍停留在 connecting 时，由主叫自动触发一次 ICE Restart 重新探测链路
      connectIceRestartTimerRef.current = window.setTimeout(() => {
        connectIceRestartTimerRef.current = null;
        const pc = pcRef.current;
        if (
          callIdRef.current === callId &&
          statusRef.current === 'connecting' &&
          pc &&
          isCallerRef.current &&
          !iceRestartTriedRef.current &&
          pc.signalingState === 'stable'
        ) {
          iceRestartTriedRef.current = true;
          void renegotiateWithPeer(pc, baseCallTypeRef.current, 'ICE_RESTART', true).catch(() => {});
        }
      }, 7000);

      // 20 秒仍未建通给出明确原因并退出，避免永远卡在「正在建立加密通话通道...」不读秒
      connectTimeoutRef.current = window.setTimeout(() => {
        connectTimeoutRef.current = null;
        if (callIdRef.current === callId && statusRef.current === 'connecting') {
          pushToastRef.current(
            hasTurnRelayRef.current
              ? '媒体通道连接超时：已启用 TURN 中继仍未建通，请检查网络防火墙或 TURN 凭证是否有效'
              : '媒体通道连接超时：当前网络 NAT/防火墙限制了 P2P 直连（请在服务端 .env 配置免费 Metered / Cloudflare TURN 中继）',
            'error'
          );
          teardownCall(true, 'HANGUP', '媒体连接超时');
        }
      }, 20000);
    },
    [renegotiateWithPeer, teardownCall]
  );

  // 发起外呼：仅响应新的 outgoingRequest，立即消费请求，避免父组件重渲染误中止
  useEffect(() => {
    if (!outgoingRequest) return;
    const req = outgoingRequest;
    onClearOutgoingRef.current();

    if (!currentUserRef.current) {
      if (req.popupWindow && !req.popupWindow.closed) {
        try { req.popupWindow.close(); } catch { /* ignore */ }
      }
      return;
    }
    if (statusRef.current !== 'idle') {
      if (req.popupWindow && !req.popupWindow.closed) {
        try { req.popupWindow.close(); } catch { /* ignore */ }
      }
      pushToastRef.current('当前已在通话中', 'info');
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      if (req.popupWindow && !req.popupWindow.closed) {
        try { req.popupWindow.close(); } catch { /* ignore */ }
      }
      pushToastRef.current('当前环境不支持 WebRTC 音视频通话（需 HTTPS 或本地桌面端）', 'error');
      return;
    }

    // Web 端视频通话：接管点击时同步创建的独立 OS 弹窗
    if (req.popupWindow && !req.popupWindow.closed) {
      adoptWebPopupWindow(
        req.popupWindow,
        `${req.callType === 'VIDEO' ? '视频通话' : '语音通话'} · ${req.peerNickname} - 脉信 PulseIM`
      );
    }

    const callId = `call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    callIdRef.current = callId;
    isCallerRef.current = true;
    iceRestartTriedRef.current = false;
    sdpSentRef.current = false;
    outgoingIceQueueRef.current = [];
    baseCallTypeRef.current = req.callType;
    setBaseCallType(req.callType);
    const nextPeer = {
      conversationId: req.conversationId,
      userId: req.peerUserId,
      nickname: req.peerNickname,
      avatar: req.peerAvatar
    };
    peerRef.current = nextPeer;
    setPeerInfo(nextPeer);
    statusRef.current = 'ringing-out';
    setStatus('ringing-out');

    void (async () => {
      try {
        const iceConfigPromise = resolveRuntimeIceServers(tokenRef.current);
        let stream: MediaStream | null = null;
        let finalType: 'AUDIO' | 'VIDEO' = req.callType;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: req.callType === 'VIDEO'
          });
        } catch (firstErr: any) {
          const isMissingDevice =
            firstErr?.name === 'NotFoundError' || firstErr?.name === 'DevicesNotFoundError';
          if (req.callType === 'VIDEO' && isMissingDevice) {
            try {
              stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
              finalType = 'AUDIO';
              baseCallTypeRef.current = 'AUDIO';
              setBaseCallType('AUDIO');
              pushToastRef.current('未检测到摄像头，已自动切换为语音通话', 'info');
            } catch (secondErr: any) {
              if (secondErr?.name === 'NotFoundError' || secondErr?.name === 'DevicesNotFoundError') {
                stream = null;
                finalType = 'AUDIO';
                baseCallTypeRef.current = 'AUDIO';
                setBaseCallType('AUDIO');
                pushToastRef.current('未检测到麦克风/摄像头，已以仅收听模式发起呼叫', 'info');
              } else {
                throw secondErr;
              }
            }
          } else if (isMissingDevice) {
            stream = null;
            pushToastRef.current('未检测到麦克风，已以仅收听模式发起呼叫', 'info');
          } else {
            throw firstErr;
          }
        }

        const iceConfig = await iceConfigPromise;
        if (callIdRef.current !== callId || statusRef.current === 'idle') {
          stream?.getTracks().forEach((t) => t.stop());
          return;
        }
        hasTurnRelayRef.current = iceConfig.hasTurn;

        localStreamRef.current = stream;
        const pc = createPeerConnection(req.conversationId, req.peerUserId, finalType, iceConfig.iceServers);
        if (stream) {
          stream.getTracks().forEach((track) => {
            const sender = pc.addTrack(track, stream!);
            if (track.kind === 'video') {
              screenSenderRef.current = sender;
            }
          });
        } else {
          pc.addTransceiver('audio', { direction: 'recvonly' });
        }

        makingOfferRef.current = true;
        let offer: RTCSessionDescriptionInit;
        try {
          offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
        } finally {
          makingOfferRef.current = false;
        }

        const ok = sendRtcSignalRef.current({
          callId,
          conversationId: req.conversationId,
          toUserId: req.peerUserId,
          signalType: 'OFFER',
          mediaType: finalType,
          sdp: offer.sdp || ''
        });
        if (!ok) {
          teardownCall(false);
          return;
        }
        // OFFER 发出后再顺序推送已收集的本端 ICE 候选，确保对端绝不先收 ICE 后收 OFFER
        flushOutgoingIce();
        attachStreams();

        // 45 秒无人接听自动挂断
        ringTimeoutRef.current = window.setTimeout(() => {
          if (callIdRef.current === callId && statusRef.current === 'ringing-out') {
            pushToastRef.current('对方暂时无人接听，已自动挂断', 'info');
            teardownCall(true, 'HANGUP', '呼叫超时');
          }
        }, 45000);
      } catch (err: any) {
        pushToastRef.current(formatMediaError(err, req.callType === 'VIDEO'), 'error');
        teardownCall(false);
      }
    })();
  }, [outgoingRequest, adoptWebPopupWindow, attachStreams, createPeerConnection, flushOutgoingIce, teardownCall]);

  // Tauri 桌面端独立通话窗接收宿主传来的初始来电 OFFER
  useEffect(() => {
    if (!initialOfferSignal) return;
    const sig = initialOfferSignal;
    onClearInitialOffer?.();
    if (statusRef.current !== 'idle') return;
    callIdRef.current = sig.callId;
    isCallerRef.current = false;
    iceRestartTriedRef.current = false;
    sdpSentRef.current = false;
    outgoingIceQueueRef.current = [];
    pendingOfferRef.current = sig;
    // 仅清理其他旧通话的残余 ICE，绝不清空当前 callId 提前到达的 ICE 候选
    for (const key of Array.from(pendingIceByCallIdRef.current.keys())) {
      if (key !== sig.callId) pendingIceByCallIdRef.current.delete(key);
    }
    const incomingType = sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN' ? 'VIDEO' : 'AUDIO';
    baseCallTypeRef.current = incomingType;
    setBaseCallType(incomingType);
    const nextPeer = {
      conversationId: sig.conversationId,
      userId: sig.fromUserId || '',
      nickname: sig.fromNickname || '联系人',
      avatar: sig.fromAvatar
    };
    peerRef.current = nextPeer;
    setPeerInfo(nextPeer);
    statusRef.current = 'ringing-in';
    setStatus('ringing-in');
  }, [initialOfferSignal, onClearInitialOffer]);

  // 监听对端发来的 RTC_SIGNAL
  useEffect(() => {
    return registerRtcSignalListener((sig) => {
      const myUserId = currentUserRef.current?.id ? String(currentUserRef.current.id) : '';
      const isSelfEcho = Boolean(sig.fromUserId && myUserId && String(sig.fromUserId) === myUserId);

      // 自己多端同步的回显事件：仅在「本端正在来电振铃、其他端已接听/拒接/挂断」时停止振铃
      if (isSelfEcho) {
        if (
          statusRef.current === 'ringing-in' &&
          (!sig.callId || !callIdRef.current || sig.callId === callIdRef.current) &&
          (sig.signalType === 'ANSWER' || sig.signalType === 'REJECT' || sig.signalType === 'HANGUP')
        ) {
          pushToastRef.current('已在其他登录端处理该通话', 'info');
          teardownCall(false);
        }
        return;
      }

      if (sig.signalType === 'OFFER') {
        if (statusRef.current !== 'idle') {
          sendRtcSignalRef.current({
            callId: sig.callId,
            conversationId: sig.conversationId,
            toUserId: sig.fromUserId || '',
            signalType: 'BUSY',
            mediaType: sig.mediaType,
            reason: '对方正在通话中'
          });
          return;
        }
        callIdRef.current = sig.callId;
        isCallerRef.current = false;
        iceRestartTriedRef.current = false;
        sdpSentRef.current = false;
        outgoingIceQueueRef.current = [];
        pendingOfferRef.current = sig;
        // 关键修复：若主叫 ICE 候选先于 OFFER 到达，必须保留当前 callId 的缓冲候选，仅清理其他旧通话
        for (const key of Array.from(pendingIceByCallIdRef.current.keys())) {
          if (key !== sig.callId) pendingIceByCallIdRef.current.delete(key);
        }
        const incomingType = sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN' ? 'VIDEO' : 'AUDIO';
        baseCallTypeRef.current = incomingType;
        setBaseCallType(incomingType);
        const nextPeer = {
          conversationId: sig.conversationId,
          userId: sig.fromUserId || '',
          nickname: sig.fromNickname || '联系人',
          avatar: sig.fromAvatar
        };
        peerRef.current = nextPeer;
        setPeerInfo(nextPeer);
        statusRef.current = 'ringing-in';
        setStatus('ringing-in');
        return;
      }

      if (sig.callId && callIdRef.current && sig.callId !== callIdRef.current) {
        return;
      }

      // 双向屏幕共享媒体状态通知（兼容复用的 video transceiver，不依赖二次 ontrack）
      if (sig.signalType === 'MEDIA_STATE') {
        if (sig.reason === 'SCREEN_START') {
          setRemoteHasVideo(true);
          attachStreams();
        } else if (sig.reason === 'SCREEN_STOP') {
          setRemoteHasVideo(false);
        }
        return;
      }

      // W3C Perfect Negotiation：支持通话中途任意一方（或双方同时）开启屏幕共享的无缝重协商
      if (sig.signalType === 'RENEGOTIATE' && pcRef.current && sig.sdp) {
        void (async () => {
          try {
            const pc = pcRef.current;
            if (!pc) return;
            const peerUid = String(sig.fromUserId || peerRef.current?.userId || '');
            const polite = myUserId < peerUid;
            const offerCollision = makingOfferRef.current || pc.signalingState !== 'stable';
            if (offerCollision) {
              if (!polite) {
                return;
              }
              await pc.setLocalDescription({ type: 'rollback' });
            }

            await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: sig.sdp }));
            await flushPendingIce(pc, sig.callId);
            sdpSentRef.current = false;
            outgoingIceQueueRef.current = [];
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);

            if (sig.reason === 'SCREEN_START' || sig.mediaType === 'SCREEN' || sig.mediaType === 'VIDEO') {
              setRemoteHasVideo(true);
            } else if (sig.reason === 'SCREEN_STOP') {
              setRemoteHasVideo(false);
            }

            sendRtcSignalRef.current({
              callId: sig.callId,
              conversationId: sig.conversationId,
              toUserId: peerUid,
              signalType: 'ANSWER',
              mediaType: sig.mediaType || 'VIDEO',
              sdp: answer.sdp || ''
            });
            flushOutgoingIce();
            attachStreams();
            checkPeerConnected(pc);
          } catch {
            sdpSentRef.current = true;
            outgoingIceQueueRef.current = [];
            // ignore transient renegotiation race
          }
        })();
        return;
      }

      if (sig.signalType === 'ANSWER' && pcRef.current && sig.sdp) {
        if (pcRef.current.signalingState !== 'have-local-offer') {
          return;
        }
        if (ringTimeoutRef.current) {
          window.clearTimeout(ringTimeoutRef.current);
          ringTimeoutRef.current = null;
        }
        if (statusRef.current === 'ringing-out') {
          statusRef.current = 'connecting';
          setStatus('connecting');
          armConnectingWatchdog(sig.callId || callIdRef.current);
        }
        void (async () => {
          try {
            const pc = pcRef.current;
            if (!pc) return;
            await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: sig.sdp }));
            if (pcRef.current === pc) {
              await flushPendingIce(pc, sig.callId);
              attachStreams();
              checkPeerConnected(pc);
            }
          } catch (e: any) {
            pushToastRef.current('建立通话连接失败：' + (e?.message || ''), 'error');
            teardownCall(true);
          }
        })();
        return;
      }

      if (sig.signalType === 'ICE' && sig.candidate) {
        try {
          const cand = JSON.parse(sig.candidate) as RTCIceCandidateInit;
          if (pcRef.current && pcRef.current.remoteDescription && (!sig.callId || sig.callId === callIdRef.current)) {
            void pcRef.current
              .addIceCandidate(new RTCIceCandidate(cand))
              .then(() => checkPeerConnected(pcRef.current))
              .catch(() => {});
          } else {
            const bucketKey = sig.callId || '__default__';
            const map = pendingIceByCallIdRef.current;
            const list = map.get(bucketKey) || [];
            if (list.length < 128) {
              list.push(cand);
              map.set(bucketKey, list);
            }
            if (map.size > 6) {
              const oldest = map.keys().next().value;
              if (oldest && oldest !== callIdRef.current && oldest !== bucketKey) {
                map.delete(oldest);
              }
            }
          }
        } catch {
          // ignore
        }
        return;
      }

      if (sig.signalType === 'REJECT') {
        pushToastRef.current(sig.reason || `${peerRef.current?.nickname || '对方'} 拒绝了通话邀请`, 'info');
        teardownCall(false);
        return;
      }

      if (sig.signalType === 'BUSY') {
        pushToastRef.current(sig.reason || '对方正在通话中', 'info');
        teardownCall(false);
        return;
      }

      if (sig.signalType === 'HANGUP') {
        pushToastRef.current(sig.reason || '对方已挂断通话', 'info');
        teardownCall(false);
      }
    });
  }, [armConnectingWatchdog, attachStreams, checkPeerConnected, flushOutgoingIce, flushPendingIce, teardownCall]);

  // 计时器与音视频 DOM 绑定（切换展开/小窗/独立弹窗/全屏/共享屏幕时立即重新绑定视频流，音频节点常驻零中断）
  useEffect(() => {
    attachStreams();
  }, [status, baseCallType, screenSharing, remoteHasVideo, cameraOff, minimized, popupPortalContainer, isFullscreen, attachStreams]);

  // 同步 Web 独立弹窗主题与标题
  useEffect(() => {
    const win = popupWinRef.current;
    if (!win || win.closed) return;
    try {
      const dstRoot = win.document.documentElement;
      dstRoot.setAttribute('data-theme', theme);
      dstRoot.setAttribute('data-lg-theme', theme);
      if (peerInfo) {
        const label = baseCallType === 'VIDEO' ? '视频通话' : '语音通话';
        win.document.title = `${label} · ${peerInfo.nickname} - 脉信 PulseIM`;
      }
    } catch {
      // ignore
    }
  }, [theme, peerInfo, baseCallType]);

  // 监听主文档全屏状态变化（Esc 退出全屏同步按钮图标）
  useEffect(() => {
    if (isDesktopStandalone || popupPortalContainer) return;
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [isDesktopStandalone, popupPortalContainer]);

  // 主页面关闭/刷新时同步关闭 Web 独立通话弹窗
  useEffect(() => {
    const onMainBeforeUnload = () => {
      if (popupWinRef.current && !popupWinRef.current.closed) {
        dockingBackRef.current = true;
        try {
          popupWinRef.current.close();
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener('beforeunload', onMainBeforeUnload);
    return () => window.removeEventListener('beforeunload', onMainBeforeUnload);
  }, []);

  // 窗口缩放时自动把悬浮窗约束在可见视口内
  useEffect(() => {
    if (!pos) return;
    const onResize = () => {
      const el = shellRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const minTop = isTauriRuntime() ? 44 : 12;
      setPos((prev) => {
        if (!prev) return prev;
        return {
          left: Math.max(12, Math.min(window.innerWidth - rect.width - 12, prev.left)),
          top: Math.max(minTop, Math.min(window.innerHeight - rect.height - 12, prev.top))
        };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [pos, minimized]);

  useEffect(() => {
    if (status !== 'connected') {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  // 仅在组件真正卸载时清理通话资源
  useEffect(() => {
    return () => {
      if (statusRef.current !== 'idle') {
        teardownCall(true);
      }
    };
  }, [teardownCall]);

  const handleAcceptIncoming = async () => {
    if (acceptingRef.current) return;
    const offerSig = pendingOfferRef.current;
    const activePeer = peerRef.current;
    if (!offerSig || !activePeer) return;
    const wantVideo = offerSig.mediaType === 'VIDEO' || offerSig.mediaType === 'SCREEN';

    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      pushToastRef.current('当前环境不支持 WebRTC 音视频通话（需 HTTPS 或本地桌面端）', 'error');
      teardownCall(true, 'REJECT', '对方浏览器不支持 WebRTC');
      return;
    }

    acceptingRef.current = true;
    setAccepting(true);

    // Web 端接听视频通话：同步占位独立弹窗但不抢焦点，避免遮挡主窗口的麦克风/摄像头权限授权提示
    let pendingPopup: Window | null = null;
    if (!isDesktopStandalone && !isTauriRuntime() && wantVideo && !popupWinRef.current) {
      pendingPopup = openCallPopupWindow(`视频通话 · ${activePeer.nickname} - 脉信 PulseIM`, false);
    }

    try {
      const iceConfigPromise = resolveRuntimeIceServers(tokenRef.current);
      let activeType: 'AUDIO' | 'VIDEO' = wantVideo ? 'VIDEO' : 'AUDIO';
      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: wantVideo
        });
      } catch (firstErr: any) {
        const isMissingDevice =
          firstErr?.name === 'NotFoundError' || firstErr?.name === 'DevicesNotFoundError';
        if (wantVideo && isMissingDevice) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            activeType = 'AUDIO';
            pushToastRef.current('未检测到摄像头，已用语音方式接听视频通话', 'info');
          } catch (secondErr: any) {
            if (secondErr?.name === 'NotFoundError' || secondErr?.name === 'DevicesNotFoundError') {
              stream = null;
              activeType = 'AUDIO';
              pushToastRef.current('未检测到麦克风/摄像头，已以仅收听模式接通', 'info');
            } else {
              throw secondErr;
            }
          }
        } else if (isMissingDevice) {
          stream = null;
          pushToastRef.current('未检测到麦克风，已以仅收听模式接通', 'info');
        } else {
          throw firstErr;
        }
      }

      const iceConfig = await iceConfigPromise;
      // 若等待授权或拉取 ICE 期间对方已挂断或状态已重置，立即释放媒体流
      if (callIdRef.current !== offerSig.callId || statusRef.current === 'idle') {
        stream?.getTracks().forEach((t) => t.stop());
        if (pendingPopup && !pendingPopup.closed) {
          try { pendingPopup.close(); } catch { /* ignore */ }
        }
        return;
      }
      hasTurnRelayRef.current = iceConfig.hasTurn;

      if (pendingPopup && !pendingPopup.closed) {
        adoptWebPopupWindow(pendingPopup, `视频通话 · ${activePeer.nickname} - 脉信 PulseIM`);
      }

      sdpSentRef.current = false;
      outgoingIceQueueRef.current = [];
      localStreamRef.current = stream;
      statusRef.current = 'connecting';
      setStatus('connecting');
      armConnectingWatchdog(offerSig.callId);

      const pc = createPeerConnection(activePeer.conversationId, activePeer.userId, activeType, iceConfig.iceServers);
      if (stream) {
        stream.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, stream!);
          if (track.kind === 'video') {
            screenSenderRef.current = sender;
          }
        });
      } else {
        pc.addTransceiver('audio', { direction: 'recvonly' });
        if (wantVideo) {
          pc.addTransceiver('video', { direction: 'recvonly' });
        }
      }

      await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerSig.sdp || '' }));
      await flushPendingIce(pc, offerSig.callId);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      const ok = sendRtcSignalRef.current({
        callId: offerSig.callId,
        conversationId: activePeer.conversationId,
        toUserId: activePeer.userId,
        signalType: 'ANSWER',
        mediaType: activeType,
        sdp: answer.sdp || ''
      });
      if (!ok) {
        teardownCall(false);
        return;
      }
      // ANSWER 发出后再顺序推送本端 ICE 候选，避免主叫端乱序
      flushOutgoingIce();
      attachStreams();
      checkPeerConnected(pc);
    } catch (err: any) {
      if (pendingPopup && !pendingPopup.closed) {
        try { pendingPopup.close(); } catch { /* ignore */ }
      }
      pushToastRef.current(formatMediaError(err, offerSig.mediaType === 'VIDEO'), 'error');
      teardownCall(true, 'REJECT', '对方音视频设备不可用');
    } finally {
      acceptingRef.current = false;
      setAccepting(false);
    }
  };

  const toggleMute = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !muted;
    stream.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    setMuted(next);
  };

  const toggleCamera = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !cameraOff;
    stream.getVideoTracks().forEach((t) => {
      t.enabled = !next;
    });
    setCameraOff(next);
  };

  const stopScreenShare = useCallback(async () => {
    const pc = pcRef.current;
    const activePeer = peerRef.current;
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      screenStreamRef.current = null;
    }

    const camTrack = localStreamRef.current?.getVideoTracks().find((t) => t.readyState === 'live') || null;
    if (pc) {
      const videoTransceiver = pc
        .getTransceivers()
        .find((t) => t.sender === screenSenderRef.current || t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video');
      const sender = screenSenderRef.current || videoTransceiver?.sender || null;
      if (sender) {
        try {
          await sender.replaceTrack(camTrack);
        } catch {
          // ignore
        }
      }
      // 语音通话停止共享屏幕：通知对方关闭共享画面，恢复纯语音界面（若对方自己还在共享则互不干扰）
      if (!camTrack && activePeer && callIdRef.current) {
        sendRtcSignalRef.current({
          callId: callIdRef.current,
          conversationId: activePeer.conversationId,
          toUserId: activePeer.userId,
          signalType: 'MEDIA_STATE',
          mediaType: 'AUDIO',
          reason: 'SCREEN_STOP'
        });
      }
    }

    screenSharingRef.current = false;
    setScreenSharing(false);
    attachStreams();
  }, [attachStreams]);

  const toggleScreenShare = async () => {
    const pc = pcRef.current;
    const activePeer = peerRef.current;
    if (!pc || !activePeer) return;
    if (screenSharingRef.current) {
      await stopScreenShare();
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      pushToastRef.current('当前环境不支持屏幕共享', 'error');
      return;
    }
    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screenStream.getVideoTracks()[0];
      if (!screenTrack) return;
      screenStreamRef.current = screenStream;

      // 查找已存在的视频 transceiver（覆盖：视频通话、自己二次共享、以及接听过对方共享后方向为 recvonly 的场景）
      const existingVideoTransceiver = pc
        .getTransceivers()
        .find((t) => t.sender === screenSenderRef.current || t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video');

      if (existingVideoTransceiver) {
        const needsRenegotiate =
          existingVideoTransceiver.currentDirection !== 'sendrecv' &&
          existingVideoTransceiver.currentDirection !== 'sendonly';
        existingVideoTransceiver.direction = 'sendrecv';
        await existingVideoTransceiver.sender.replaceTrack(screenTrack);
        screenSenderRef.current = existingVideoTransceiver.sender;
        if (needsRenegotiate) {
          await renegotiateWithPeer(pc, 'SCREEN', 'SCREEN_START');
        } else {
          // 复用既有 sendrecv 通道时显式通知对方立即展开视频画面
          sendRtcSignalRef.current({
            callId: callIdRef.current,
            conversationId: activePeer.conversationId,
            toUserId: activePeer.userId,
            signalType: 'MEDIA_STATE',
            mediaType: 'SCREEN',
            reason: 'SCREEN_START'
          });
        }
      } else {
        // 语音通话首次开启屏幕共享：新增视频轨并向对端发起 RENEGOTIATE
        screenSenderRef.current = pc.addTrack(screenTrack, screenStream);
        await renegotiateWithPeer(pc, 'SCREEN', 'SCREEN_START');
      }

      screenTrack.onended = () => {
        if (screenStreamRef.current === screenStream) {
          void stopScreenShare();
        }
      };
      screenSharingRef.current = true;
      setScreenSharing(true);
      attachStreams();
    } catch (err: any) {
      if (err?.name && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        pushToastRef.current('开启屏幕共享失败：' + (err.message || '请重试'), 'error');
      }
    }
  };

  if (status === 'idle' || !peerInfo) {
    return null;
  }

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');
  const timeClock = `${mm}:${ss}`;

  const hasLocalCamera = Boolean(baseCallType === 'VIDEO' && localStreamRef.current?.getVideoTracks().some((t) => t.readyState === 'live'));
  const hasLocalVisual = screenSharing || hasLocalCamera;
  const showVideoStage =
    (baseCallType === 'VIDEO' && status !== 'ringing-in') || screenSharing || remoteHasVideo;
  // 纯语音通话里仅本端开启屏幕共享时，主画面直接展示本端共享预览（而非黑框）
  const mainShowsLocalOnly = screenSharing && !remoteHasVideo && baseCallType === 'AUDIO';

  const modeLabel = screenSharing
    ? '屏幕共享'
    : remoteHasVideo && baseCallType === 'AUDIO'
      ? '对方共享屏幕'
      : baseCallType === 'VIDEO'
        ? '视频通话'
        : '语音通话';

  const statusText =
    status === 'ringing-out'
      ? `正在呼叫 ${peerInfo.nickname}...`
      : status === 'ringing-in'
        ? `${peerInfo.nickname} 邀请你进行${baseCallType === 'VIDEO' ? '视频' : '语音'}通话`
        : status === 'connecting'
          ? '正在建立加密通话通道...'
          : `${modeLabel}中 · ${timeClock}`;

  const shortStatus =
    status === 'connected'
      ? timeClock
      : status === 'ringing-out'
        ? '呼叫中...'
        : status === 'ringing-in'
          ? '来电中...'
          : '连接中...';

  const isPoppedOut = Boolean(popupPortalContainer && popupWinRef.current && !popupWinRef.current.closed);
  const isStandaloneView = isDesktopStandalone || isPoppedOut;
  const isScreenShareVideo = screenSharing || (remoteHasVideo && baseCallType === 'AUDIO');

  const handleToggleFullscreen = async () => {
    if (isDesktopStandalone) {
      const current = await isDesktopWindowFullscreen();
      const next = !current;
      const ok = await setDesktopWindowFullscreen(next);
      if (ok) setIsFullscreen(next);
      return;
    }

    const activeDoc = isPoppedOut && popupWinRef.current ? popupWinRef.current.document : document;
    const targetEl = isPoppedOut && popupWinRef.current
      ? popupWinRef.current.document.documentElement
      : shellRef.current;

    try {
      if (activeDoc.fullscreenElement) {
        await activeDoc.exitFullscreen();
        setIsFullscreen(false);
      } else if (targetEl && typeof targetEl.requestFullscreen === 'function') {
        await targetEl.requestFullscreen();
        setIsFullscreen(true);
      }
    } catch {
      pushToastRef.current('当前浏览器环境暂不支持全屏切换', 'info');
    }
  };

  const handlePopoutToOsWindow = () => {
    if (isDesktopStandalone || isTauriRuntime()) return;
    const title = `${modeLabel} · ${peerInfo.nickname} - 脉信 PulseIM`;
    const win = openCallPopupWindow(title);
    if (!win) {
      pushToastRef.current('浏览器拦截了独立窗口，请在地址栏允许弹窗后重试', 'info');
      return;
    }
    adoptWebPopupWindow(win, title);
  };

  const handleTogglePinDesktop = async () => {
    const next = !pinned;
    const ok = await setDesktopWindowAlwaysOnTop(next);
    if (ok) setPinned(next);
  };

  const handleToggleMaximizeDesktop = async () => {
    const next = await toggleMaximizeDesktopWindow();
    setIsMaximized(next);
  };

  const handleDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || isFullscreen) return;
    if ((e.target as HTMLElement | null)?.closest('button, a, input')) return;
    if (isDesktopStandalone) {
      void startDesktopWindowDragging();
      return;
    }
    if (isPoppedOut) return;
    const el = shellRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragStateRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top
    };
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleDragPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const ds = dragStateRef.current;
    const el = shellRef.current;
    if (!ds || ds.pointerId !== e.pointerId || !el) return;
    const rect = el.getBoundingClientRect();
    const minTop = isTauriRuntime() ? 44 : 12;
    const nextLeft = Math.max(12, Math.min(window.innerWidth - rect.width - 12, e.clientX - ds.offsetX));
    const nextTop = Math.max(minTop, Math.min(window.innerHeight - rect.height - 12, e.clientY - ds.offsetY));
    setPos({ left: nextLeft, top: nextTop });
  };

  const handleDragPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const ds = dragStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleResizePointerDown = (dir: ResizeDir) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isFullscreen || isStandaloneView || minimized) return;
    e.preventDefault();
    e.stopPropagation();
    const el = shellRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    resizeStateRef.current = {
      pointerId: e.pointerId,
      dir,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      startWidth: rect.width,
      startHeight: rect.height
    };
    setResizing(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rs = resizeStateRef.current;
    if (!rs || rs.pointerId !== e.pointerId) return;
    const dx = e.clientX - rs.startX;
    const dy = e.clientY - rs.startY;
    const minW = showVideoStage ? 360 : 320;
    const minH = showVideoStage ? 280 : 240;
    const minTop = isTauriRuntime() ? 44 : 12;
    const maxW = Math.max(minW, window.innerWidth - 24);
    const maxH = Math.max(minH, window.innerHeight - minTop - 12);

    let nextLeft = rs.startLeft;
    let nextTop = rs.startTop;
    let nextWidth = rs.startWidth;
    let nextHeight = rs.startHeight;

    if (rs.dir.includes('e')) {
      nextWidth = Math.max(minW, Math.min(maxW, rs.startWidth + dx));
    }
    if (rs.dir.includes('s')) {
      nextHeight = Math.max(minH, Math.min(maxH, rs.startHeight + dy));
    }
    if (rs.dir.includes('w')) {
      const clampedW = Math.max(minW, Math.min(rs.startLeft + rs.startWidth - 12, rs.startWidth - dx));
      nextLeft = rs.startLeft + (rs.startWidth - clampedW);
      nextWidth = clampedW;
    }
    if (rs.dir.includes('n')) {
      const clampedH = Math.max(minH, Math.min(rs.startTop + rs.startHeight - minTop, rs.startHeight - dy));
      nextTop = rs.startTop + (rs.startHeight - clampedH);
      nextHeight = clampedH;
    }

    // 约束不超出右/下视口
    if (nextLeft + nextWidth > window.innerWidth - 12) {
      nextWidth = Math.max(minW, window.innerWidth - 12 - nextLeft);
    }
    if (nextTop + nextHeight > window.innerHeight - 12) {
      nextHeight = Math.max(minH, window.innerHeight - 12 - nextTop);
    }

    setPos({ left: Math.round(nextLeft), top: Math.round(nextTop) });
    setSize({ width: Math.round(nextWidth), height: Math.round(nextHeight) });
  };

  const handleResizePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rs = resizeStateRef.current;
    if (!rs || rs.pointerId !== e.pointerId) return;
    resizeStateRef.current = null;
    setResizing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const defaultTop = isTauriRuntime() ? 52 : 18;
  const shellStyle = isStandaloneView || isFullscreen
    ? undefined
    : {
        ...(pos ? { left: pos.left, top: pos.top } : { right: 20, top: defaultTop }),
        ...(!minimized && size ? { width: size.width, height: size.height } : {})
      };

  const dotClass =
    status === 'connected'
      ? 'rtc-live-dot connected'
      : status === 'ringing-in' || status === 'ringing-out'
        ? 'rtc-live-dot ringing'
        : 'rtc-live-dot';

  const headerActions = (
    <div className="rtc-header-actions">
      {isDesktopStandalone ? (
        <>
          <button
            type="button"
            className={`rtc-float-icon-btn${pinned ? ' active' : ''}`}
            title={pinned ? '取消窗口置顶' : '窗口置顶'}
            aria-label={pinned ? '取消窗口置顶' : '窗口置顶'}
            onClick={() => void handleTogglePinDesktop()}
          >
            <Pin size={13} />
          </button>
          <button
            type="button"
            className={`rtc-float-icon-btn${isFullscreen ? ' active' : ''}`}
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏'}
            aria-label={isFullscreen ? '退出全屏' : '全屏'}
            onClick={() => void handleToggleFullscreen()}
          >
            {isFullscreen ? <Shrink size={13} /> : <Expand size={13} />}
          </button>
          <button
            type="button"
            className="rtc-float-icon-btn"
            title="最小化"
            aria-label="最小化"
            onClick={() => void minimizeDesktopWindow()}
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="rtc-float-icon-btn"
            title={isMaximized ? '还原窗口' : '最大化'}
            aria-label={isMaximized ? '还原窗口' : '最大化'}
            onClick={() => void handleToggleMaximizeDesktop()}
          >
            {isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
          <button
            type="button"
            className="rtc-float-icon-btn danger"
            title="关闭窗口并挂断通话"
            aria-label="关闭窗口并挂断通话"
            onClick={() => teardownCall(true, status === 'ringing-in' ? 'REJECT' : 'HANGUP')}
          >
            <X size={13} />
          </button>
        </>
      ) : isPoppedOut ? (
        <>
          <button
            type="button"
            className={`rtc-float-icon-btn${isFullscreen ? ' active' : ''}`}
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏'}
            aria-label={isFullscreen ? '退出全屏' : '全屏'}
            onClick={() => void handleToggleFullscreen()}
          >
            {isFullscreen ? <Shrink size={13} /> : <Expand size={13} />}
          </button>
          <button
            type="button"
            className="rtc-float-icon-btn"
            title="收回主窗口（不中断通话）"
            aria-label="收回主窗口"
            onClick={() => closeWebPopupWindow(true)}
          >
            <ArrowDownLeft size={13} />
          </button>
        </>
      ) : (
        <>
          {!isTauriRuntime() ? (
            <Tooltip content="以独立系统窗口打开">
              <button
                type="button"
                className="rtc-float-icon-btn"
                aria-label="以独立系统窗口打开"
                onClick={handlePopoutToOsWindow}
              >
                <ExternalLink size={13} />
              </button>
            </Tooltip>
          ) : null}
          {showVideoStage ? (
            <Tooltip content={isFullscreen ? '退出全屏 (Esc)' : '全屏显示'}>
              <button
                type="button"
                className={`rtc-float-icon-btn${isFullscreen ? ' active' : ''}`}
                aria-label={isFullscreen ? '退出全屏' : '全屏显示'}
                onClick={() => void handleToggleFullscreen()}
              >
                {isFullscreen ? <Shrink size={13} /> : <Expand size={13} />}
              </button>
            </Tooltip>
          ) : null}
          {status !== 'ringing-in' && !isFullscreen ? (
            <Tooltip content="收起为悬浮小窗（边聊边看）">
              <button
                type="button"
                className="rtc-float-icon-btn"
                aria-label="收起为悬浮小窗"
                onClick={() => setMinimized(true)}
              >
                <Minimize2 size={13} />
              </button>
            </Tooltip>
          ) : null}
        </>
      )}
    </div>
  );

  const callBody = (
    <div
      ref={shellRef}
      className={`rtc-floating-shell${dragging ? ' is-dragging' : ''}${resizing ? ' is-resizing' : ''}${isStandaloneView ? ' is-standalone' : ''}${isFullscreen ? ' is-fullscreen' : ''}${size && !minimized && !isStandaloneView && !isFullscreen ? ' is-custom-size' : ''}`}
      style={shellStyle}
      role="region"
      aria-label="实时音视频通话窗口"
      data-rtc-status={status}
      data-rtc-screen={screenSharing ? 'on' : 'off'}
      data-rtc-remote-video={remoteHasVideo ? 'on' : 'off'}
      data-rtc-minimized={minimized ? 'on' : 'off'}
    >
      {/* 音频播放节点常驻根部，展开、收起、全屏与弹窗切换时音频零中断 */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        style={{ width: 0, height: 0, position: 'absolute', opacity: 0, pointerEvents: 'none' }}
      />

      {minimized && !isStandaloneView && !isFullscreen ? (
        showVideoStage ? (
          /* 视频/屏幕共享画中画（PiP）悬浮小窗 */
          <GlassSurface
            size="large"
            radius={18}
            refraction={24}
            chroma
            className="rtc-pip-card"
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onPointerCancel={handleDragPointerUp}
          >
            <div
              className="rtc-pip-video-box"
              title="拖拽移动位置 · 双击展开大窗"
              onDoubleClick={() => setMinimized(false)}
            >
              {mainShowsLocalOnly ? (
                <video ref={localVideoRef} autoPlay playsInline muted className="rtc-remote-video" />
              ) : (
                <video ref={remoteVideoRef} autoPlay playsInline className="rtc-remote-video" />
              )}
              <div className="rtc-pip-badge">
                <span className={dotClass} />
                <span className="tabular">{mainShowsLocalOnly ? `共享中 · ${shortStatus}` : shortStatus}</span>
              </div>
            </div>
            <div className="rtc-pip-footer">
              <span className="rtc-pip-name">{peerInfo.nickname}</span>
              <div className="rtc-mini-actions">
                <Tooltip content={muted ? '取消静音' : '静音'}>
                  <button
                    type="button"
                    className={`rtc-float-icon-btn${muted ? ' active' : ''}`}
                    aria-label={muted ? '取消静音' : '静音'}
                    onClick={toggleMute}
                  >
                    {muted ? <MicOff size={13} /> : <Mic size={13} />}
                  </button>
                </Tooltip>
                <Tooltip content="展开通话窗口">
                  <button
                    type="button"
                    className="rtc-float-icon-btn"
                    aria-label="展开通话窗口"
                    onClick={() => setMinimized(false)}
                  >
                    <Maximize2 size={13} />
                  </button>
                </Tooltip>
                <Tooltip content="挂断通话">
                  <button
                    type="button"
                    className="rtc-float-icon-btn danger"
                    aria-label="挂断通话"
                    onClick={() => teardownCall(true, 'HANGUP')}
                  >
                    <PhoneOff size={13} />
                  </button>
                </Tooltip>
              </div>
            </div>
          </GlassSurface>
        ) : (
          /* 语音通话悬浮小胶囊 */
          <GlassSurface
            size="small"
            radius="pill"
            refraction={24}
            chroma
            className="rtc-mini-pill"
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onPointerCancel={handleDragPointerUp}
            onDoubleClick={() => setMinimized(false)}
          >
            <UserAvatar name={peerInfo.nickname} src={peerInfo.avatar} size="xs" />
            <div className="rtc-mini-meta">
              <strong>{peerInfo.nickname}</strong>
              <span className="tabular">{shortStatus}</span>
            </div>
            <div className="rtc-mini-actions">
              <Tooltip content={muted ? '取消静音' : '静音'}>
                <button
                  type="button"
                  className={`rtc-float-icon-btn${muted ? ' active' : ''}`}
                  aria-label={muted ? '取消静音' : '静音'}
                  onClick={toggleMute}
                >
                  {muted ? <MicOff size={13} /> : <Mic size={13} />}
                </button>
              </Tooltip>
              <Tooltip content="展开通话窗口">
                <button
                  type="button"
                  className="rtc-float-icon-btn"
                  aria-label="展开通话窗口"
                  onClick={() => setMinimized(false)}
                >
                  <Maximize2 size={13} />
                </button>
              </Tooltip>
              <Tooltip content="挂断通话">
                <button
                  type="button"
                  className="rtc-float-icon-btn danger"
                  aria-label="挂断通话"
                  onClick={() => teardownCall(true, status === 'ringing-in' ? 'REJECT' : 'HANGUP')}
                >
                  <PhoneOff size={13} />
                </button>
              </Tooltip>
            </div>
          </GlassSurface>
        )
      ) : (
        /* 展开态通话窗（支持自由调节大小、全屏、以及独立系统窗口模式） */
        <GlassSurface
          size="large"
          radius={isStandaloneView || isFullscreen ? 0 : 24}
          refraction={isStandaloneView || isFullscreen ? 0 : 28}
          chroma={!isStandaloneView && !isFullscreen}
          className={`rtc-call-card${showVideoStage ? ' is-video' : ''}${isStandaloneView ? ' is-standalone' : ''}${isFullscreen ? ' is-fullscreen' : ''}`}
        >
          <div
            className="rtc-float-header"
            title={
              isDesktopStandalone
                ? '拖动移动系统窗口 · 双击最大化'
                : isPoppedOut
                  ? '独立系统通话窗口 · 可拖拽系统边框自由调整大小'
                  : '按住拖移位置 · 拖拽边缘或右下角可自由调整大小'
            }
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onPointerCancel={handleDragPointerUp}
            onDoubleClick={isDesktopStandalone ? () => void handleToggleMaximizeDesktop() : undefined}
          >
            <div className="rtc-float-title">
              {!isStandaloneView && !isFullscreen ? (
                <GripHorizontal size={14} style={{ opacity: 0.6, flexShrink: 0 }} />
              ) : null}
              <span className={dotClass} />
              <span>{modeLabel}</span>
              <span className="rtc-float-peer">· {peerInfo.nickname}</span>
              {status === 'connected' ? <span className="tabular">· {timeClock}</span> : null}
            </div>
            {headerActions}
          </div>

          {showVideoStage ? (
            <div
              className="rtc-video-stage"
              onDoubleClick={() => void handleToggleFullscreen()}
              title="双击切换全屏"
            >
              {mainShowsLocalOnly ? (
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`rtc-remote-video${isScreenShareVideo ? ' is-contain' : ''}`}
                />
              ) : (
                <>
                  <video
                    ref={remoteVideoRef}
                    autoPlay
                    playsInline
                    className={`rtc-remote-video${isScreenShareVideo ? ' is-contain' : ''}`}
                  />
                  {hasLocalVisual ? (
                    <video ref={localVideoRef} autoPlay playsInline muted className="rtc-local-video" />
                  ) : null}
                </>
              )}
              <div className="rtc-video-overlay-bar">
                <strong>{mainShowsLocalOnly ? '正在共享我的屏幕 · 对方可见' : peerInfo.nickname}</strong>
                <span className="tabular">{shortStatus}</span>
              </div>
            </div>
          ) : (
            <div className="rtc-audio-stage">
              <div className={`rtc-avatar-ring${status === 'ringing-in' || status === 'ringing-out' ? ' pulsing' : ''}`}>
                <UserAvatar name={peerInfo.nickname} src={peerInfo.avatar} size="lg" />
              </div>
              <h3 style={{ margin: '10px 0 4px', fontSize: 17 }}>{peerInfo.nickname}</h3>
              <Text variant="footnote" tone="secondary" style={{ margin: 0 }}>
                {statusText}
              </Text>
            </div>
          )}

          <div className="rtc-controls">
            {status === 'ringing-in' ? (
              <>
                <GlassButton
                  variant="glass"
                  controlSize="small"
                  refraction={16}
                  className="rtc-btn-danger"
                  icon={<PhoneOff size={15} />}
                  onClick={() => teardownCall(true, 'REJECT')}
                >
                  拒绝
                </GlassButton>
                <GlassButton
                  variant="glassProminent"
                  controlSize="small"
                  refraction={18}
                  chroma
                  disabled={accepting}
                  className="rtc-btn-accept"
                  icon={baseCallType === 'VIDEO' ? <Video size={15} /> : <Phone size={15} />}
                  onClick={() => void handleAcceptIncoming()}
                >
                  {accepting ? '接听中...' : '接听'}
                </GlassButton>
              </>
            ) : (
              <>
                <GlassButton
                  variant="glass"
                  controlSize="small"
                  refraction={16}
                  icon={muted ? <MicOff size={15} /> : <Mic size={15} />}
                  onClick={toggleMute}
                >
                  {muted ? '取消静音' : '静音'}
                </GlassButton>
                {baseCallType === 'VIDEO' ? (
                  <GlassButton
                    variant="glass"
                    controlSize="small"
                    refraction={16}
                    icon={cameraOff ? <VideoOff size={15} /> : <Video size={15} />}
                    onClick={toggleCamera}
                  >
                    {cameraOff ? '开摄像头' : '关摄像头'}
                  </GlassButton>
                ) : null}
                {status === 'connected' ? (
                  <GlassButton
                    variant={screenSharing ? 'glassProminent' : 'glass'}
                    controlSize="small"
                    refraction={16}
                    icon={<MonitorUp size={15} />}
                    onClick={() => void toggleScreenShare()}
                  >
                    {screenSharing ? '停止共享' : '共享屏幕'}
                  </GlassButton>
                ) : null}
                <GlassButton
                  variant="glass"
                  controlSize="small"
                  refraction={16}
                  className="rtc-btn-danger"
                  icon={<PhoneOff size={15} />}
                  onClick={() => teardownCall(true, 'HANGUP')}
                >
                  挂断
                </GlassButton>
              </>
            )}
          </div>

          {/* 页内浮窗模式下的四边 + 四角自由缩放热区 */}
          {!isStandaloneView && !isFullscreen ? (
            <>
              <div
                className="rtc-resize-handle rtc-resize-n"
                onPointerDown={handleResizePointerDown('n')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
              <div
                className="rtc-resize-handle rtc-resize-s"
                onPointerDown={handleResizePointerDown('s')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
              <div
                className="rtc-resize-handle rtc-resize-e"
                onPointerDown={handleResizePointerDown('e')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
              <div
                className="rtc-resize-handle rtc-resize-w"
                onPointerDown={handleResizePointerDown('w')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
              <div
                className="rtc-resize-handle rtc-resize-nw"
                onPointerDown={handleResizePointerDown('nw')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
              <div
                className="rtc-resize-handle rtc-resize-ne"
                onPointerDown={handleResizePointerDown('ne')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
              <div
                className="rtc-resize-handle rtc-resize-sw"
                onPointerDown={handleResizePointerDown('sw')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
              <div
                className="rtc-resize-handle rtc-resize-se"
                title="拖拽自由调节窗口大小"
                onPointerDown={handleResizePointerDown('se')}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
              />
            </>
          ) : null}
        </GlassSurface>
      )}
    </div>
  );

  if (isPoppedOut && popupPortalContainer) {
    return createPortal(callBody, popupPortalContainer);
  }
  return callBody;
}
