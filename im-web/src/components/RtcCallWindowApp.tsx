import { useCallback, useEffect, useState } from 'react';
import { GlassProvider, ToastProvider, useToast } from '@ttqtt/liquid-glass-react';
import { registerToastBridge, useChatStore } from '../stores/chat';
import type { RtcSignalPayload } from '../types/im';
import {
  closeDesktopWindow,
  emitDesktopEvent,
  listenDesktopEvent
} from '../utils/runtime';
import { RtcCallModal, type OutgoingCallRequest } from './RtcCallModal';

function RtcToastBridge() {
  const toast = useToast();
  useEffect(() => {
    registerToastBridge((text, type) => {
      toast({
        message: text,
        tone: type === 'info' ? 'neutral' : type,
        duration: 3500
      });
    });
    return () => registerToastBridge(null);
  }, [toast]);
  return null;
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
      unlisteners.push(u1, u2);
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
      <ToastProvider limit={2}>
        <RtcToastBridge />
        <div className="desktop-rtc-root">
          <RtcCallModal
            standaloneMode="desktop"
            outgoingRequest={outgoingCall}
            onClearOutgoing={clearOutgoing}
            initialOfferSignal={initialOffer}
            onClearInitialOffer={clearInitialOffer}
            onStandaloneClose={() => void closeDesktopWindow()}
          />
        </div>
      </ToastProvider>
    </GlassProvider>
  );
}
