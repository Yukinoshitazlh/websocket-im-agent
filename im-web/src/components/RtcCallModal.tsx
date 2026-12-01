import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  MonitorUp,
  Phone,
  PhoneOff,
  Video,
  VideoOff
} from 'lucide-react';
import { GlassButton, GlassSurface, Text } from '@ttqtt/liquid-glass-react';
import { registerRtcSignalListener, useChatStore } from '../stores/chat';
import type { RtcSignalPayload } from '../types/im';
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
  const [callType, setCallType] = useState<'AUDIO' | 'VIDEO'>('AUDIO');
  const [peerInfo, setPeerInfo] = useState<{
    conversationId: string;
    userId: string;
    nickname: string;
    avatar?: string;
  } | null>(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  // 所有外部回调与状态同时镜像到 Ref，确保 WebRTC 生命周期绝不因父组件重渲染而被误挂断
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const sendRtcSignalRef = useRef(sendRtcSignal);
  sendRtcSignalRef.current = sendRtcSignal;
  const pushToastRef = useRef(pushToast);
  pushToastRef.current = pushToast;
  const onClearOutgoingRef = useRef(onClearOutgoing);
  onClearOutgoingRef.current = onClearOutgoing;
  const callTypeRef = useRef(callType);
  callTypeRef.current = callType;
  const statusRef = useRef<CallStatus>('idle');
  statusRef.current = status;
  const peerRef = useRef(peerInfo);
  peerRef.current = peerInfo;

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingOfferRef = useRef<RtcSignalPayload | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const callIdRef = useRef<string>('');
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
    if (localVideoRef.current && localStreamRef.current) {
      const targetLocal = screenStreamRef.current || localStreamRef.current;
      if (localVideoRef.current.srcObject !== targetLocal) {
        localVideoRef.current.srcObject = targetLocal;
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
          mediaType: callTypeRef.current,
          reason
        });
      }
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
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
      remoteStreamRef.current = null;
      pendingOfferRef.current = null;
      pendingIceRef.current = [];
      callIdRef.current = '';
      statusRef.current = 'idle';
      peerRef.current = null;
      setStatus('idle');
      setPeerInfo(null);
      setMuted(false);
      setCameraOff(false);
      setScreenSharing(false);
      setElapsedSec(0);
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
    callTypeRef.current = req.callType;
    setCallType(req.callType);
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
          // 视频通话无摄像头时，自动降级为纯语音通话提示
          if (req.callType === 'VIDEO' && (firstErr?.name === 'NotFoundError' || firstErr?.name === 'DevicesNotFoundError')) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            finalType = 'AUDIO';
            callTypeRef.current = 'AUDIO';
            setCallType('AUDIO');
            pushToastRef.current('未检测到摄像头，已自动切换为语音通话', 'info');
          } else {
            throw firstErr;
          }
        }

        // 若用户在等待权限期间已手动挂断，则释放采集流退出
        if (callIdRef.current !== callId || statusRef.current === 'idle') {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        localStreamRef.current = stream;
        const pc = createPeerConnection(req.conversationId, req.peerUserId, finalType);
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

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

      // 自己多端同步的回显事件：仅在「本端正在来电振铃、其他端已接听/拒接/挂断」时停止振铃，绝不干扰正在通话中的本端！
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
        callTypeRef.current = incomingType;
        setCallType(incomingType);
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

      if (sig.signalType === 'RENEGOTIATE' && pcRef.current && sig.sdp) {
        void (async () => {
          try {
            const pc = pcRef.current;
            if (!pc) return;
            await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: sig.sdp }));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            if (sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN') {
              callTypeRef.current = 'VIDEO';
              setCallType('VIDEO');
            }
            sendRtcSignalRef.current({
              callId: sig.callId,
              conversationId: sig.conversationId,
              toUserId: sig.fromUserId || peerRef.current?.userId || '',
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

  // 计时器与音视频 DOM 绑定
  useEffect(() => {
    attachStreams();
  }, [status, callType, screenSharing, cameraOff, attachStreams]);

  useEffect(() => {
    if (status !== 'connected') {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  // 仅在组件真正卸载时清理通话资源（依赖为空数组，绝不因重渲染误触）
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
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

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

  const toggleScreenShare = async () => {
    const pc = pcRef.current;
    const activePeer = peerRef.current;
    if (!pc || !activePeer) return;
    if (screenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
      const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (videoSender) {
        await videoSender.replaceTrack(camTrack);
      }
      setScreenSharing(false);
      attachStreams();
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

      const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (videoSender) {
        await videoSender.replaceTrack(screenTrack);
      } else {
        pc.addTrack(screenTrack, screenStream);
        // 语音通话中首次开启屏幕共享：向对端发起一次 RENEGOTIATE 重新协商视频轨
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendRtcSignalRef.current({
          callId: callIdRef.current,
          conversationId: activePeer.conversationId,
          toUserId: activePeer.userId,
          signalType: 'RENEGOTIATE',
          mediaType: 'SCREEN',
          sdp: offer.sdp || ''
        });
      }
      screenTrack.onended = () => {
        void toggleScreenShare();
      };
      setScreenSharing(true);
      callTypeRef.current = 'VIDEO';
      setCallType('VIDEO');
      attachStreams();
    } catch {
      // user cancelled screen picker
    }
  };

  if (status === 'idle' || !peerInfo) {
    return null;
  }

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');

  const statusText =
    status === 'ringing-out'
      ? `正在呼叫 ${peerInfo.nickname}...`
      : status === 'ringing-in'
        ? `${peerInfo.nickname} 邀请你进行${callType === 'VIDEO' ? '视频' : '语音'}通话`
        : status === 'connecting'
          ? '正在建立点对点加密通话通道...'
          : `${callType === 'VIDEO' ? '视频通话中' : '语音通话中'} · ${mm}:${ss}`;

  return (
    <div className="rtc-call-backdrop" role="dialog" aria-modal="true" aria-label="实时音视频通话">
      <GlassSurface size="large" radius={28} refraction={28} chroma className="rtc-call-card">
        <audio
          ref={remoteAudioRef}
          autoPlay
          playsInline
          style={{ width: 0, height: 0, position: 'absolute', opacity: 0, pointerEvents: 'none' }}
        />

        {callType === 'VIDEO' && (status === 'connected' || status === 'connecting' || status === 'ringing-out') ? (
          <div className="rtc-video-stage">
            <video ref={remoteVideoRef} autoPlay playsInline className="rtc-remote-video" />
            <video ref={localVideoRef} autoPlay playsInline muted className="rtc-local-video" />
            <div className="rtc-video-overlay-bar">
              <strong>{peerInfo.nickname}</strong>
              <span className="tabular">{statusText}</span>
            </div>
          </div>
        ) : (
          <div className="rtc-audio-stage">
            <div className={`rtc-avatar-ring${status === 'ringing-in' || status === 'ringing-out' ? ' pulsing' : ''}`}>
              <UserAvatar name={peerInfo.nickname} src={peerInfo.avatar} size="lg" />
            </div>
            <h3 style={{ margin: '10px 0 4px', fontSize: 19 }}>{peerInfo.nickname}</h3>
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
                refraction={16}
                className="rtc-btn-danger"
                icon={<PhoneOff size={17} />}
                onClick={() => teardownCall(true, 'REJECT')}
              >
                拒绝
              </GlassButton>
              <GlassButton
                variant="glassProminent"
                refraction={18}
                chroma
                className="rtc-btn-accept"
                icon={callType === 'VIDEO' ? <Video size={17} /> : <Phone size={17} />}
                onClick={() => void handleAcceptIncoming()}
              >
                接听
              </GlassButton>
            </>
          ) : (
            <>
              <GlassButton
                variant="glass"
                refraction={16}
                icon={muted ? <MicOff size={16} /> : <Mic size={16} />}
                onClick={toggleMute}
              >
                {muted ? '取消静音' : '静音'}
              </GlassButton>
              {callType === 'VIDEO' ? (
                <GlassButton
                  variant="glass"
                  refraction={16}
                  icon={cameraOff ? <VideoOff size={16} /> : <Video size={16} />}
                  onClick={toggleCamera}
                >
                  {cameraOff ? '开摄像头' : '关摄像头'}
                </GlassButton>
              ) : null}
              {status === 'connected' ? (
                <GlassButton
                  variant={screenSharing ? 'glassProminent' : 'glass'}
                  refraction={16}
                  icon={<MonitorUp size={16} />}
                  onClick={() => void toggleScreenShare()}
                >
                  {screenSharing ? '停止共享' : '共享屏幕'}
                </GlassButton>
              ) : null}
              <GlassButton
                variant="glass"
                refraction={16}
                className="rtc-btn-danger"
                icon={<PhoneOff size={16} />}
                onClick={() => teardownCall(true, 'HANGUP')}
              >
                挂断
              </GlassButton>
            </>
          )}
        </div>
      </GlassSurface>
    </div>
  );
}
