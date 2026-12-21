import { useCallback, useEffect, useState } from 'react';
import { GlassProvider } from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import type { RtcSignalPayload } from '../types/im';
import {
  closeDesktopWindow,
  emitDesktopEvent,
  isTauriRuntime,
  listenDesktopEvent
} from '../utils/runtime';
import { RtcCallModal, type OutgoingCallRequest } from './RtcCallModal';

async function forceDestroyRtcWindow(): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('force_close_rtc_window');
      return;
    } catch {
      // fallback
    }
  }
  await closeDesktopWindow();
}

/**
 * Tauri 桌面端独立系统级音视频通话窗口根组件（通过 `?rtc=1` 启动）。
 * 共享主窗口唯一 WebSocket 信令连接，支持跨屏拖动、原生八向缩放、置顶与系统全屏。
 */
export function RtcCallWindowApp() {
  const theme = useChatStore((s) => s.theme);
  const [outgoingCall, setOutgoingCall] = useState<OutgoingCallRequest | null>(null);
  const [initialOffer, setInitialOffer] = useState<RtcSignalPayload | null>(null);

  const clearOutgoing = useCallback(() => setOutgoingCall(null), []);
  const clearInitialOffer = useCallback(() => setInitialOffer(null), []);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    void (async () => {
      const u1 = await listenDesktopEvent<OutgoingCallRequest>('pulseim:rtc-start-call', (req) => {
        if (!active || !req?.peerUserId) return;
        setOutgoingCall(req);
      });
      const u2 = await listenDesktopEvent<RtcSignalPayload>('pulseim:rtc-incoming-offer', (sig) => {
        if (!active || !sig?.callId) return;
        setInitialOffer(sig);
      });
      const u3 = await listenDesktopEvent<boolean>('pulseim:logout', () => {
        if (!active) return;
        void forceDestroyRtcWindow();
      });
      const u4 = await listenDesktopEvent<boolean>('pulseim:rtc-request-close', () => {
        if (!active) return;
        // 触发 RtcCallModal 执行挂断清理并回调 onStandaloneClose，兜底 800ms 后强制关窗
        window.dispatchEvent(new CustomEvent('pulseim:rtc-window-force-hangup'));
        window.setTimeout(() => {
          void forceDestroyRtcWindow();
        }, 800);
      });
      unlisteners.push(u1, u2, u3, u4);
      if (active) {
        // 通知主窗口：独立通话窗已就绪，可以下发呼叫请求或来电 OFFER
        await emitDesktopEvent('pulseim:rtc-window-ready', true);
      }
    })();

    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  return (
    <GlassProvider theme={theme} quality="balanced">
      <div className="desktop-rtc-root">
        <RtcCallModal
          standaloneMode="desktop"
          outgoingRequest={outgoingCall}
          onClearOutgoing={clearOutgoing}
          initialOfferSignal={initialOffer}
          onClearInitialOffer={clearInitialOffer}
          onStandaloneClose={() => void forceDestroyRtcWindow()}
        />
      </div>
    </GlassProvider>
  );
}
