import { useCallback, useEffect, useState } from 'react';
import { GlassProvider } from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import type { RtcSignalPayload } from '../types/im';
import {
  closeDesktopWindow,
  emitDesktopEvent,
  isDesktopWindowFullscreen,
  isTauriRuntime,
  listenDesktopEvent,
  listenDesktopWindowMaximized,
  startDesktopWindowResize,
  type DesktopResizeDirection
} from '../utils/runtime';
import { RtcCallModal, type OutgoingCallRequest } from './RtcCallModal';

const SUBWIN_RESIZE_HANDLES: Array<{ dir: DesktopResizeDirection; cls: string }> = [
  { dir: 'North', cls: 'edge-n' },
  { dir: 'South', cls: 'edge-s' },
  { dir: 'East', cls: 'edge-e' },
  { dir: 'West', cls: 'edge-w' },
  { dir: 'NorthWest', cls: 'corner-nw' },
  { dir: 'NorthEast', cls: 'corner-ne' },
  { dir: 'SouthWest', cls: 'corner-sw' },
  { dir: 'SouthEast', cls: 'corner-se' }
];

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
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const clearOutgoing = useCallback(() => setOutgoingCall(null), []);
  const clearInitialOffer = useCallback(() => setInitialOffer(null), []);

  useEffect(() => {
    let active = true;
    let unlistenMax: (() => void) | undefined;
    void listenDesktopWindowMaximized((next) => {
      if (!active) return;
      setMaximized(next);
      void isDesktopWindowFullscreen().then((fs) => {
        if (active) setFullscreen(fs);
      });
    }).then((fn) => {
      if (active) unlistenMax = fn;
      else fn();
    });
    return () => {
      active = false;
      unlistenMax?.();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    const requestGracefulHangupAndClose = (timeoutMs = 800) => {
      window.dispatchEvent(new CustomEvent('pulseim:rtc-window-force-hangup'));
      window.setTimeout(() => {
        void forceDestroyRtcWindow();
      }, timeoutMs);
    };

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
        // 登出前先向对端发出 HANGUP/REJECT 并释放音视频轨，再销毁窗口（不再直接粗暴 kill）
        requestGracefulHangupAndClose(500);
      });
      const u4 = await listenDesktopEvent<boolean>('pulseim:rtc-request-close', () => {
        if (!active) return;
        requestGracefulHangupAndClose(800);
      });
      unlisteners.push(u1, u2, u3, u4);
      if (active) {
        // 通知主窗口：独立通话窗已就绪，可以下发会话态、呼叫请求或来电 OFFER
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
        {!maximized && !fullscreen ? (
          <div className="desktop-subwin-resize-layer" aria-hidden="true">
            {SUBWIN_RESIZE_HANDLES.map((h) => (
              <div
                key={h.dir}
                className={`desktop-subwin-resize-edge ${h.cls}`}
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  e.stopPropagation();
                  void startDesktopWindowResize(h.dir);
                }}
              />
            ))}
          </div>
        ) : null}
      </div>
    </GlassProvider>
  );
}
