import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  GripHorizontal,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  Phone,
  PhoneOff,
  Video,
  VideoOff
} from 'lucide-react';
import { GlassButton, GlassSurface, Text, Tooltip } from '@ttqtt/liquid-glass-react';
import { registerRtcSignalListener, useChatStore } from '../stores/chat';
import type { RtcSignalPayload } from '../types/im';
import { isTauriRuntime } from '../utils/runtime';
import { UserAvatar } from './UserAvatar';

export interface OutgoingCallRequest {
  conversationId: string;
  peerUserId: string;
  peerNickname: string;
  peerAvatar?: string;
  callType: 'AUDIO' | 'VIDEO';
}

interface RtcCallModalProps {
  outgoingRequest: OutgoingCallRequest | null;
  onClearOutgoing: () => void;
}

type CallStatus = 'idle' | 'ringing-out' | 'ringing-in' | 'connecting' | 'connected';

function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.qq.com:3478' }
  ];
  const env = (import.meta as any).env || {};
  if (env.VITE_TURN_URL) {
    servers.push({
      urls: String(env.VITE_TURN_URL),
      username: env.VITE_TURN_USERNAME ? String(env.VITE_TURN_USERNAME) : undefined,
      credential: env.VITE_TURN_CREDENTIAL ? String(env.VITE_TURN_CREDENTIAL) : undefined
    });
  }
  return servers;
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

export function RtcCallModal({ outgoingRequest, onClearOutgoing }: RtcCallModalProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const sendRtcSignal = useChatStore((s) => s.sendRtcSignal);
  const pushToast = useChatStore((s) => s.pushToast);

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
  const [cameraOff, setCameraOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [remoteHasVideo, setRemoteHasVideo] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null);

  // 所有外部回调与状态同时镜像到 Ref，确保 WebRTC 生命周期绝不因父组件重渲染而被误挂断
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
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
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const callIdRef = useRef<string>('');
  const makingOfferRef = useRef(false);
  const disconnectGraceTimerRef = useRef<number | null>(null);
  const ringTimeoutRef = useRef<number | null>(null);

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
      pendingIceRef.current = [];
      callIdRef.current = '';
      makingOfferRef.current = false;
      statusRef.current = 'idle';
      peerRef.current = null;
      screenSharingRef.current = false;
      setStatus('idle');
      setPeerInfo(null);
      setMuted(false);
      setCameraOff(false);
      setScreenSharing(false);
      setRemoteHasVideo(false);
      setElapsedSec(0);
      setMinimized(false);
      setPos(null);
      setDragging(false);
    },
    [clearCallTimers]
  );

  const createPeerConnection = useCallback(
    (conversationId: string, toUserId: string, activeCallType: 'AUDIO' | 'VIDEO') => {
      const pc = new RTCPeerConnection({ iceServers: buildIceServers() });
      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;

      const handleStateCheck = () => {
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
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate && callIdRef.current) {
          sendRtcSignalRef.current({
            callId: callIdRef.current,
            conversationId,
            toUserId,
            signalType: 'ICE',
            mediaType: activeCallType,
            candidate: JSON.stringify(ev.candidate.toJSON())
          });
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
          }
          if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
            remoteStream.addTrack(track);
          }
        }
        attachStreams();
      };

      pc.onconnectionstatechange = handleStateCheck;
      pc.oniceconnectionstatechange = handleStateCheck;

      pcRef.current = pc;
      return pc;
    },
    [attachStreams, teardownCall]
  );

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection) => {
    const queue = [...pendingIceRef.current];
    pendingIceRef.current = [];
    for (const cand of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore stale candidates
      }
    }
  }, []);

  const renegotiateWithPeer = useCallback(
    async (pc: RTCPeerConnection, mediaType: 'AUDIO' | 'VIDEO' | 'SCREEN', reason?: string) => {
      const activePeer = peerRef.current;
      if (!activePeer || !callIdRef.current) return;
      makingOfferRef.current = true;
      try {
        const offer = await pc.createOffer();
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
      } finally {
        makingOfferRef.current = false;
      }
    },
    []
  );

  // 发起外呼：仅响应新的 outgoingRequest，立即消费请求，避免父组件重渲染误中止
  useEffect(() => {
    if (!outgoingRequest) return;
    const req = outgoingRequest;
    onClearOutgoingRef.current();

    if (!currentUserRef.current) return;
    if (statusRef.current !== 'idle') {
      pushToastRef.current('当前已在通话中', 'info');
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      pushToastRef.current('当前环境不支持 WebRTC 音视频通话（需 HTTPS 或本地桌面端）', 'error');
      return;
    }

    const callId = `call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    callIdRef.current = callId;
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
        let stream: MediaStream;
        let finalType: 'AUDIO' | 'VIDEO' = req.callType;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: req.callType === 'VIDEO'
          });
        } catch (firstErr: any) {
          if (req.callType === 'VIDEO' && (firstErr?.name === 'NotFoundError' || firstErr?.name === 'DevicesNotFoundError')) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            finalType = 'AUDIO';
            baseCallTypeRef.current = 'AUDIO';
            setBaseCallType('AUDIO');
            pushToastRef.current('未检测到摄像头，已自动切换为语音通话', 'info');
          } else {
            throw firstErr;
          }
        }

        if (callIdRef.current !== callId || statusRef.current === 'idle') {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        localStreamRef.current = stream;
        const pc = createPeerConnection(req.conversationId, req.peerUserId, finalType);
        stream.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, stream);
          if (track.kind === 'video') {
            screenSenderRef.current = sender;
          }
        });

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
  }, [outgoingRequest, attachStreams, createPeerConnection, teardownCall]);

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
        pendingOfferRef.current = sig;
        pendingIceRef.current = [];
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
            await flushPendingIce(pc);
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
            attachStreams();
          } catch {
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
        }
        void (async () => {
          try {
            await pcRef.current?.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: sig.sdp }));
            if (pcRef.current) {
              await flushPendingIce(pcRef.current);
            }
            attachStreams();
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
          if (pcRef.current && pcRef.current.remoteDescription) {
            void pcRef.current.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          } else {
            pendingIceRef.current.push(cand);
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
  }, [attachStreams, flushPendingIce, teardownCall]);

  // 计时器与音视频 DOM 绑定（切换展开/小窗/共享屏幕时立即重新绑定视频流，音频节点常驻零中断）
  useEffect(() => {
    attachStreams();
  }, [status, baseCallType, screenSharing, remoteHasVideo, cameraOff, minimized, attachStreams]);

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
    const offerSig = pendingOfferRef.current;
    const activePeer = peerRef.current;
    if (!offerSig || !activePeer) return;
    try {
      const wantVideo = offerSig.mediaType === 'VIDEO' || offerSig.mediaType === 'SCREEN';
      let activeType: 'AUDIO' | 'VIDEO' = wantVideo ? 'VIDEO' : 'AUDIO';
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: wantVideo
        });
      } catch (firstErr: any) {
        if (wantVideo && (firstErr?.name === 'NotFoundError' || firstErr?.name === 'DevicesNotFoundError')) {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          activeType = 'AUDIO';
          pushToastRef.current('未检测到摄像头，已用语音方式接听视频通话', 'info');
        } else {
          throw firstErr;
        }
      }

      localStreamRef.current = stream;
      statusRef.current = 'connecting';
      setStatus('connecting');

      const pc = createPeerConnection(activePeer.conversationId, activePeer.userId, activeType);
      stream.getTracks().forEach((track) => {
        const sender = pc.addTrack(track, stream);
        if (track.kind === 'video') {
          screenSenderRef.current = sender;
        }
      });

      await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerSig.sdp || '' }));
      await flushPendingIce(pc);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      sendRtcSignalRef.current({
        callId: offerSig.callId,
        conversationId: activePeer.conversationId,
        toUserId: activePeer.userId,
        signalType: 'ANSWER',
        mediaType: activeType,
        sdp: answer.sdp || ''
      });
      attachStreams();
    } catch (err: any) {
      pushToastRef.current(formatMediaError(err, offerSig.mediaType === 'VIDEO'), 'error');
      teardownCall(true, 'REJECT', '对方音视频设备不可用');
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

  const handleDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('button, a, input')) return;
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

  const defaultTop = isTauriRuntime() ? 52 : 18;
  const shellStyle = pos
    ? { left: pos.left, top: pos.top }
    : { right: 20, top: defaultTop };

  const dotClass =
    status === 'connected'
      ? 'rtc-live-dot connected'
      : status === 'ringing-in' || status === 'ringing-out'
        ? 'rtc-live-dot ringing'
        : 'rtc-live-dot';

  return (
    <div
      ref={shellRef}
      className={`rtc-floating-shell${dragging ? ' is-dragging' : ''}`}
      style={shellStyle}
      role="region"
      aria-label="实时音视频通话浮窗"
      data-rtc-status={status}
      data-rtc-screen={screenSharing ? 'on' : 'off'}
      data-rtc-remote-video={remoteHasVideo ? 'on' : 'off'}
      data-rtc-minimized={minimized ? 'on' : 'off'}
    >
      {/* 音频播放节点常驻根部，展开与收起小窗时音频零中断 */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        style={{ width: 0, height: 0, position: 'absolute', opacity: 0, pointerEvents: 'none' }}
      />

      {minimized ? (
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
        /* 展开态非阻塞可拖拽悬浮通话窗（主界面其余区域全程可点击操作） */
        <GlassSurface
          size="large"
          radius={24}
          refraction={28}
          chroma
          className={`rtc-call-card${showVideoStage ? ' is-video' : ''}`}
        >
          <div
            className="rtc-float-header"
            title="按住拖移通话窗口位置，窗口外可正常操作聊天"
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onPointerCancel={handleDragPointerUp}
          >
            <div className="rtc-float-title">
              <GripHorizontal size={14} style={{ opacity: 0.6, flexShrink: 0 }} />
              <span className={dotClass} />
              <span>{modeLabel}</span>
              {status === 'connected' ? <span className="tabular">· {timeClock}</span> : null}
            </div>
            {status !== 'ringing-in' ? (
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
          </div>

          {showVideoStage ? (
            <div className="rtc-video-stage">
              {mainShowsLocalOnly ? (
                <video ref={localVideoRef} autoPlay playsInline muted className="rtc-remote-video" />
              ) : (
                <>
                  <video ref={remoteVideoRef} autoPlay playsInline className="rtc-remote-video" />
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
                  className="rtc-btn-accept"
                  icon={baseCallType === 'VIDEO' ? <Video size={15} /> : <Phone size={15} />}
                  onClick={() => void handleAcceptIncoming()}
                >
                  接听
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
        </GlassSurface>
      )}
    </div>
  );
}
