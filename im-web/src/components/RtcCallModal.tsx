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

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingOfferRef = useRef<RtcSignalPayload | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const callIdRef = useRef<string>('');
  const statusRef = useRef<CallStatus>('idle');
  statusRef.current = status;
  const peerRef = useRef(peerInfo);
  peerRef.current = peerInfo;

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const attachStreams = useCallback(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = screenStreamRef.current || localStreamRef.current;
    }
    if (remoteVideoRef.current && remoteStreamRef.current) {
      remoteVideoRef.current.srcObject = remoteStreamRef.current;
    }
    if (remoteAudioRef.current && remoteStreamRef.current) {
      remoteAudioRef.current.srcObject = remoteStreamRef.current;
    }
  }, []);

  const teardownCall = useCallback(
    (notifyRemote = false, signalType: 'HANGUP' | 'REJECT' = 'HANGUP', reason?: string) => {
      if (notifyRemote && peerRef.current && callIdRef.current) {
        sendRtcSignal({
          callId: callIdRef.current,
          conversationId: peerRef.current.conversationId,
          toUserId: peerRef.current.userId,
          signalType,
          mediaType: callType,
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
      setStatus('idle');
      setPeerInfo(null);
      setMuted(false);
      setCameraOff(false);
      setScreenSharing(false);
      setElapsedSec(0);
      onClearOutgoing();
    },
    [callType, onClearOutgoing, sendRtcSignal]
  );

  const createPeerConnection = useCallback(
    (conversationId: string, toUserId: string, activeCallType: 'AUDIO' | 'VIDEO') => {
      const pc = new RTCPeerConnection({ iceServers: buildIceServers() });
      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;

      pc.onicecandidate = (ev) => {
        if (ev.candidate && callIdRef.current) {
          sendRtcSignal({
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
        ev.streams[0]?.getTracks().forEach((track) => {
          if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
            remoteStream.addTrack(track);
          }
        });
        if (!ev.streams[0] && ev.track) {
          remoteStream.addTrack(ev.track);
        }
        attachStreams();
      };

      pc.onconnectionstatechange = () => {
        const st = pc.connectionState;
        if (st === 'connected') {
          setStatus('connected');
        } else if (st === 'failed' || st === 'disconnected' || st === 'closed') {
          if (statusRef.current !== 'idle') {
            pushToast('音视频通话已结束', 'info');
            teardownCall(false);
          }
        }
      };

      pcRef.current = pc;
      return pc;
    },
    [attachStreams, pushToast, sendRtcSignal, teardownCall]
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

  // 发起外呼
  useEffect(() => {
    if (!outgoingRequest || !currentUser) return;
    if (statusRef.current !== 'idle') {
      pushToast('当前已在通话中', 'info');
      onClearOutgoing();
      return;
    }

    let aborted = false;
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
          pushToast('当前环境不支持 WebRTC 音视频通话（需 HTTPS 或本地桌面端）', 'error');
          onClearOutgoing();
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: outgoingRequest.callType === 'VIDEO'
        });
        if (aborted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = stream;
        const callId = `call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        callIdRef.current = callId;
        setCallType(outgoingRequest.callType);
        setPeerInfo({
          conversationId: outgoingRequest.conversationId,
          userId: outgoingRequest.peerUserId,
          nickname: outgoingRequest.peerNickname,
          avatar: outgoingRequest.peerAvatar
        });
        setStatus('ringing-out');

        const pc = createPeerConnection(
          outgoingRequest.conversationId,
          outgoingRequest.peerUserId,
          outgoingRequest.callType
        );
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const ok = sendRtcSignal({
          callId,
          conversationId: outgoingRequest.conversationId,
          toUserId: outgoingRequest.peerUserId,
          signalType: 'OFFER',
          mediaType: outgoingRequest.callType,
          sdp: offer.sdp || ''
        });
        if (!ok) {
          teardownCall(false);
        }
        attachStreams();
      } catch (err: any) {
        pushToast(
          err?.name === 'NotAllowedError'
            ? '请允许麦克风/摄像头权限后再发起通话'
            : '发起通话失败：' + (err?.message || '无法访问音视频设备'),
          'error'
        );
        teardownCall(false);
      }
    })();

    return () => {
      aborted = true;
    };
  }, [outgoingRequest, currentUser, attachStreams, createPeerConnection, onClearOutgoing, pushToast, sendRtcSignal, teardownCall]);

  // 监听对端发来的 RTC_SIGNAL
  useEffect(() => {
    return registerRtcSignalListener((sig) => {
      if (sig.signalType === 'OFFER') {
        if (statusRef.current !== 'idle') {
          // 占线自动通知对方
          sendRtcSignal({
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
        setCallType(sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN' ? 'VIDEO' : 'AUDIO');
        setPeerInfo({
          conversationId: sig.conversationId,
          userId: sig.fromUserId || '',
          nickname: sig.fromNickname || '联系人',
          avatar: sig.fromAvatar
        });
        setStatus('ringing-in');
        return;
      }

      if (sig.callId && callIdRef.current && sig.callId !== callIdRef.current) {
        return;
      }

      if (sig.signalType === 'ANSWER' && pcRef.current && sig.sdp) {
        setStatus('connecting');
        void (async () => {
          try {
            await pcRef.current?.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: sig.sdp }));
            if (pcRef.current) {
              await flushPendingIce(pcRef.current);
            }
          } catch (e: any) {
            pushToast('建立通话连接失败：' + (e?.message || ''), 'error');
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
        pushToast(`${peerRef.current?.nickname || '对方'} 拒绝了通话邀请`, 'info');
        teardownCall(false);
        return;
      }

      if (sig.signalType === 'BUSY') {
        pushToast(sig.reason || '对方正在通话中', 'info');
        teardownCall(false);
        return;
      }

      if (sig.signalType === 'HANGUP') {
        pushToast('对方已挂断通话', 'info');
        teardownCall(false);
      }
    });
  }, [flushPendingIce, pushToast, sendRtcSignal, teardownCall]);

  // 计时器与视频节点绑定
  useEffect(() => {
    attachStreams();
  }, [status, screenSharing, cameraOff, attachStreams]);

  useEffect(() => {
    if (status !== 'connected') {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  useEffect(() => {
    return () => {
      if (statusRef.current !== 'idle') {
        teardownCall(true);
      }
    };
  }, [teardownCall]);

  const handleAcceptIncoming = async () => {
    const offerSig = pendingOfferRef.current;
    if (!offerSig || !peerInfo) return;
    try {
      const activeType = offerSig.mediaType === 'VIDEO' || offerSig.mediaType === 'SCREEN' ? 'VIDEO' : 'AUDIO';
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: activeType === 'VIDEO'
      });
      localStreamRef.current = stream;
      setStatus('connecting');

      const pc = createPeerConnection(peerInfo.conversationId, peerInfo.userId, activeType);
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerSig.sdp || '' }));
      await flushPendingIce(pc);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      sendRtcSignal({
        callId: offerSig.callId,
        conversationId: peerInfo.conversationId,
        toUserId: peerInfo.userId,
        signalType: 'ANSWER',
        mediaType: activeType,
        sdp: answer.sdp || ''
      });
      attachStreams();
    } catch (err: any) {
      pushToast(
        err?.name === 'NotAllowedError'
          ? '请允许麦克风/摄像头权限后再接听'
          : '接听通话失败：' + (err?.message || ''),
        'error'
      );
      teardownCall(true, 'REJECT');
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
    if (!pc) return;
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
      pushToast('当前环境不支持屏幕共享', 'error');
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
      }
      screenTrack.onended = () => {
        void toggleScreenShare();
      };
      setScreenSharing(true);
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
        <audio ref={remoteAudioRef} autoPlay playsInline hidden />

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
