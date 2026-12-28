import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownLeft,
  Check,
  ChevronUp,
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
  Square,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import { GlassSurface, Tooltip } from '@ttqtt/liquid-glass-react';
import { registerRtcSignalListener, useChatStore } from '../stores/chat';
import type { RtcSignalPayload } from '../types/im';
import {
  acquireLocalMediaStream,
  compareUserId,
  describeMediaDegradeReason,
  formatDeviceLabel,
  formatMediaError,
  hydratePopupDocument,
  openCallPopupWindow,
  readSavedDeviceId,
  resolveRuntimeIceServers,
  RTC_CAM_DEVICE_KEY,
  RTC_MIC_DEVICE_KEY,
  RTC_SPEAKER_DEVICE_KEY,
  saveDeviceId,
  type AcquiredMediaResult,
  type CallStatus
} from '../utils/rtcHelpers';
import {
  closeDesktopWindow,
  emitDesktopEvent,
  isDesktopWindowFullscreen,
  isTauriRuntime,
  listenDesktopWindowMaximized,
  minimizeDesktopWindow,
  setDesktopWindowAlwaysOnTop,
  setDesktopWindowFullscreen,
  startDesktopWindowDragging,
  toggleMaximizeDesktopWindow
} from '../utils/runtime';
import type { ToastTone } from '../utils/userFeedback';
import { UserAvatar } from './UserAvatar';

export { openCallPopupWindow };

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
  /** 通话回归 idle 时通知宿主（用于主窗回退模式自动复位 desktopRtcFallback） */
  onCallIdle?: () => void;
  /** 当桌面端独立通话窗处于活跃状态时挂起主窗信令监听，避免双窗争抢信令 */
  suspended?: boolean;
}

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export function RtcCallModal({
  outgoingRequest,
  onClearOutgoing,
  standaloneMode,
  initialOfferSignal,
  onClearInitialOffer,
  onStandaloneClose,
  onCallIdle,
  suspended = false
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
  const [speakerMuted, setSpeakerMuted] = useState(false);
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
  const [isExpandedLayout, setIsExpandedLayout] = useState(false);
  const [chromeIdle, setChromeIdle] = useState(false);
  const [swapLocalMain, setSwapLocalMain] = useState(false);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>(() => readSavedDeviceId(RTC_MIC_DEVICE_KEY));
  const [selectedSpeakerId, setSelectedSpeakerId] = useState<string>(() => readSavedDeviceId(RTC_SPEAKER_DEVICE_KEY));
  const [selectedCamId, setSelectedCamId] = useState<string>(() => readSavedDeviceId(RTC_CAM_DEVICE_KEY));
  const [deviceMenu, setDeviceMenu] = useState<'mic' | 'speaker' | 'cam' | null>(null);
  const [popupPortalContainer, setPopupPortalContainer] = useState<HTMLElement | null>(null);
  const chromeIdleTimerRef = useRef<number | null>(null);
  const speakerMutedRef = useRef(false);
  speakerMutedRef.current = speakerMuted;
  const selectedMicIdRef = useRef(selectedMicId);
  selectedMicIdRef.current = selectedMicId;
  const selectedSpeakerIdRef = useRef(selectedSpeakerId);
  selectedSpeakerIdRef.current = selectedSpeakerId;
  const selectedCamIdRef = useRef(selectedCamId);
  selectedCamIdRef.current = selectedCamId;
  const deviceMenuRef = useRef(deviceMenu);
  deviceMenuRef.current = deviceMenu;
  const controlsWrapRef = useRef<HTMLDivElement | null>(null);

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
  const onCallIdleRef = useRef(onCallIdle);
  onCallIdleRef.current = onCallIdle;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;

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
  /** 双向同时呼叫碰撞时暂存对方 OFFER（用于兼容旧版客户端回复 BUSY 时的无缝回退接通） */
  const collidingIncomingOfferRef = useRef<{ offer: RtcSignalPayload; receivedAt: number } | null>(null);
  /** 正在进行中的本地媒体采集 Promise，双向呼叫礼让合并时直接复用，避免 Windows 重复抢占摄像头 */
  const pendingMediaPromiseRef = useRef<{
    wantVideo: boolean;
    promise: Promise<AcquiredMediaResult>;
    adopted: boolean;
  } | null>(null);
  const micSwitchSeqRef = useRef(0);
  const camSwitchSeqRef = useRef(0);
  const screenSharePendingRef = useRef(false);
  const closingStandaloneRef = useRef(false);
  const acceptIncomingOfferRef = useRef<
    ((offerSig: RtcSignalPayload, opts?: { autoMerged?: boolean; existingPopup?: Window | null }) => Promise<void>) | null
  >(null);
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
      localVideoRef.current.muted = true;
      if (localVideoRef.current.srcObject !== localMedia) {
        localVideoRef.current.srcObject = localMedia;
      }
      void localVideoRef.current.play().catch(() => {});
    }
    if (remoteVideoRef.current && remoteStreamRef.current) {
      // 所有远端通话音频均由常驻 <audio ref={remoteAudioRef} /> 单轨承载，视频节点恒静音防双轨叠音及扬声器静音/切设备失效
      remoteVideoRef.current.muted = true;
      if (remoteVideoRef.current.srcObject !== remoteStreamRef.current) {
        remoteVideoRef.current.srcObject = remoteStreamRef.current;
      }
      void remoteVideoRef.current.play().catch(() => {});
    }
    if (remoteAudioRef.current && remoteStreamRef.current) {
      if (remoteAudioRef.current.srcObject !== remoteStreamRef.current) {
        remoteAudioRef.current.srcObject = remoteStreamRef.current;
      }
      remoteAudioRef.current.muted = speakerMutedRef.current;
      const sinkId = selectedSpeakerIdRef.current;
      if (sinkId && typeof (remoteAudioRef.current as any).setSinkId === 'function') {
        void (remoteAudioRef.current as any).setSinkId(sinkId).catch(() => {});
      }
      void remoteAudioRef.current.play().catch(() => {});
    }
  }, []);

  const teardownCall = useCallback(
    (
      notifyRemote = false,
      signalType: 'HANGUP' | 'REJECT' = 'HANGUP',
      reason?: string,
      terminalToast?: { text: string; type?: ToastTone }
    ) => {
      clearCallTimers();
      const activePeer = peerRef.current;
      const activeCallId = callIdRef.current;
      const activeBaseType = baseCallTypeRef.current;
      let signalPromise: Promise<unknown> | null = null;
      if (notifyRemote && activePeer && activeCallId) {
        const res = sendRtcSignalRef.current({
          callId: activeCallId,
          conversationId: activePeer.conversationId,
          toUserId: activePeer.userId,
          signalType,
          mediaType: activeBaseType,
          reason
        });
        if (res && typeof (res as Promise<unknown>).then === 'function') {
          signalPromise = res as Promise<unknown>;
        }
      }
      let toastPromise: Promise<unknown> | null = null;
      if (terminalToast?.text) {
        if (isDesktopStandalone && isTauriRuntime()) {
          toastPromise = emitDesktopEvent('pulseim:forward-toast', {
            text: terminalToast.text,
            type: terminalToast.type || 'info'
          });
        } else {
          pushToastRef.current(terminalToast.text, terminalToast.type || 'info');
        }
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
      collidingIncomingOfferRef.current = null;
      pendingMediaPromiseRef.current = null;
      screenSharePendingRef.current = false;
      micSwitchSeqRef.current++;
      camSwitchSeqRef.current++;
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
      setSpeakerMuted(false);
      setDeviceMenu(null);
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
      setIsMaximized(false);
      setSwapLocalMain(false);
      setChromeIdle(false);
      if (chromeIdleTimerRef.current) {
        window.clearTimeout(chromeIdleTimerRef.current);
        chromeIdleTimerRef.current = null;
      }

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

      onCallIdleRef.current?.();

      if (isDesktopStandalone && !closingStandaloneRef.current) {
        closingStandaloneRef.current = true;
        const flushAndClose = async () => {
          const waits: Array<Promise<unknown>> = [];
          if (signalPromise) waits.push(signalPromise.catch(() => {}));
          if (toastPromise) waits.push(toastPromise.catch(() => {}));
          waits.push(setDesktopWindowFullscreen(false).catch(() => {}));
          await Promise.race([
            Promise.allSettled(waits),
            new Promise((resolve) => window.setTimeout(resolve, 450))
          ]);
          onStandaloneCloseRef.current?.();
        };
        void flushAndClose();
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
          teardownCall(false, 'HANGUP', undefined, { text: '音视频通话连接已断开', type: 'info' });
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
              teardownCall(false, 'HANGUP', undefined, { text: '网络波动导致通话断开', type: 'info' });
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

  const canRenegotiateNow = useCallback((pc: RTCPeerConnection | null): boolean => {
    return Boolean(pc && pcRef.current === pc && statusRef.current === 'connected' && pc.signalingState === 'stable');
  }, []);

  const renegotiateWithPeer = useCallback(
    async (
      pc: RTCPeerConnection,
      mediaType: 'AUDIO' | 'VIDEO' | 'SCREEN',
      reason?: string,
      iceRestart = false
    ) => {
      const activePeer = peerRef.current;
      if (!activePeer || !callIdRef.current || pcRef.current !== pc) return;
      if (pc.signalingState !== 'stable') return;
      if (!iceRestart && statusRef.current !== 'connected') return;
      makingOfferRef.current = true;
      // 暂存重协商期间产生的新 ufrag ICE 候选，确保 RENEGOTIATE SDP 先于新候选送达对端
      sdpSentRef.current = false;
      outgoingIceQueueRef.current = [];
      try {
        const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        await pc.setLocalDescription(offer);
        if (pcRef.current !== pc || !callIdRef.current) return;
        await sendRtcSignalRef.current({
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
          teardownCall(true, 'HANGUP', '通话连接超时', {
            text: hasTurnRelayRef.current
              ? '通话暂时未能接通：当前网络波动较大，请稍后重拨'
              : '通话暂时未能接通：当前网络环境受限，请切换网络后重拨',
            type: 'warning'
          });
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
      onCallIdleRef.current?.();
      return;
    }
    if (statusRef.current !== 'idle') {
      // 微信式体验：当前正收到同一联系人的来电时，用户直接点呼叫按钮 -> 视为立即接听该来电
      if (
        statusRef.current === 'ringing-in' &&
        pendingOfferRef.current &&
        String(peerRef.current?.userId || '') === String(req.peerUserId)
      ) {
        void acceptIncomingOfferRef.current?.(pendingOfferRef.current, {
          autoMerged: true,
          existingPopup: req.popupWindow ?? null
        });
        return;
      }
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
      teardownCall(false, 'HANGUP', undefined, {
        text: '当前环境不支持 WebRTC 音视频通话（需 HTTPS 或本地桌面端）',
        type: 'error'
      });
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
    collidingIncomingOfferRef.current = null;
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
        const wantVideo = req.callType === 'VIDEO';
        const mediaPromise = acquireLocalMediaStream(
          wantVideo,
          selectedMicIdRef.current,
          selectedCamIdRef.current
        );
        const mediaEntry = { wantVideo, promise: mediaPromise, adopted: false };
        pendingMediaPromiseRef.current = mediaEntry;
        const acquired = await mediaPromise;
        if (pendingMediaPromiseRef.current === mediaEntry) {
          pendingMediaPromiseRef.current = null;
        }
        const stream = acquired.stream;
        const finalType: 'AUDIO' | 'VIDEO' = req.callType;

        const iceConfig = await iceConfigPromise;
        if (callIdRef.current !== callId || statusRef.current === 'idle') {
          // 若已被双向呼叫自动合并接管（adopted）或已绑定 localStreamRef，切勿提前停止共享流音视频轨
          if (stream && !mediaEntry.adopted && localStreamRef.current !== stream) {
            stream.getTracks().forEach((t) => t.stop());
          }
          return;
        }
        if (acquired.notice) {
          pushToastRef.current(acquired.notice.text, acquired.notice.tone);
        }
        setMuted(!acquired.hasAudio);
        if (wantVideo) {
          setCameraOff(!acquired.hasVideo);
        }

        hasTurnRelayRef.current = iceConfig.hasTurn;
        localStreamRef.current = stream;
        const pc = createPeerConnection(req.conversationId, req.peerUserId, finalType, iceConfig.iceServers);
        const audioTrack = stream?.getAudioTracks()[0] || null;
        const videoTrack = stream?.getVideoTracks()[0] || null;
        if (audioTrack && stream) {
          pc.addTrack(audioTrack, stream);
        } else {
          pc.addTransceiver('audio', { direction: 'recvonly' });
        }
        if (wantVideo) {
          if (videoTrack && stream) {
            screenSenderRef.current = pc.addTrack(videoTrack, stream);
          } else {
            pc.addTransceiver('video', { direction: 'recvonly' });
          }
        }

        makingOfferRef.current = true;
        let offer: RTCSessionDescriptionInit;
        try {
          offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
        } finally {
          makingOfferRef.current = false;
        }

        if (callIdRef.current !== callId || pcRef.current !== pc || (statusRef.current as CallStatus) === 'idle') {
          return;
        }

        const ok = await sendRtcSignalRef.current({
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
            teardownCall(true, 'HANGUP', '呼叫超时', {
              text: '对方暂时无人接听，已自动挂断',
              type: 'info'
            });
          }
        }, 45000);
      } catch (err: any) {
        // 若期间已通过双向呼叫合并切换到对方新 callId，绝不能误杀已接通的新通话
        if (callIdRef.current !== callId) {
          return;
        }
        const fallbackOffer = collidingIncomingOfferRef.current?.offer || null;
        if (fallbackOffer && callIdRef.current === callId) {
          collidingIncomingOfferRef.current = null;
          void acceptIncomingOfferRef.current?.(fallbackOffer, { autoMerged: true });
          return;
        }
        teardownCall(false, 'HANGUP', undefined, {
          text: formatMediaError(err, req.callType === 'VIDEO'),
          type: 'error'
        });
      }
    })();
  }, [outgoingRequest, adoptWebPopupWindow, attachStreams, createPeerConnection, flushOutgoingIce, teardownCall]);

  // Tauri 桌面端独立通话窗接收宿主传来的初始来电 OFFER
  useEffect(() => {
    if (!initialOfferSignal) return;
    const sig = initialOfferSignal;
    onClearInitialOffer?.();
    if (statusRef.current !== 'idle') {
      if (sig.callId && sig.callId === callIdRef.current) return;
      const incomingFrom = String(sig.fromUserId || '');
      const activePeerId = String(peerRef.current?.userId || '');
      if (!incomingFrom || incomingFrom !== activePeerId) {
        void sendRtcSignalRef.current({
          callId: sig.callId,
          conversationId: sig.conversationId,
          toUserId: incomingFrom,
          signalType: 'BUSY',
          mediaType: sig.mediaType,
          reason: '对方正在通话中'
        });
      }
      return;
    }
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
      if (suspendedRef.current && statusRef.current === 'idle') {
        return;
      }
      const myUserId = currentUserRef.current?.id ? String(currentUserRef.current.id) : '';
      const isSelfEcho = Boolean(sig.fromUserId && myUserId && String(sig.fromUserId) === myUserId);

      // 自己多端同步的回显事件：仅在「本端正在来电振铃、其他端已接听/拒接/挂断」时停止振铃
      if (isSelfEcho) {
        if (
          statusRef.current === 'ringing-in' &&
          (!sig.callId || !callIdRef.current || sig.callId === callIdRef.current) &&
          (sig.signalType === 'ANSWER' || sig.signalType === 'REJECT' || sig.signalType === 'HANGUP')
        ) {
          teardownCall(false, 'HANGUP', undefined, { text: '已在其他登录端处理该通话', type: 'info' });
        }
        return;
      }

      if (sig.signalType === 'OFFER') {
        if (statusRef.current !== 'idle') {
          if (sig.callId && sig.callId === callIdRef.current) {
            return;
          }
          const incomingFrom = String(sig.fromUserId || '');
          const activePeerId = String(peerRef.current?.userId || '');
          const isSamePeer = Boolean(incomingFrom && activePeerId && incomingFrom === activePeerId);

          if (isSamePeer) {
            // 微信式双向同时呼叫自动合并（Glare Resolution）：绝不互发 BUSY 导致双边忙线
            if (statusRef.current === 'ringing-out') {
              const shouldYield = compareUserId(myUserId, incomingFrom) < 0;
              if (!shouldYield) {
                // 本端作为保留主叫方：静默忽略碰撞 OFFER 并暂存兜底，等待对方自动接听本端 OFFER
                collidingIncomingOfferRef.current = { offer: sig, receivedAt: Date.now() };
                return;
              }
              // 本端作为礼让方：静默切换并自动接听对方 OFFER，零忙线记录直接接通
              clearCallTimers();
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
              collidingIncomingOfferRef.current = null;
              callIdRef.current = sig.callId;
              isCallerRef.current = false;
              iceRestartTriedRef.current = false;
              sdpSentRef.current = false;
              outgoingIceQueueRef.current = [];
              pendingOfferRef.current = sig;
              for (const key of Array.from(pendingIceByCallIdRef.current.keys())) {
                if (key !== sig.callId) pendingIceByCallIdRef.current.delete(key);
              }
              const mergedType = sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN' ? 'VIDEO' : 'AUDIO';
              baseCallTypeRef.current = mergedType;
              setBaseCallType(mergedType);
              pushToastRef.current('对方也在呼叫你，正在自动接通…', 'info');
              void acceptIncomingOfferRef.current?.(sig, { autoMerged: true });
              return;
            }
            if (statusRef.current === 'ringing-in') {
              // 同一联系人重发最新 OFFER 时静默刷新，不误报忙线
              callIdRef.current = sig.callId;
              pendingOfferRef.current = sig;
              const incomingType = sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN' ? 'VIDEO' : 'AUDIO';
              baseCallTypeRef.current = incomingType;
              setBaseCallType(incomingType);
              return;
            }
            // 正在与同一联系人连接/通话中，静默忽略迟到的碰撞 OFFER
            return;
          }

          // 真正正在与第三方通话中：向新来电回复忙线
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
        collidingIncomingOfferRef.current = null;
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

      // 空闲态或尚未绑定 callId 时，直接忽略旧通话迟到的终态与媒体状态信令，绝不误杀刚打开的新通话窗
      if (
        (statusRef.current === 'idle' || !callIdRef.current) &&
        (sig.signalType === 'HANGUP' ||
          sig.signalType === 'REJECT' ||
          sig.signalType === 'BUSY' ||
          sig.signalType === 'MEDIA_STATE')
      ) {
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
            const polite = compareUserId(myUserId, peerUid) < 0;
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

            await sendRtcSignalRef.current({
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
        collidingIncomingOfferRef.current = null;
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
            teardownCall(true, 'HANGUP', undefined, {
              text: '建立通话连接失败：' + (e?.message || ''),
              type: 'error'
            });
          }
        })();
        return;
      }

      if (sig.signalType === 'ICE' && sig.candidate) {
        try {
          const cand = JSON.parse(sig.candidate) as RTCIceCandidateInit;
          const pc = pcRef.current;
          const enqueueCandidate = () => {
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
          };
          // 重协商/ICE Restart 尚未回到 stable 前先入队，且 addIceCandidate 失败（旧 ufrag）也回退入队，等新 SDP 生效后自动冲刷
          const canApplyImmediately =
            Boolean(pc) &&
            Boolean(pc?.remoteDescription) &&
            pc?.signalingState === 'stable' &&
            !makingOfferRef.current &&
            (!sig.callId || sig.callId === callIdRef.current);
          if (canApplyImmediately && pc) {
            void pc
              .addIceCandidate(new RTCIceCandidate(cand))
              .then(() => checkPeerConnected(pcRef.current))
              .catch(() => {
                enqueueCandidate();
              });
          } else {
            enqueueCandidate();
          }
        } catch {
          // ignore
        }
        return;
      }

      if (sig.signalType === 'REJECT') {
        teardownCall(false, 'HANGUP', undefined, {
          text: sig.reason || `${peerRef.current?.nickname || '对方'} 拒绝了通话邀请`,
          type: 'info'
        });
        return;
      }

      if (sig.signalType === 'BUSY') {
        // 兼容对方仍为旧版客户端时的双向呼叫碰撞：若刚收到同一联系人的 OFFER，则自动改接对方呼叫而非误挂断
        const colliding = collidingIncomingOfferRef.current;
        if (
          statusRef.current === 'ringing-out' &&
          colliding &&
          Date.now() - colliding.receivedAt < 15000 &&
          String(colliding.offer.fromUserId || '') === String(peerRef.current?.userId || '')
        ) {
          collidingIncomingOfferRef.current = null;
          clearCallTimers();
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
          callIdRef.current = colliding.offer.callId;
          isCallerRef.current = false;
          iceRestartTriedRef.current = false;
          sdpSentRef.current = false;
          outgoingIceQueueRef.current = [];
          pendingOfferRef.current = colliding.offer;
          const mergedType =
            colliding.offer.mediaType === 'VIDEO' || colliding.offer.mediaType === 'SCREEN' ? 'VIDEO' : 'AUDIO';
          baseCallTypeRef.current = mergedType;
          setBaseCallType(mergedType);
          pushToastRef.current('对方也在呼叫你，正在自动接通…', 'info');
          void acceptIncomingOfferRef.current?.(colliding.offer, { autoMerged: true });
          return;
        }
        teardownCall(false, 'HANGUP', undefined, {
          text: sig.reason || '对方正在通话中',
          type: 'info'
        });
        return;
      }

      if (sig.signalType === 'HANGUP') {
        teardownCall(false, 'HANGUP', undefined, {
          text: sig.reason || '对方已挂断通话',
          type: 'info'
        });
      }
    });
  }, [armConnectingWatchdog, attachStreams, checkPeerConnected, clearCallTimers, flushOutgoingIce, flushPendingIce, teardownCall]);

  // 计时器与音视频 DOM 绑定（切换展开/小窗/独立弹窗/全屏/共享屏幕时立即重新绑定视频流，音频节点常驻零中断）
  useEffect(() => {
    attachStreams();
  }, [status, baseCallType, screenSharing, remoteHasVideo, cameraOff, minimized, popupPortalContainer, isFullscreen, swapLocalMain, attachStreams]);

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

  // 响应 Tauri 独立通话窗系统关闭请求（Alt+F4 / 系统 ×）：先发 HANGUP/REJECT 并释放设备，再通知销毁窗口
  useEffect(() => {
    if (!isDesktopStandalone) return;
    const onForceHangup = () => {
      if (statusRef.current !== 'idle') {
        const endSig = statusRef.current === 'ringing-in' ? 'REJECT' : 'HANGUP';
        teardownCall(true, endSig, '通话已结束');
      } else {
        void setDesktopWindowFullscreen(false).catch(() => {}).finally(() => {
          onStandaloneCloseRef.current?.();
        });
      }
    };
    window.addEventListener('pulseim:rtc-window-force-hangup', onForceHangup);
    return () => window.removeEventListener('pulseim:rtc-window-force-hangup', onForceHangup);
  }, [isDesktopStandalone, teardownCall]);

  // 主页面关闭/刷新时同步关闭 Web 独立通话弹窗
  useEffect(() => {
    const onMainBeforeUnload = () => {
      if (statusRef.current !== 'idle') {
        const endSig = statusRef.current === 'ringing-in' ? 'REJECT' : 'HANGUP';
        teardownCall(true, endSig, '页面关闭');
      }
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
  }, [teardownCall]);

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

  const acceptIncomingOffer = useCallback(
    async (
      offerSig: RtcSignalPayload,
      opts?: { autoMerged?: boolean; existingPopup?: Window | null }
    ) => {
      if (acceptingRef.current) return;
      const activePeer = peerRef.current || {
        conversationId: offerSig.conversationId,
        userId: offerSig.fromUserId || '',
        nickname: offerSig.fromNickname || '联系人',
        avatar: offerSig.fromAvatar
      };
      if (!activePeer.userId) return;
      peerRef.current = activePeer;
      setPeerInfo(activePeer);

      const wantVideo = offerSig.mediaType === 'VIDEO' || offerSig.mediaType === 'SCREEN';

      if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
        teardownCall(true, 'REJECT', '对方浏览器不支持 WebRTC', {
          text: '当前环境不支持 WebRTC 音视频通话（需 HTTPS 或本地桌面端）',
          type: 'error'
        });
        return;
      }

      acceptingRef.current = true;
      setAccepting(true);

      // Web 端接听语音/视频通话：优先复用已有独立弹窗，否则同步占位 360×540 独立弹窗但不抢焦点
      let pendingPopup: Window | null = opts?.existingPopup ?? null;
      if (!pendingPopup && !isDesktopStandalone && !isTauriRuntime() && !popupWinRef.current) {
        const callTitle = `${wantVideo ? '视频通话' : '语音通话'} · ${activePeer.nickname} - 脉信 PulseIM`;
        pendingPopup = openCallPopupWindow(callTitle, false, 360, 540);
      }

      try {
        const iceConfigPromise = resolveRuntimeIceServers(tokenRef.current);
        const activeType: 'AUDIO' | 'VIDEO' = wantVideo ? 'VIDEO' : 'AUDIO';
        baseCallTypeRef.current = activeType;
        setBaseCallType(activeType);

        let stream: MediaStream | null = null;
        let hasAudio = false;
        let hasVideo = false;
        let mediaNotice: AcquiredMediaResult['notice'];

        // 若是双向呼叫自动合并，优先复用本端已获取或正在采集的媒体流，避免重复弹窗与 Windows 摄像头锁冲突
        if (opts?.autoMerged) {
          let existingStream = localStreamRef.current;
          if (!existingStream && pendingMediaPromiseRef.current) {
            // 同步标记 adopted=true，防止外呼协程在 mediaPromise resolve 后误把共享流音视频轨提前 stop()
            pendingMediaPromiseRef.current.adopted = true;
            try {
              const inflight = await pendingMediaPromiseRef.current.promise;
              existingStream = inflight.stream;
              mediaNotice = inflight.notice;
            } catch {
              existingStream = null;
            }
          }
          if (existingStream) {
            const liveAudio = existingStream.getAudioTracks().some((t) => t.readyState === 'live');
            const liveVideo = existingStream.getVideoTracks().some((t) => t.readyState === 'live');
            if (!wantVideo) {
              // 对方发起的是语音通话：顺手关闭本端多余的视频轨以熄灭摄像头指示灯
              existingStream.getVideoTracks().forEach((t) => {
                t.stop();
                existingStream!.removeTrack(t);
              });
              stream = existingStream;
              hasAudio = liveAudio;
              hasVideo = false;
            } else if (liveVideo) {
              stream = existingStream;
              hasAudio = liveAudio;
              hasVideo = true;
            } else if (liveAudio) {
              // 本端原本只采集了语音，尝试增量补充摄像头；失败则保留语音 + 观看对方画面
              stream = existingStream;
              hasAudio = true;
              try {
                const camOnly = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
                const camTrack = camOnly.getVideoTracks()[0];
                if (camTrack) {
                  existingStream.addTrack(camTrack);
                  hasVideo = true;
                }
              } catch (camErr: any) {
                hasVideo = false;
                mediaNotice = {
                  text: `${describeMediaDegradeReason(camErr, '摄像头')}，已保持语音并观看对方画面`,
                  tone: 'warning'
                };
              }
            }
          }
        }

        if (!stream && !hasAudio) {
          const acquired = await acquireLocalMediaStream(
            wantVideo,
            selectedMicIdRef.current,
            selectedCamIdRef.current
          );
          stream = acquired.stream;
          hasAudio = acquired.hasAudio;
          hasVideo = acquired.hasVideo;
          mediaNotice = acquired.notice;
        }

        const iceConfig = await iceConfigPromise;
        // 若等待授权或拉取 ICE 期间对方已挂断或状态已重置，立即释放媒体流
        if (callIdRef.current !== offerSig.callId || statusRef.current === 'idle') {
          if (stream && localStreamRef.current !== stream) {
            stream.getTracks().forEach((t) => t.stop());
          }
          if (pendingPopup && !pendingPopup.closed) {
            try { pendingPopup.close(); } catch { /* ignore */ }
          }
          return;
        }
        if (mediaNotice) {
          pushToastRef.current(mediaNotice.text, mediaNotice.tone);
        }
        setMuted(!hasAudio);
        if (wantVideo) {
          setCameraOff(!hasVideo);
        }

        hasTurnRelayRef.current = iceConfig.hasTurn;

        if (pendingPopup && !pendingPopup.closed) {
          adoptWebPopupWindow(
            pendingPopup,
            `${activeType === 'VIDEO' ? '视频通话' : '语音通话'} · ${activePeer.nickname} - 脉信 PulseIM`
          );
        }

        sdpSentRef.current = false;
        outgoingIceQueueRef.current = [];
        localStreamRef.current = stream;
        statusRef.current = 'connecting';
        setStatus('connecting');
        armConnectingWatchdog(offerSig.callId);

        const pc = createPeerConnection(activePeer.conversationId, activePeer.userId, activeType, iceConfig.iceServers);
        // 先设置远端 OFFER 再挂载本端音视频轨（W3C Unified Plan）：缺失摄像头/麦克风时自动保持 recvonly 接收对方画面与声音，不产生多余 m-line
        await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerSig.sdp || '' }));
        if (stream) {
          stream.getTracks().forEach((track) => {
            const sender = pc.addTrack(track, stream!);
            if (track.kind === 'video') {
              screenSenderRef.current = sender;
            }
          });
        }
        await flushPendingIce(pc, offerSig.callId);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        if (callIdRef.current !== offerSig.callId || pcRef.current !== pc || (statusRef.current as CallStatus) === 'idle') {
          return;
        }

        const ok = await sendRtcSignalRef.current({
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
        if (callIdRef.current !== offerSig.callId) {
          return;
        }
        teardownCall(true, 'REJECT', '接听失败，请稍后重试', {
          text: formatMediaError(err, offerSig.mediaType === 'VIDEO'),
          type: 'error'
        });
      } finally {
        acceptingRef.current = false;
        setAccepting(false);
      }
    },
    [
      adoptWebPopupWindow,
      armConnectingWatchdog,
      attachStreams,
      checkPeerConnected,
      createPeerConnection,
      flushOutgoingIce,
      flushPendingIce,
      isDesktopStandalone,
      teardownCall
    ]
  );

  acceptIncomingOfferRef.current = acceptIncomingOffer;

  const handleAcceptIncoming = async () => {
    const offerSig = pendingOfferRef.current;
    if (!offerSig) return;
    await acceptIncomingOffer(offerSig);
  };

  const toggleMute = () => {
    const stream = localStreamRef.current;
    const liveAudioTracks = stream?.getAudioTracks().filter((t) => t.readyState === 'live') || [];
    if (liveAudioTracks.length === 0) {
      // 降级仅收听模式中点击麦克风：按需重新申请麦克风权限并热挂载到当前通话
      const startCallId = callIdRef.current;
      const opSeq = ++micSwitchSeqRef.current;
      void (async () => {
        if (!navigator.mediaDevices?.getUserMedia) {
          pushToastRef.current('当前环境不支持麦克风权限', 'error');
          return;
        }
        let micStream: MediaStream | null = null;
        let committed = false;
        try {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          const audioTrack = micStream.getAudioTracks()[0];
          if (
            !audioTrack ||
            !startCallId ||
            callIdRef.current !== startCallId ||
            statusRef.current === 'idle' ||
            opSeq !== micSwitchSeqRef.current
          ) {
            micStream.getTracks().forEach((t) => t.stop());
            return;
          }
          const pc = pcRef.current;
          if (pc) {
            const audioTransceiver = pc
              .getTransceivers()
              .find((t) => t.sender.track?.kind === 'audio' || t.receiver.track?.kind === 'audio');
            if (audioTransceiver) {
              const needsRenegotiate =
                audioTransceiver.currentDirection !== 'sendrecv' &&
                audioTransceiver.currentDirection !== 'sendonly';
              audioTransceiver.direction = 'sendrecv';
              await audioTransceiver.sender.replaceTrack(audioTrack);
              if (needsRenegotiate && canRenegotiateNow(pc)) {
                await renegotiateWithPeer(pc, baseCallTypeRef.current);
              }
            } else {
              const hostStream = localStreamRef.current || micStream;
              localStreamRef.current = hostStream;
              if (hostStream !== micStream) {
                hostStream.addTrack(audioTrack);
              }
              committed = true;
              pc.addTrack(audioTrack, hostStream);
              if (canRenegotiateNow(pc)) {
                await renegotiateWithPeer(pc, baseCallTypeRef.current);
              }
            }
          }
          if (!committed) {
            if (!localStreamRef.current) {
              localStreamRef.current = micStream;
            } else {
              localStreamRef.current.addTrack(audioTrack);
            }
            committed = true;
          }
          setMuted(false);
          pushToastRef.current('已开启麦克风', 'success');
        } catch (err: any) {
          if (micStream && !committed) {
            micStream.getTracks().forEach((t) => t.stop());
          }
          pushToastRef.current(formatMediaError(err, false), 'warning');
        }
      })();
      return;
    }
    const next = !muted;
    liveAudioTracks.forEach((t) => {
      t.enabled = !next;
    });
    setMuted(next);
  };

  const toggleCamera = () => {
    const stream = localStreamRef.current;
    const liveVideoTracks = stream?.getVideoTracks().filter((t) => t.readyState === 'live') || [];
    if (liveVideoTracks.length === 0) {
      // 降级语音画面模式中点击摄像头：按需重新申请摄像头并热切换到当前通话
      const startCallId = callIdRef.current;
      const opSeq = ++camSwitchSeqRef.current;
      void (async () => {
        if (!navigator.mediaDevices?.getUserMedia) {
          pushToastRef.current('当前环境不支持摄像头权限', 'error');
          return;
        }
        let camStream: MediaStream | null = null;
        let committed = false;
        try {
          camStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
          const videoTrack = camStream.getVideoTracks()[0];
          if (
            !videoTrack ||
            !startCallId ||
            callIdRef.current !== startCallId ||
            statusRef.current === 'idle' ||
            opSeq !== camSwitchSeqRef.current
          ) {
            camStream.getTracks().forEach((t) => t.stop());
            return;
          }
          const pc = pcRef.current;
          // 屏幕共享进行中开启摄像头时，仅写入 localStreamRef 供停止共享后恢复，严禁 replaceTrack 顶掉共享屏幕轨
          if (pc && !screenSharingRef.current) {
            const videoTransceiver = pc
              .getTransceivers()
              .find((t) => t.sender === screenSenderRef.current || t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video');
            if (videoTransceiver) {
              const needsRenegotiate =
                videoTransceiver.currentDirection !== 'sendrecv' &&
                videoTransceiver.currentDirection !== 'sendonly';
              videoTransceiver.direction = 'sendrecv';
              await videoTransceiver.sender.replaceTrack(videoTrack);
              screenSenderRef.current = videoTransceiver.sender;
              if (needsRenegotiate && canRenegotiateNow(pc)) {
                await renegotiateWithPeer(pc, 'VIDEO');
              }
            } else {
              const hostStream = localStreamRef.current || camStream;
              localStreamRef.current = hostStream;
              if (hostStream !== camStream) {
                hostStream.addTrack(videoTrack);
              }
              committed = true;
              screenSenderRef.current = pc.addTrack(videoTrack, hostStream);
              if (canRenegotiateNow(pc)) {
                await renegotiateWithPeer(pc, 'VIDEO');
              }
            }
          }
          if (!committed) {
            if (!localStreamRef.current) {
              localStreamRef.current = camStream;
            } else {
              localStreamRef.current.addTrack(videoTrack);
            }
            committed = true;
          }
          baseCallTypeRef.current = 'VIDEO';
          setBaseCallType('VIDEO');
          setCameraOff(false);
          attachStreams();
          pushToastRef.current(
            screenSharingRef.current ? '已开启摄像头（停止屏幕共享后自动切回摄像头画面）' : '已开启摄像头',
            'success'
          );
        } catch (err: any) {
          if (camStream && !committed) {
            camStream.getTracks().forEach((t) => t.stop());
          }
          pushToastRef.current(formatMediaError(err, true), 'warning');
        }
      })();
      return;
    }
    const next = !cameraOff;
    liveVideoTracks.forEach((t) => {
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
    const initialPc = pcRef.current;
    const initialPeer = peerRef.current;
    if (!initialPc || !initialPeer) return;
    if (screenSharingRef.current) {
      await stopScreenShare();
      return;
    }
    if (screenSharePendingRef.current) return;

    if (!navigator.mediaDevices?.getDisplayMedia) {
      pushToastRef.current('当前环境不支持屏幕共享', 'error');
      return;
    }
    const startCallId = callIdRef.current;
    screenSharePendingRef.current = true;
    let screenStream: MediaStream | null = null;
    let committed = false;
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screenStream.getVideoTracks()[0];
      const livePc = pcRef.current;
      const livePeer = peerRef.current;
      // 选屏弹窗等待期间若通话已挂断/切换或 PC 已关闭，立刻释放新采录屏流防止 Windows 录屏指示框常驻泄漏
      if (
        !screenTrack ||
        !startCallId ||
        callIdRef.current !== startCallId ||
        statusRef.current === 'idle' ||
        !livePc ||
        livePc.signalingState === 'closed' ||
        !livePeer
      ) {
        screenStream.getTracks().forEach((t) => t.stop());
        return;
      }

      // 查找已存在的视频 transceiver（覆盖：视频通话、自己二次共享、以及接听过对方共享后方向为 recvonly 的场景）
      const existingVideoTransceiver = livePc
        .getTransceivers()
        .find((t) => t.sender === screenSenderRef.current || t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video');

      if (existingVideoTransceiver) {
        const needsRenegotiate =
          existingVideoTransceiver.currentDirection !== 'sendrecv' &&
          existingVideoTransceiver.currentDirection !== 'sendonly';
        existingVideoTransceiver.direction = 'sendrecv';
        await existingVideoTransceiver.sender.replaceTrack(screenTrack);
        screenSenderRef.current = existingVideoTransceiver.sender;
        if (needsRenegotiate && canRenegotiateNow(livePc)) {
          await renegotiateWithPeer(livePc, 'SCREEN', 'SCREEN_START');
        } else {
          // 复用既有 sendrecv 通道时显式通知对方立即展开视频画面
          void sendRtcSignalRef.current({
            callId: callIdRef.current,
            conversationId: livePeer.conversationId,
            toUserId: livePeer.userId,
            signalType: 'MEDIA_STATE',
            mediaType: 'SCREEN',
            reason: 'SCREEN_START'
          });
        }
      } else {
        // 语音通话首次开启屏幕共享：新增视频轨并向对端发起 RENEGOTIATE
        screenSenderRef.current = livePc.addTrack(screenTrack, screenStream);
        if (canRenegotiateNow(livePc)) {
          await renegotiateWithPeer(livePc, 'SCREEN', 'SCREEN_START');
        }
      }

      if (callIdRef.current !== startCallId || (statusRef.current as CallStatus) === 'idle') {
        screenStream.getTracks().forEach((t) => t.stop());
        return;
      }

      screenStreamRef.current = screenStream;
      committed = true;
      screenTrack.onended = () => {
        if (screenStreamRef.current === screenStream) {
          void stopScreenShare();
        }
      };
      screenSharingRef.current = true;
      setScreenSharing(true);
      attachStreams();
    } catch (err: any) {
      if (screenStream && !committed) {
        screenStream.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
      }
      if (err?.name && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        pushToastRef.current('开启屏幕共享失败：' + (err.message || '请重试'), 'error');
      }
    } finally {
      screenSharePendingRef.current = false;
    }
  };

  // 桌面端独立通话窗订阅系统级最大化/全屏变化（兼容 Aero Snap / Win+Up 快捷键与图标同步）
  useEffect(() => {
    if (!isDesktopStandalone) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listenDesktopWindowMaximized((next) => {
      if (!active) return;
      setIsMaximized(next);
      void isDesktopWindowFullscreen().then((fs) => {
        if (active) setIsFullscreen(fs);
      });
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [isDesktopStandalone]);

  // 监听窗口宽度变化：宽 >= 520px 或全屏/最大化时自动切换为方案 A 沉浸大屏布局
  useEffect(() => {
    if (status === 'idle') {
      setIsExpandedLayout(false);
      return;
    }
    const evaluate = (w: number) => {
      setIsExpandedLayout(isFullscreen || isMaximized || w >= 520);
    };
    const el = shellRef.current;
    const ownerWin = popupWinRef.current && !popupWinRef.current.closed ? popupWinRef.current : window;
    if (el && typeof ResizeObserver !== 'undefined') {
      evaluate(el.getBoundingClientRect().width || ownerWin.innerWidth);
      const ro = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect?.width;
        if (typeof width === 'number' && width > 0) {
          evaluate(width);
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    }
    evaluate(ownerWin.innerWidth);
    const onResize = () => evaluate(ownerWin.innerWidth);
    ownerWin.addEventListener('resize', onResize);
    return () => ownerWin.removeEventListener('resize', onResize);
  }, [status, isFullscreen, isMaximized, popupPortalContainer]);

  const refreshMediaDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter((d) => d.kind === 'audioinput');
      const speakers = devices.filter((d) => d.kind === 'audiooutput');
      const cams = devices.filter((d) => d.kind === 'videoinput');
      setAudioInputs(mics);
      setAudioOutputs(speakers);
      setVideoInputs(cams);

      const activeAudioId = localStreamRef.current?.getAudioTracks()[0]?.getSettings?.().deviceId;
      if (activeAudioId && (!selectedMicIdRef.current || !mics.some((d) => d.deviceId === activeAudioId))) {
        if (mics.some((d) => d.deviceId === activeAudioId)) {
          setSelectedMicId(activeAudioId);
        }
      } else if (!selectedMicIdRef.current && mics.length > 0) {
        setSelectedMicId(mics[0].deviceId);
      }

      if (!selectedSpeakerIdRef.current && speakers.length > 0) {
        setSelectedSpeakerId(speakers[0].deviceId);
      }

      const activeCamId = localStreamRef.current?.getVideoTracks()[0]?.getSettings?.().deviceId;
      if (activeCamId && cams.some((d) => d.deviceId === activeCamId)) {
        setSelectedCamId(activeCamId);
      } else if (!selectedCamIdRef.current && cams.length > 0) {
        setSelectedCamId(cams[0].deviceId);
      }
    } catch {
      // ignore enumerateDevices failures
    }
  }, []);

  useEffect(() => {
    if (status === 'idle') return;
    void refreshMediaDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshMediaDevices();
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [status, refreshMediaDevices]);

  // 点击外部或按 Esc 关闭设备选择浮层
  useEffect(() => {
    if (!deviceMenu) return;
    const ownerDoc = popupWinRef.current && !popupWinRef.current.closed ? popupWinRef.current.document : document;
    const onPointerDown = (e: MouseEvent) => {
      if (controlsWrapRef.current && !controlsWrapRef.current.contains(e.target as Node)) {
        setDeviceMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDeviceMenu(null);
    };
    ownerDoc.addEventListener('mousedown', onPointerDown, true);
    ownerDoc.addEventListener('keydown', onKeyDown, true);
    return () => {
      ownerDoc.removeEventListener('mousedown', onPointerDown, true);
      ownerDoc.removeEventListener('keydown', onKeyDown, true);
    };
  }, [deviceMenu, popupPortalContainer]);

  const toggleSpeaker = () => {
    const next = !speakerMuted;
    setSpeakerMuted(next);
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = next;
    }
  };

  const switchAudioInput = async (deviceId: string, label: string) => {
    setDeviceMenu(null);
    if (!navigator.mediaDevices?.getUserMedia) return;
    const currentMicId =
      localStreamRef.current?.getAudioTracks().find((t) => t.readyState === 'live')?.getSettings?.().deviceId || '';
    if (deviceId && currentMicId && deviceId === currentMicId) {
      setSelectedMicId(deviceId);
      saveDeviceId(RTC_MIC_DEVICE_KEY, deviceId);
      return;
    }

    const startCallId = callIdRef.current;
    const opSeq = ++micSwitchSeqRef.current;
    const constraints: MediaStreamConstraints = {
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      video: false
    };
    let nextStream: MediaStream | null = null;
    let committed = false;
    try {
      try {
        nextStream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (firstErr: any) {
        // Windows 独占音频/蓝牙设备被旧轨占用时，先停旧轨再重试采集一次
        const errName = String(firstErr?.name || '');
        if ((errName === 'NotReadableError' || errName === 'TrackStartError') && localStreamRef.current) {
          localStreamRef.current.getAudioTracks().forEach((old) => {
            old.stop();
            localStreamRef.current?.removeTrack(old);
          });
          nextStream = await navigator.mediaDevices.getUserMedia(constraints);
        } else {
          throw firstErr;
        }
      }

      const newTrack = nextStream.getAudioTracks()[0];
      if (
        !newTrack ||
        !startCallId ||
        callIdRef.current !== startCallId ||
        statusRef.current === 'idle' ||
        opSeq !== micSwitchSeqRef.current
      ) {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }
      newTrack.enabled = !muted;

      const pc = pcRef.current;
      if (pc) {
        const audioTransceiver = pc
          .getTransceivers()
          .find((t) => t.sender.track?.kind === 'audio' || t.receiver.track?.kind === 'audio');
        if (audioTransceiver) {
          const needsRenegotiate =
            audioTransceiver.currentDirection !== 'sendrecv' &&
            audioTransceiver.currentDirection !== 'sendonly';
          audioTransceiver.direction = 'sendrecv';
          await audioTransceiver.sender.replaceTrack(newTrack);
          if (needsRenegotiate && canRenegotiateNow(pc)) {
            await renegotiateWithPeer(pc, baseCallTypeRef.current);
          }
        } else {
          const hostStream = localStreamRef.current || new MediaStream();
          localStreamRef.current = hostStream;
          hostStream.getAudioTracks().forEach((old) => {
            old.stop();
            hostStream.removeTrack(old);
          });
          hostStream.addTrack(newTrack);
          committed = true;
          pc.addTrack(newTrack, hostStream);
          if (canRenegotiateNow(pc)) {
            await renegotiateWithPeer(pc, baseCallTypeRef.current);
          }
        }
      }

      if (callIdRef.current !== startCallId || (statusRef.current as CallStatus) === 'idle') {
        if (!committed) nextStream.getTracks().forEach((t) => t.stop());
        return;
      }

      if (!committed) {
        if (localStreamRef.current) {
          localStreamRef.current.getAudioTracks().forEach((old) => {
            old.stop();
            localStreamRef.current?.removeTrack(old);
          });
          localStreamRef.current.addTrack(newTrack);
        } else {
          localStreamRef.current = nextStream;
        }
        committed = true;
      }
      setSelectedMicId(deviceId);
      saveDeviceId(RTC_MIC_DEVICE_KEY, deviceId);
      pushToastRef.current(`已切换麦克风：${label}`, 'success');
    } catch (err: any) {
      if (nextStream && !committed) {
        nextStream.getTracks().forEach((t) => t.stop());
      }
      pushToastRef.current(formatMediaError(err, false), 'warning');
    }
  };

  const switchAudioOutput = async (deviceId: string, label: string) => {
    setDeviceMenu(null);
    if (deviceId && deviceId === selectedSpeakerIdRef.current) {
      return;
    }
    const audioEl = remoteAudioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!audioEl || typeof audioEl.setSinkId !== 'function') {
      pushToastRef.current('当前浏览器暂不支持切换扬声器输出设备', 'warning');
      return;
    }
    try {
      await audioEl.setSinkId(deviceId);
      setSelectedSpeakerId(deviceId);
      saveDeviceId(RTC_SPEAKER_DEVICE_KEY, deviceId);
      pushToastRef.current(`已切换扬声器：${label}`, 'success');
    } catch {
      pushToastRef.current('切换扬声器设备失败，请检查设备连接状态', 'warning');
    }
  };

  const switchVideoInput = async (deviceId: string, label: string) => {
    setDeviceMenu(null);
    if (!navigator.mediaDevices?.getUserMedia) return;
    const currentCamId =
      localStreamRef.current?.getVideoTracks().find((t) => t.readyState === 'live')?.getSettings?.().deviceId || '';
    if (deviceId && currentCamId && deviceId === currentCamId) {
      setSelectedCamId(deviceId);
      saveDeviceId(RTC_CAM_DEVICE_KEY, deviceId);
      return;
    }

    const startCallId = callIdRef.current;
    const opSeq = ++camSwitchSeqRef.current;
    const constraints: MediaStreamConstraints = {
      audio: false,
      video: deviceId ? { deviceId: { exact: deviceId } } : true
    };
    let nextStream: MediaStream | null = null;
    let committed = false;
    try {
      try {
        nextStream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (firstErr: any) {
        // Windows 独占摄像头（DirectShow / Media Foundation）报 NotReadableError 时先停旧轨再重试采集
        const errName = String(firstErr?.name || '');
        if ((errName === 'NotReadableError' || errName === 'TrackStartError') && localStreamRef.current) {
          localStreamRef.current.getVideoTracks().forEach((old) => {
            old.stop();
            localStreamRef.current?.removeTrack(old);
          });
          nextStream = await navigator.mediaDevices.getUserMedia(constraints);
        } else {
          throw firstErr;
        }
      }

      const newTrack = nextStream.getVideoTracks()[0];
      if (
        !newTrack ||
        !startCallId ||
        callIdRef.current !== startCallId ||
        statusRef.current === 'idle' ||
        opSeq !== camSwitchSeqRef.current
      ) {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }
      newTrack.enabled = !cameraOff;

      const pc = pcRef.current;
      if (pc && !screenSharingRef.current) {
        const videoTransceiver = pc
          .getTransceivers()
          .find((t) => t.sender === screenSenderRef.current || t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video');
        if (videoTransceiver) {
          const needsRenegotiate =
            videoTransceiver.currentDirection !== 'sendrecv' &&
            videoTransceiver.currentDirection !== 'sendonly';
          videoTransceiver.direction = 'sendrecv';
          await videoTransceiver.sender.replaceTrack(newTrack);
          screenSenderRef.current = videoTransceiver.sender;
          if (needsRenegotiate && canRenegotiateNow(pc)) {
            await renegotiateWithPeer(pc, 'VIDEO');
          }
        } else {
          const hostStream = localStreamRef.current || new MediaStream();
          localStreamRef.current = hostStream;
          hostStream.getVideoTracks().forEach((old) => {
            old.stop();
            hostStream.removeTrack(old);
          });
          hostStream.addTrack(newTrack);
          committed = true;
          screenSenderRef.current = pc.addTrack(newTrack, hostStream);
          if (canRenegotiateNow(pc)) {
            await renegotiateWithPeer(pc, 'VIDEO');
          }
        }
      }

      if (callIdRef.current !== startCallId || (statusRef.current as CallStatus) === 'idle') {
        if (!committed) nextStream.getTracks().forEach((t) => t.stop());
        return;
      }

      if (!committed) {
        if (localStreamRef.current) {
          localStreamRef.current.getVideoTracks().forEach((old) => {
            old.stop();
            localStreamRef.current?.removeTrack(old);
          });
          localStreamRef.current.addTrack(newTrack);
        } else {
          localStreamRef.current = nextStream;
        }
        committed = true;
      }
      setSelectedCamId(deviceId);
      saveDeviceId(RTC_CAM_DEVICE_KEY, deviceId);
      baseCallTypeRef.current = 'VIDEO';
      setBaseCallType('VIDEO');
      attachStreams();
      pushToastRef.current(`已切换摄像头：${label}`, 'success');
    } catch (err: any) {
      if (nextStream && !committed) {
        nextStream.getTracks().forEach((t) => t.stop());
      }
      pushToastRef.current(formatMediaError(err, true), 'warning');
    }
  };

  const openDeviceMenu = (kind: 'mic' | 'speaker' | 'cam') => {
    if (deviceMenu === kind) {
      setDeviceMenu(null);
      return;
    }
    setChromeIdle(false);
    void refreshMediaDevices();
    setDeviceMenu(kind);
  };

  const bumpChromeActivity = useCallback(() => {
    setChromeIdle(false);
    if (chromeIdleTimerRef.current) {
      window.clearTimeout(chromeIdleTimerRef.current);
      chromeIdleTimerRef.current = null;
    }
    if (
      !deviceMenuRef.current &&
      statusRef.current === 'connected' &&
      (baseCallTypeRef.current === 'VIDEO' || screenSharingRef.current)
    ) {
      chromeIdleTimerRef.current = window.setTimeout(() => {
        if (!deviceMenuRef.current) {
          setChromeIdle(true);
        }
      }, 3200);
    }
  }, []);

  useEffect(() => {
    if (status !== 'connected' || (baseCallType !== 'VIDEO' && !screenSharing)) {
      setChromeIdle(false);
      if (chromeIdleTimerRef.current) {
        window.clearTimeout(chromeIdleTimerRef.current);
        chromeIdleTimerRef.current = null;
      }
    }
  }, [status, baseCallType, screenSharing]);

  const showVideoStageActive =
    status !== 'idle' && ((baseCallType === 'VIDEO' && status !== 'ringing-in') || screenSharing || remoteHasVideo);

  // 桌面独立通话窗：Esc 退出系统原生全屏
  useEffect(() => {
    if (!isDesktopStandalone || !isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deviceMenuRef.current) {
        e.preventDefault();
        void setDesktopWindowFullscreen(false).then((ok) => {
          if (ok) setIsFullscreen(false);
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDesktopStandalone, isFullscreen]);

  // 桌面独立通话窗：语音通话中对方结束屏幕共享导致视频舞台消失时，自动退出系统全屏防止用户被困死
  useEffect(() => {
    if (!isDesktopStandalone || !isFullscreen || showVideoStageActive) return;
    void setDesktopWindowFullscreen(false).then((ok) => {
      if (ok) setIsFullscreen(false);
    });
  }, [isDesktopStandalone, isFullscreen, showVideoStageActive]);

  if (status === 'idle' || !peerInfo) {
    return null;
  }

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');
  const timeClock = `${mm}:${ss}`;

  const hasLocalCamera = Boolean(
    baseCallType === 'VIDEO' &&
      !cameraOff &&
      localStreamRef.current?.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
  );
  const hasLocalVisual = screenSharing || hasLocalCamera;
  const showVideoStage =
    (baseCallType === 'VIDEO' && status !== 'ringing-in') || screenSharing || remoteHasVideo;
  // 纯语音通话里仅本端开启屏幕共享时，主画面直接展示本端共享预览（而非黑框）
  const mainShowsLocalOnly = screenSharing && !remoteHasVideo && baseCallType === 'AUDIO';
  const showLiveRemoteVideo = showVideoStage && (mainShowsLocalOnly || remoteHasVideo);
  const canSwapPip = Boolean(showLiveRemoteVideo && !mainShowsLocalOnly && hasLocalVisual && remoteHasVideo);

  const modeLabel = screenSharing
    ? '屏幕共享'
    : remoteHasVideo && baseCallType === 'AUDIO'
      ? '共享画面'
      : baseCallType === 'VIDEO'
        ? '视频通话'
        : '语音通话';

  const statusText =
    status === 'ringing-out'
      ? '等待对方接听…'
      : status === 'ringing-in'
        ? `邀请你${baseCallType === 'VIDEO' ? '视频' : '语音'}通话`
        : status === 'connecting'
          ? '连接中…'
          : timeClock;

  const shortStatus =
    status === 'connected'
      ? timeClock
      : status === 'ringing-out'
        ? '呼叫中…'
        : status === 'ringing-in'
          ? '来电中…'
          : '连接中…';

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
    const win = openCallPopupWindow(title, true, 360, 540);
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

  // 桌面独立窗原生拖拽必须绑定在 MouseEvent(onMouseDown)：W3C 规范下 PointerEvent.detail 恒为 0，仅 MouseEvent.detail 在双击第二次按下时为 2
  const handleDragMouseDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (!isDesktopStandalone || isFullscreen) return;
    if (e.button !== 0 || e.detail !== 1) return;
    if ((e.target as HTMLElement | null)?.closest('button, a, input, select, [role="button"]')) return;
    void startDesktopWindowDragging();
  };

  const handleDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (isDesktopStandalone || isPoppedOut) return;
    if (e.button !== 0 || isFullscreen) return;
    if ((e.target as HTMLElement | null)?.closest('button, a, input, select, [role="button"]')) return;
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
    <div className="rtc-header-actions" onDoubleClick={(e) => e.stopPropagation()}>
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
            className="rtc-float-icon-btn"
            title="最小化"
            aria-label="最小化"
            onClick={() => void minimizeDesktopWindow()}
          >
            <Minus size={13} />
          </button>
          {isFullscreen || showVideoStage ? (
            <button
              type="button"
              className={`rtc-float-icon-btn${isFullscreen ? ' active' : ''}`}
              title={isFullscreen ? '退出全屏 (Esc)' : '全屏显示'}
              aria-label={isFullscreen ? '退出全屏' : '全屏显示'}
              onClick={() => void handleToggleFullscreen()}
            >
              {isFullscreen ? <Shrink size={13} /> : <Expand size={13} />}
            </button>
          ) : null}
          <button
            type="button"
            className={`rtc-float-icon-btn${isMaximized ? ' active' : ''}`}
            title={isMaximized ? '还原窗口' : '最大化'}
            aria-label={isMaximized ? '还原窗口' : '最大化'}
            onClick={() => void handleToggleMaximizeDesktop()}
          >
            {isMaximized ? <Minimize2 size={13} /> : <Square size={12} />}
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
                <video ref={remoteVideoRef} autoPlay playsInline muted className="rtc-remote-video" />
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
        /* 方案 A 极简沉浸液态磨砂玻璃通话窗（默认 360×540 竖版独立小窗 ⇄ 最大化/全屏沉浸大屏） */
        <div
          className={`rtc-call-card${showVideoStage ? ' is-video' : ' is-audio'}${isStandaloneView ? ' is-standalone' : ''}${isFullscreen ? ' is-fullscreen' : ''}${isExpandedLayout ? ' is-expanded' : ' is-compact'}${chromeIdle && showLiveRemoteVideo ? ' is-chrome-idle' : ''}`}
          onPointerMove={bumpChromeActivity}
          onPointerEnter={bumpChromeActivity}
        >
          <div className="rtc-ambient-backdrop" aria-hidden="true" />

          <div
            className="rtc-float-header"
            title={
              isDesktopStandalone
                ? '拖动移动窗口 · 双击最大化/还原'
                : isPoppedOut
                  ? '独立通话窗口 · 拖拽边框调整大小'
                  : '拖动移动位置 · 拖拽边缘自由缩放'
            }
            onMouseDown={handleDragMouseDown}
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onPointerCancel={handleDragPointerUp}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button, a, input, select, [role="button"]')) {
                return;
              }
              if (isDesktopStandalone) {
                void handleToggleMaximizeDesktop();
              } else {
                void handleToggleFullscreen();
              }
            }}
          >
            <div className="rtc-float-title">
              {!isStandaloneView && !isFullscreen ? (
                <GripHorizontal size={13} style={{ opacity: 0.55, flexShrink: 0 }} />
              ) : null}
              <span className={dotClass} />
              <span className="rtc-float-peer">{peerInfo.nickname}</span>
              {status === 'connected' ? (
                <span className="rtc-header-clock tabular">{timeClock}</span>
              ) : (
                <span className="rtc-header-mode">{modeLabel}</span>
              )}
            </div>
            {headerActions}
          </div>

          {showVideoStage ? (
            <div
              className="rtc-video-stage"
              onDoubleClick={() => void handleToggleFullscreen()}
              title="双击切换全屏"
            >
              {/* 实时视频层（远端画面 / 共享屏幕；点击右下角小窗可切换主副画面） */}
              <video
                ref={mainShowsLocalOnly || swapLocalMain ? localVideoRef : remoteVideoRef}
                autoPlay
                playsInline
                muted
                className={`rtc-remote-video${isScreenShareVideo ? ' is-contain' : ''}${showLiveRemoteVideo ? '' : ' is-hidden'}`}
              />

              {/* 呼叫中或对方尚未开启视频时的极简暗夜极光等待舞台（告别纯黑洞） */}
              {!showLiveRemoteVideo ? (
                <div className="rtc-waiting-stage">
                  <div className={`rtc-avatar-ring${status === 'ringing-out' || status === 'connecting' ? ' pulsing' : ''}`}>
                    <span className="rtc-ripple rtc-ripple-1" aria-hidden="true" />
                    <span className="rtc-ripple rtc-ripple-2" aria-hidden="true" />
                    <UserAvatar name={peerInfo.nickname} src={peerInfo.avatar} size="lg" />
                  </div>
                  <h3 className="rtc-stage-name">{peerInfo.nickname}</h3>
                  <div className="rtc-status-pill">
                    <span className="rtc-wave" aria-hidden="true">
                      <i /><i /><i /><i /><i />
                    </span>
                    <span className="tabular">{statusText}</span>
                  </div>
                </div>
              ) : null}

              {/* 本地磨砂画中画预览（PiP） */}
              {!mainShowsLocalOnly && hasLocalVisual ? (
                <button
                  type="button"
                  className={`rtc-pip-preview${canSwapPip ? ' is-swappable' : ''}`}
                  title={canSwapPip ? '点击切换主副画面' : '本地画面预览'}
                  onClick={() => {
                    if (canSwapPip) {
                      setSwapLocalMain((prev) => !prev);
                      window.setTimeout(() => attachStreams(), 0);
                    }
                  }}
                >
                  <video
                    ref={swapLocalMain ? remoteVideoRef : localVideoRef}
                    autoPlay
                    playsInline
                    muted
                    className="rtc-local-video-el"
                  />
                </button>
              ) : null}
            </div>
          ) : (
            /* 语音通话 & 来电舞台（flex: 1 居中自适应，彻底消灭放大留白） */
            <div className="rtc-audio-stage">
              <div className={`rtc-avatar-ring${status === 'ringing-in' || status === 'ringing-out' || status === 'connected' ? ' pulsing' : ''}`}>
                <span className="rtc-ripple rtc-ripple-1" aria-hidden="true" />
                <span className="rtc-ripple rtc-ripple-2" aria-hidden="true" />
                <UserAvatar name={peerInfo.nickname} src={peerInfo.avatar} size="lg" />
              </div>
              <h3 className="rtc-stage-name">{peerInfo.nickname}</h3>
              <div className="rtc-status-pill">
                {status === 'connected' || status === 'ringing-out' ? (
                  <span className="rtc-wave" aria-hidden="true">
                    <i /><i /><i /><i /><i />
                  </span>
                ) : null}
                <span className="tabular">{statusText}</span>
              </div>
            </div>
          )}

          {/* 底部控制区：统一微信风格大圆形图标 + 实时输入/输出设备切换菜单 */}
          <div ref={controlsWrapRef} className="rtc-controls-wrap">
            {deviceMenu ? (
              <div className="rtc-device-popover" role="menu" aria-label="音视频设备选择">
                <div className="rtc-device-popover-title">
                  {deviceMenu === 'mic'
                    ? '选择麦克风（输入设备）'
                    : deviceMenu === 'speaker'
                      ? '选择扬声器（输出设备）'
                      : '选择摄像头'}
                </div>
                <div className="rtc-device-popover-list">
                  {deviceMenu === 'mic' ? (
                    audioInputs.length > 0 ? (
                      audioInputs.map((d, i) => {
                        const label = formatDeviceLabel(d, '麦克风', i);
                        const active = d.deviceId === selectedMicId || (!selectedMicId && i === 0);
                        return (
                          <button
                            key={d.deviceId || `mic-${i}`}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={`rtc-device-item${active ? ' is-selected' : ''}`}
                            onClick={() => void switchAudioInput(d.deviceId, label)}
                          >
                            <span className="rtc-device-item-name">{label}</span>
                            {active ? <Check size={14} className="rtc-device-check" /> : null}
                          </button>
                        );
                      })
                    ) : (
                      <div className="rtc-device-empty">未检测到可用麦克风</div>
                    )
                  ) : deviceMenu === 'speaker' ? (
                    audioOutputs.length > 0 ? (
                      audioOutputs.map((d, i) => {
                        const label = formatDeviceLabel(d, '扬声器', i);
                        const active = d.deviceId === selectedSpeakerId || (!selectedSpeakerId && i === 0);
                        return (
                          <button
                            key={d.deviceId || `spk-${i}`}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={`rtc-device-item${active ? ' is-selected' : ''}`}
                            onClick={() => void switchAudioOutput(d.deviceId, label)}
                          >
                            <span className="rtc-device-item-name">{label}</span>
                            {active ? <Check size={14} className="rtc-device-check" /> : null}
                          </button>
                        );
                      })
                    ) : (
                      <div className="rtc-device-empty">使用系统默认输出设备</div>
                    )
                  ) : videoInputs.length > 0 ? (
                    videoInputs.map((d, i) => {
                      const label = formatDeviceLabel(d, '摄像头', i);
                      const active = d.deviceId === selectedCamId || (!selectedCamId && i === 0);
                      return (
                        <button
                          key={d.deviceId || `cam-${i}`}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          className={`rtc-device-item${active ? ' is-selected' : ''}`}
                          onClick={() => void switchVideoInput(d.deviceId, label)}
                        >
                          <span className="rtc-device-item-name">{label}</span>
                          {active ? <Check size={14} className="rtc-device-check" /> : null}
                        </button>
                      );
                    })
                  ) : (
                    <div className="rtc-device-empty">未检测到可用摄像头</div>
                  )}
                </div>
              </div>
            ) : null}

            <div className="rtc-controls">
              {status === 'ringing-in' ? (
                <>
                  <div className="rtc-ctrl-slot">
                    <button
                      type="button"
                      className="rtc-ctrl-btn is-danger"
                      onClick={() => teardownCall(true, 'REJECT')}
                    >
                      <span className="rtc-ctrl-circle">
                        <PhoneOff size={21} />
                      </span>
                      <span className="rtc-ctrl-label">拒绝</span>
                    </button>
                  </div>
                  <div className="rtc-ctrl-slot">
                    <button
                      type="button"
                      className="rtc-ctrl-btn is-accept"
                      disabled={accepting}
                      onClick={() => void handleAcceptIncoming()}
                    >
                      <span className="rtc-ctrl-circle">
                        {baseCallType === 'VIDEO' ? <Video size={21} /> : <Phone size={21} />}
                      </span>
                      <span className="rtc-ctrl-label">{accepting ? '接听中…' : '接听'}</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* 麦克风开关 + 输入设备切换 */}
                  <div className="rtc-ctrl-slot">
                    <button
                      type="button"
                      className={`rtc-ctrl-btn${muted ? ' is-muted' : ' is-on'}`}
                      onClick={toggleMute}
                    >
                      <span className="rtc-ctrl-circle">
                        {muted ? <MicOff size={21} /> : <Mic size={21} />}
                      </span>
                      <span className="rtc-ctrl-label">{muted ? '已静音' : '麦克风已开'}</span>
                    </button>
                    <button
                      type="button"
                      className={`rtc-device-trigger${deviceMenu === 'mic' ? ' is-open' : ''}`}
                      title="切换麦克风（输入设备）"
                      aria-label="切换麦克风"
                      onClick={(e) => {
                        e.stopPropagation();
                        openDeviceMenu('mic');
                      }}
                    >
                      <ChevronUp size={11} />
                    </button>
                  </div>

                  {/* 摄像头 / 转视频 + 摄像头设备切换 */}
                  {baseCallType === 'VIDEO' || status === 'connected' ? (
                    <div className="rtc-ctrl-slot">
                      <button
                        type="button"
                        className={`rtc-ctrl-btn${baseCallType === 'VIDEO' && !cameraOff ? ' is-on' : ' is-muted'}`}
                        onClick={toggleCamera}
                      >
                        <span className="rtc-ctrl-circle">
                          {baseCallType === 'VIDEO' ? (
                            cameraOff ? <VideoOff size={21} /> : <Video size={21} />
                          ) : (
                            <Video size={21} />
                          )}
                        </span>
                        <span className="rtc-ctrl-label">
                          {baseCallType === 'VIDEO' ? (cameraOff ? '摄像头已关' : '摄像头已开') : '转视频'}
                        </span>
                      </button>
                      {baseCallType === 'VIDEO' ? (
                        <button
                          type="button"
                          className={`rtc-device-trigger${deviceMenu === 'cam' ? ' is-open' : ''}`}
                          title="切换摄像头"
                          aria-label="切换摄像头"
                          onClick={(e) => {
                            e.stopPropagation();
                            openDeviceMenu('cam');
                          }}
                        >
                          <ChevronUp size={11} />
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {/* 挂断 / 取消 */}
                  <div className="rtc-ctrl-slot">
                    <button
                      type="button"
                      className="rtc-ctrl-btn is-danger"
                      onClick={() => teardownCall(true, 'HANGUP')}
                    >
                      <span className="rtc-ctrl-circle">
                        <PhoneOff size={21} />
                      </span>
                      <span className="rtc-ctrl-label">{status === 'ringing-out' ? '取消' : '挂断'}</span>
                    </button>
                  </div>

                  {/* 共享屏幕（接通后显示） */}
                  {status === 'connected' ? (
                    <div className="rtc-ctrl-slot">
                      <button
                        type="button"
                        className={`rtc-ctrl-btn${screenSharing ? ' is-active' : ' is-muted'}`}
                        onClick={() => void toggleScreenShare()}
                      >
                        <span className="rtc-ctrl-circle">
                          <MonitorUp size={21} />
                        </span>
                        <span className="rtc-ctrl-label">{screenSharing ? '停止共享' : '共享屏幕'}</span>
                      </button>
                    </div>
                  ) : null}

                  {/* 扬声器开关 + 输出设备切换 */}
                  <div className="rtc-ctrl-slot">
                    <button
                      type="button"
                      className={`rtc-ctrl-btn${speakerMuted ? ' is-muted' : ' is-on'}`}
                      onClick={toggleSpeaker}
                    >
                      <span className="rtc-ctrl-circle">
                        {speakerMuted ? <VolumeX size={21} /> : <Volume2 size={21} />}
                      </span>
                      <span className="rtc-ctrl-label">{speakerMuted ? '扬声器已关' : '扬声器已开'}</span>
                    </button>
                    <button
                      type="button"
                      className={`rtc-device-trigger${deviceMenu === 'speaker' ? ' is-open' : ''}`}
                      title="切换扬声器（输出设备）"
                      aria-label="切换扬声器"
                      onClick={(e) => {
                        e.stopPropagation();
                        openDeviceMenu('speaker');
                      }}
                    >
                      <ChevronUp size={11} />
                    </button>
                  </div>
                </>
              )}
            </div>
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
        </div>
      )}
    </div>
  );

  if (isPoppedOut && popupPortalContainer) {
    return createPortal(callBody, popupPortalContainer);
  }
  return callBody;
}
