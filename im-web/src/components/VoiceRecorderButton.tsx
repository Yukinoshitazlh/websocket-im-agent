import { useEffect, useRef, useState } from 'react';
import { AudioLines, Mic, Send, X } from 'lucide-react';
import { Tooltip } from '@ttqtt/liquid-glass-react';

interface VoiceRecorderButtonProps {
  disabled?: boolean;
  variant?: 'orb' | 'toolbar';
  tabIndex?: number;
  conversationId?: string | null;
  onSendAudio: (blob: Blob, durationSec: number, transcript?: string, targetConvId?: string) => Promise<void>;
  onError: (msg: string) => void;
  onRecordingChange?: (recording: boolean) => void;
}

const MAX_RECORD_SECONDS = 60;

function pickAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

export function VoiceRecorderButton({
  disabled,
  variant = 'toolbar',
  tabIndex,
  conversationId,
  onSendAudio,
  onError,
  onRecordingChange
}: VoiceRecorderButtonProps) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [sending, setSending] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startMsRef = useRef<number>(0);
  const startingRef = useRef<boolean>(false);
  const recordingActiveRef = useRef<boolean>(false);
  const cancelledRef = useRef<boolean>(false);
  const conversationIdRef = useRef<string | null | undefined>(conversationId);
  conversationIdRef.current = conversationId;
  const lockedConvIdRef = useRef<string | undefined>(undefined);
  const prevConvIdRef = useRef<string | null | undefined>(conversationId);
  const recognitionRef = useRef<any>(null);
  const finalTranscriptRef = useRef<string>('');
  const interimTranscriptRef = useRef<string>('');
  const prevRecordingRef = useRef<boolean>(false);
  const onRecordingChangeRef = useRef(onRecordingChange);
  onRecordingChangeRef.current = onRecordingChange;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onSendAudioRef = useRef(onSendAudio);
  onSendAudioRef.current = onSendAudio;

  const stopSpeechRecognition = () => {
    const rec = recognitionRef.current;
    if (rec) {
      recognitionRef.current = null;
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.stop();
      } catch {
        // ignore
      }
    }
  };

  const cleanup = () => {
    stopSpeechRecognition();
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current) {
      const activeRec = recorderRef.current;
      recorderRef.current = null;
      try {
        activeRec.ondataavailable = null;
        activeRec.onstop = null;
        activeRec.onerror = null;
      } catch {
        // ignore
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      streamRef.current = null;
    }
    recordingActiveRef.current = false;
    chunksRef.current = [];
  };

  useEffect(() => {
    if (prevRecordingRef.current !== recording) {
      prevRecordingRef.current = recording;
      onRecordingChangeRef.current?.(recording);
    }
  }, [recording]);

  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancelledRef.current = true;
      startingRef.current = false;
      if (prevRecordingRef.current) {
        prevRecordingRef.current = false;
        onRecordingChangeRef.current?.(false);
      }
      const rec = recorderRef.current;
      if (rec && rec.state === 'recording') {
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
      cleanup();
    };
  }, []);

  // 会话切换时安全取消正在进行或初始化中的录音，彻底防止私密语音误发至新切入会话
  useEffect(() => {
    const prev = prevConvIdRef.current;
    prevConvIdRef.current = conversationId;
    if (prev === conversationId) return;
    if (!startingRef.current && !recordingActiveRef.current && !recorderRef.current) return;
    cancelledRef.current = true;
    const rec = recorderRef.current;
    if (rec) {
      try {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.onerror = null;
        if (rec.state === 'recording') {
          rec.stop();
        }
      } catch {
        // ignore
      }
    }
    cleanup();
    setRecording(false);
    setSeconds(0);
  }, [conversationId]);

  const abortRecordingWithError = (msg: string) => {
    if (cancelledRef.current) return;
    cancelledRef.current = true;
    const rec = recorderRef.current;
    if (rec) {
      try {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.onerror = null;
        if (rec.state === 'recording') {
          rec.stop();
        }
      } catch {
        // ignore
      }
    }
    cleanup();
    if (!unmountedRef.current) {
      setRecording(false);
      setSeconds(0);
      onErrorRef.current(msg);
    }
  };

  const startRecording = async () => {
    if (disabled || recording || sending || startingRef.current || recordingActiveRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError('当前环境不支持麦克风录音（需 HTTPS 或本地桌面端）');
      return;
    }

    startingRef.current = true;
    cancelledRef.current = false;
    const lockedConvId = conversationIdRef.current || undefined;
    lockedConvIdRef.current = lockedConvId;

    let acquiredStream: MediaStream | null = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      acquiredStream = stream;
      if (
        unmountedRef.current ||
        cancelledRef.current ||
        (conversationIdRef.current || undefined) !== lockedConvId
      ) {
        // 组件卸载、被取消或等待权限期间切换了会话，立即释放麦克风硬件轨防泄漏
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = pickAudioMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      chunksRef.current = [];
      finalTranscriptRef.current = '';
      interimTranscriptRef.current = '';
      streamRef.current = stream;
      recorderRef.current = recorder;
      startMsRef.current = Date.now();
      recordingActiveRef.current = true;

      // 监听音轨意外断连（如 USB/蓝牙耳机拔出、系统独占抢占），防止界面卡死在录音态
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          abortRecordingWithError('麦克风设备已断开，录音已取消');
        };
      });

      // 录音同时尝试启动浏览器/WebView2 实时语音识别，静默降级不影响录音主流程
      try {
        const SpeechRecCtor =
          (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (SpeechRecCtor) {
          const speech = new SpeechRecCtor();
          speech.lang = 'zh-CN';
          speech.continuous = true;
          speech.interimResults = true;
          speech.onresult = (ev: any) => {
            let finalText = '';
            let interimText = '';
            for (let i = 0; i < ev.results.length; i += 1) {
              const seg = ev.results[i]?.[0]?.transcript || '';
              if (ev.results[i]?.isFinal) {
                finalText += seg;
              } else {
                interimText += seg;
              }
            }
            if (finalText) finalTranscriptRef.current = finalText;
            interimTranscriptRef.current = interimText;
          };
          speech.onerror = () => {
            // 识别失败静默忽略，绝不打断录音
          };
          speech.start();
          recognitionRef.current = speech;
        }
      } catch {
        // ignore unsupported speech recognition
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        abortRecordingWithError('麦克风录音异常中断，请检查设备后重试');
      };

      recorder.onstop = () => {
        const wasCancelled = cancelledRef.current;
        const durationSec = Math.max(1, Math.round((Date.now() - startMsRef.current) / 1000));
        const chunks = [...chunksRef.current];
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const capturedTranscript = `${finalTranscriptRef.current}${interimTranscriptRef.current}`.trim();
        const targetConvId = lockedConvIdRef.current;
        cleanup();
        if (!unmountedRef.current) {
          setRecording(false);
          setSeconds(0);
        }

        if (wasCancelled || chunks.length === 0) return;
        const blob = new Blob(chunks, { type: finalMime });
        if (!unmountedRef.current) {
          setSending(true);
        }
        void onSendAudioRef.current(blob, durationSec, capturedTranscript || undefined, targetConvId)
          .catch((err: any) => {
            if (!unmountedRef.current) {
              onErrorRef.current(err?.message || '语音消息发送失败');
            }
          })
          .finally(() => {
            if (!unmountedRef.current) {
              setSending(false);
            }
          });
      };

      recorder.start(250);
      setRecording(true);
      setSeconds(0);
      timerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startMsRef.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= MAX_RECORD_SECONDS) {
          if (timerRef.current !== null) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
          }
          if (recorder.state === 'recording') {
            try {
              recorder.stop();
            } catch {
              abortRecordingWithError('语音录音自动结束异常，请重试');
            }
          } else {
            cleanup();
            if (!unmountedRef.current) {
              setRecording(false);
              setSeconds(0);
            }
          }
        }
      }, 300);
    } catch (err: any) {
      if (acquiredStream && streamRef.current !== acquiredStream) {
        acquiredStream.getTracks().forEach((t) => t.stop());
      }
      cleanup();
      if (!unmountedRef.current) {
        setRecording(false);
        setSeconds(0);
        onError(err?.name === 'NotAllowedError' ? '请允许麦克风权限后再录制语音消息' : '无法启动麦克风录音');
      }
    } finally {
      startingRef.current = false;
    }
  };

  const cancelRecording = () => {
    cancelledRef.current = true;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const rec = recorderRef.current;
    if (rec) {
      try {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.onerror = null;
        if (rec.state === 'recording') {
          rec.stop();
        }
      } catch {
        // ignore
      }
    }
    cleanup();
    setRecording(false);
    setSeconds(0);
  };

  const finishAndSend = () => {
    cancelledRef.current = false;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const rec = recorderRef.current;
    if (rec && rec.state === 'recording') {
      try {
        rec.stop();
      } catch {
        cleanup();
        setRecording(false);
        setSeconds(0);
        onError('语音录音状态异常，请重新录制');
      }
    } else {
      cleanup();
      setRecording(false);
      setSeconds(0);
      onError('语音录音已中断，请重新录制');
    }
  };

  if (recording) {
    const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
    const ss = String(seconds % 60).padStart(2, '0');
    return (
      <div className="voice-rec-active" role="status" aria-label="正在录制语音">
        <span className="voice-rec-dot" />
        <span className="voice-rec-timer tabular">{mm}:{ss}</span>
        <button
          type="button"
          className="voice-rec-btn cancel"
          title="取消录音"
          onClick={cancelRecording}
        >
          <X size={13} />
        </button>
        <button
          type="button"
          className="voice-rec-btn send"
          title="发送语音"
          onClick={finishAndSend}
        >
          <Send size={12} />
          <span>发送</span>
        </button>
      </div>
    );
  }

  if (variant === 'orb') {
    return (
      <Tooltip content="录制并发送语音消息（最长 60 秒）">
        <button
          type="button"
          className="morph-glass-orb morph-voice-orb"
          aria-label="录制语音消息"
          tabIndex={tabIndex}
          disabled={disabled || sending}
          onClick={() => void startRecording()}
        >
          <AudioLines size={19} />
        </button>
      </Tooltip>
    );
  }

  return (
    <Tooltip content={sending ? '正在发送语音...' : '录制并发送语音消息（最长 60 秒）'}>
      <button
        type="button"
        className="sc-tool-btn"
        aria-label="录制语音消息"
        tabIndex={tabIndex}
        disabled={disabled || sending}
        onClick={() => void startRecording()}
      >
        <Mic size={17} />
      </button>
    </Tooltip>
  );
}
