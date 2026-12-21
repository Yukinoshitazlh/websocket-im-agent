import { useEffect, useRef, useState } from 'react';
import { AudioLines, Send, X } from 'lucide-react';
import { Tooltip } from '@ttqtt/liquid-glass-react';

interface VoiceRecorderButtonProps {
  disabled?: boolean;
  variant?: 'orb' | 'pill';
  tabIndex?: number;
  onSendAudio: (blob: Blob, durationSec: number, transcript?: string) => Promise<void>;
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
  variant = 'pill',
  tabIndex,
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
  const cancelledRef = useRef<boolean>(false);
  const recognitionRef = useRef<any>(null);
  const finalTranscriptRef = useRef<string>('');
  const interimTranscriptRef = useRef<string>('');
  const prevRecordingRef = useRef<boolean>(false);
  const onRecordingChangeRef = useRef(onRecordingChange);
  onRecordingChangeRef.current = onRecordingChange;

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
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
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
      if (prevRecordingRef.current) {
        prevRecordingRef.current = false;
        onRecordingChangeRef.current?.(false);
      }
      cleanup();
    };
  }, []);

  const startRecording = async () => {
    if (disabled || recording || sending) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError('当前环境不支持麦克风录音（需 HTTPS 或本地桌面端）');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (unmountedRef.current) {
        // 组件在等待权限/设备期间已卸载，立即释放麦克风硬件轨防泄漏
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = pickAudioMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      chunksRef.current = [];
      cancelledRef.current = false;
      finalTranscriptRef.current = '';
      interimTranscriptRef.current = '';
      streamRef.current = stream;
      recorderRef.current = recorder;
      startMsRef.current = Date.now();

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

      recorder.onstop = () => {
        const wasCancelled = cancelledRef.current;
        const durationSec = Math.max(1, Math.round((Date.now() - startMsRef.current) / 1000));
        const chunks = [...chunksRef.current];
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const capturedTranscript = `${finalTranscriptRef.current}${interimTranscriptRef.current}`.trim();
        cleanup();
        setRecording(false);
        setSeconds(0);

        if (wasCancelled || chunks.length === 0) return;
        const blob = new Blob(chunks, { type: finalMime });
        setSending(true);
        void onSendAudio(blob, durationSec, capturedTranscript || undefined).finally(() => setSending(false));
      };

      recorder.start(250);
      setRecording(true);
      setSeconds(0);
      timerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startMsRef.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= MAX_RECORD_SECONDS) {
          recorder.stop();
        }
      }, 300);
    } catch (err: any) {
      cleanup();
      onError(err?.name === 'NotAllowedError' ? '请允许麦克风权限后再录制语音消息' : '无法启动麦克风录音');
    }
  };

  const cancelRecording = () => {
    cancelledRef.current = true;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    } else {
      cleanup();
      setRecording(false);
      setSeconds(0);
    }
  };

  const finishAndSend = () => {
    cancelledRef.current = false;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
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
    <Tooltip content="录制并发送语音消息（最长 60 秒）">
      <button
        type="button"
        className="morph-expanded-tool"
        aria-label="录制语音消息"
        tabIndex={tabIndex}
        disabled={disabled || sending}
        onClick={() => void startRecording()}
      >
        <AudioLines size={15} />
        <span>{sending ? '发送中' : '语音'}</span>
      </button>
    </Tooltip>
  );
}
