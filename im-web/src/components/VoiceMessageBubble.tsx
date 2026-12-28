import { memo, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Loader2, Pause, Play } from 'lucide-react';

interface VoiceMessageBubbleProps {
  src: string;
  durationSec?: number;
  seedKey?: string;
  isMine?: boolean;
}

const VOICE_PLAY_EVENT = 'pulseim:voice-play';
const SPEEDS = [1, 1.5, 2] as const;
const BAR_COUNT = 18;

/** 根据消息 ID 生成稳定且自然起伏的 24 根语音波形高度（百分比 22–100） */
function buildWaveformBars(seed: string): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < BAR_COUNT; i += 1) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const rand = (Math.abs(hash) % 1000) / 1000;
    // 中段稍高、首尾自然收拢的语音频谱包络
    const pos = i / (BAR_COUNT - 1);
    const envelope = 0.52 + 0.48 * Math.sin(pos * Math.PI);
    const height = Math.round(24 + rand * 74 * envelope);
    bars.push(Math.max(22, Math.min(100, height)));
  }
  return bars;
}

function formatVoiceTime(sec: number, showClock: boolean): string {
  const safe = Math.max(0, Math.round(sec));
  if (!showClock && safe < 60) {
    return `${safe}"`;
  }
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const VoiceMessageBubble = memo(function VoiceMessageBubble({
  src,
  durationSec,
  seedKey,
  isMine = false
}: VoiceMessageBubbleProps) {
  const instanceId = useId();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveRef = useRef<HTMLDivElement | null>(null);

  const [activated, setActivated] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalDuration, setTotalDuration] = useState<number>(durationSec || 0);
  const [speedIdx, setSpeedIdx] = useState(0);

  // 卸载时主动释放 WebView2 音频解码缓冲区
  useEffect(() => {
    return () => {
      const audio = audioRef.current;
      if (audio) {
        try {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const bars = useMemo(() => buildWaveformBars(seedKey || src || 'voice'), [seedKey, src]);

  // 同步外部元数据时长
  useEffect(() => {
    if (durationSec && durationSec > 0 && totalDuration <= 0) {
      setTotalDuration(durationSec);
    }
  }, [durationSec, totalDuration]);

  // 多条语音全局互斥：播放新语音时自动暂停其他正在播放的语音
  useEffect(() => {
    const onOtherPlay = (ev: Event) => {
      const detail = (ev as CustomEvent<{ id?: string }>).detail;
      if (detail?.id && detail.id !== instanceId && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    window.addEventListener(VOICE_PLAY_EVENT, onOtherPlay);
    return () => window.removeEventListener(VOICE_PLAY_EVENT, onOtherPlay);
  }, [instanceId]);

  const effectiveDuration = totalDuration > 0 ? totalDuration : durationSec || 1;
  const progress = Math.max(0, Math.min(1, currentTime / Math.max(effectiveDuration, 0.1)));

  // 根据语音时长平滑缩放气泡宽度（228px ~ 296px，预留播放态 0:00 + 1x 胶囊空间绝不重叠）
  const bubbleWidth = useMemo(() => {
    const sec = Math.max(1, Math.min(60, effectiveDuration));
    return Math.round(228 + (Math.min(sec, 30) / 30) * 68);
  }, [effectiveDuration]);

  const pendingSeekRatioRef = useRef<number | null>(null);

  const ensureAudioSource = (audio: HTMLAudioElement) => {
    if (!activated || !audio.getAttribute('src')) {
      setActivated(true);
      audio.src = src;
    }
  };

  const togglePlay = async (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || !src) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    window.dispatchEvent(new CustomEvent(VOICE_PLAY_EVENT, { detail: { id: instanceId } }));
    try {
      setLoading(true);
      ensureAudioSource(audio);
      audio.playbackRate = SPEEDS[speedIdx];
      await audio.play();
    } catch {
      setPlaying(false);
    } finally {
      setLoading(false);
    }
  };

  const resolveSeekDuration = (audio: HTMLAudioElement): number => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      return audio.duration;
    }
    if (Number.isFinite(effectiveDuration) && effectiveDuration > 0) {
      return effectiveDuration;
    }
    return 0;
  };

  const applySeekToAudio = (audio: HTMLAudioElement, ratio: number): boolean => {
    const dur = resolveSeekDuration(audio);
    if (audio.readyState < 1 || dur <= 0) {
      return false;
    }
    const targetSec = Math.max(0, Math.min(dur, ratio * dur));
    try {
      audio.currentTime = targetSec;
      setCurrentTime(targetSec);
      return true;
    } catch {
      return false;
    }
  };

  const seekToRatio = (ratio: number) => {
    const audio = audioRef.current;
    if (!audio || !src) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    ensureAudioSource(audio);
    if (!applySeekToAudio(audio, clamped)) {
      // 元数据尚未就绪时暂存目标比例，loadedmetadata / canplay 后再按实际时长或 durationSec 精确跳转
      pendingSeekRatioRef.current = clamped;
      setCurrentTime(clamped * effectiveDuration);
    } else {
      pendingSeekRatioRef.current = null;
    }
    if (audio.paused) {
      window.dispatchEvent(new CustomEvent(VOICE_PLAY_EVENT, { detail: { id: instanceId } }));
      audio.playbackRate = SPEEDS[speedIdx];
      void audio.play().catch(() => {});
    }
  };

  const handleSeek = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const wave = waveRef.current;
    if (!wave) return;
    const rect = wave.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
    seekToRatio(ratio);
  };

  const cycleSpeed = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const nextIdx = (speedIdx + 1) % SPEEDS.length;
    setSpeedIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEEDS[nextIdx];
    }
  };

  const displayTime = playing || currentTime > 0.05
    ? formatVoiceTime(currentTime, true)
    : formatVoiceTime(effectiveDuration, false);

  return (
    <div
      className={`voice-bubble-player${isMine ? ' is-mine' : ''}${playing ? ' is-playing' : ''}`}
      style={{ width: bubbleWidth }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 音频 src 完全由命令式 ensureAudioSource 驱动，避免首次点击 setActivated(true) 重渲染覆写 DOM src 打断 play() */}
      <audio
        ref={audioRef}
        preload="none"
        onLoadedMetadata={(e) => {
          const audio = e.currentTarget;
          const dur = audio.duration;
          if (Number.isFinite(dur) && dur > 0) {
            setTotalDuration(dur);
          }
          if (pendingSeekRatioRef.current !== null) {
            const ratio = pendingSeekRatioRef.current;
            if (applySeekToAudio(audio, ratio)) {
              pendingSeekRatioRef.current = null;
            }
          }
        }}
        onCanPlay={(e) => {
          const audio = e.currentTarget;
          const dur = audio.duration;
          if (Number.isFinite(dur) && dur > 0 && totalDuration <= 0) {
            setTotalDuration(dur);
          }
          if (pendingSeekRatioRef.current !== null) {
            const ratio = pendingSeekRatioRef.current;
            if (applySeekToAudio(audio, ratio)) {
              pendingSeekRatioRef.current = null;
            }
          }
        }}
        onDurationChange={(e) => {
          const dur = e.currentTarget.duration;
          if (Number.isFinite(dur) && dur > 0) {
            setTotalDuration(dur);
          }
        }}
        onTimeUpdate={(e) => {
          if (pendingSeekRatioRef.current !== null) return;
          setCurrentTime(e.currentTarget.currentTime);
        }}
        onPlay={() => {
          setPlaying(true);
          setLoading(false);
        }}
        onPause={() => {
          setPlaying(false);
        }}
        onEnded={() => {
          pendingSeekRatioRef.current = null;
          setPlaying(false);
          setCurrentTime(0);
        }}
        onError={() => {
          pendingSeekRatioRef.current = null;
          setPlaying(false);
          setLoading(false);
        }}
      />

      <button
        type="button"
        className="voice-play-orb"
        aria-label={playing ? '暂停语音' : '播放语音'}
        onClick={(e) => void togglePlay(e)}
      >
        {loading ? (
          <Loader2 size={15} className="spin" />
        ) : playing ? (
          <Pause size={14} fill="currentColor" strokeWidth={2.2} />
        ) : (
          <Play size={14} fill="currentColor" strokeWidth={2.2} style={{ marginLeft: 1.5 }} />
        )}
      </button>

      <div
        ref={waveRef}
        className="voice-waveform"
        role="slider"
        tabIndex={0}
        aria-label="语音播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(effectiveDuration)}
        aria-valuenow={Math.round(currentTime)}
        title="点击波形任意位置跳转播放"
        onClick={handleSeek}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const delta = e.key === 'ArrowRight' ? 2 : -2;
            seekToRatio((currentTime + delta) / Math.max(effectiveDuration, 0.1));
          }
        }}
      >
        {bars.map((pct, idx) => {
          const barPos = (idx + 0.5) / bars.length;
          const active = playing || currentTime > 0.05 ? barPos <= progress : false;
          return (
            <span
              key={idx}
              className={`voice-wave-bar${active ? ' is-active' : ''}`}
              style={{ height: `${pct}%` }}
            />
          );
        })}
      </div>

      <div className="voice-meta-right">
        <span className="voice-duration tabular">{displayTime}</span>
        {playing || speedIdx > 0 ? (
          <button
            type="button"
            className="voice-speed-pill tabular"
            title="切换倍速播放"
            onClick={cycleSpeed}
          >
            {SPEEDS[speedIdx]}x
          </button>
        ) : null}
      </div>
    </div>
  );
});
