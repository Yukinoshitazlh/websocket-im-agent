let audioCtx: AudioContext | null = null;
let suspendTimer: number | null = null;

/**
 * 纯原生 Web Audio API 合成的清脆液态水滴消息提示音（零音频文件依赖，空闲 3 秒自动挂起释放音频线程）
 */
export function playMessageChime() {
  try {
    const AudioCtor = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) {
      audioCtx = new AudioCtor();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(990, now + 0.085);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.17);

    if (suspendTimer !== null) {
      window.clearTimeout(suspendTimer);
    }
    suspendTimer = window.setTimeout(() => {
      suspendTimer = null;
      if (audioCtx && audioCtx.state === 'running') {
        void audioCtx.suspend().catch(() => {});
      }
    }, 3000);
  } catch {
    // 忽略浏览器自动播放策略限制
  }
}
