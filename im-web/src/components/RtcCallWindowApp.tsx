import { useCallback, useEffect, useRef, useState } from 'react';
import { GlassProvider } from '@ttqtt/liquid-glass-react';
import { useChatStore, waitForChildBootstrapReady } from '../stores/chat';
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
  const currentUser = useChatStore((s) => s.currentUser);
  const [outgoingCall, setOutgoingCall] = useState<OutgoingCallRequest | null>(null);
  const [initialOffer, setInitialOffer] = useState<RtcSignalPayload | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const closeFallbackTimerRef = useRef<number | null>(null);
  const destroyingRef = useRef(false);

  const clearOutgoing = useCallback(() => setOutgoingCall(null), []);
  const clearInitialOffer = useCallback(() => setInitialOffer(null), []);

  const handleStandaloneClose = useCallback(() => {
    if (closeFallbackTimerRef.current) {
      window.clearTimeout(closeFallbackTimerRef.current);
      closeFallbackTimerRef.current = null;
    }
    if (destroyingRef.current) return;
    destroyingRef.current = true;
    void forceDestroyRtcWindow();
  }, []);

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

    const register = async <T,>(event: string, handler: (payload: T) => void): Promise<boolean> => {
      const unlisten = await listenDesktopEvent<T>(event, handler);
      if (!active) {
        unlisten();
        return false;
      }
      unlisteners.push(unlisten);
      return true;
    };

    const requestGracefulHangupAndClose = (timeoutMs = 800) => {
      if (closeFallbackTimerRef.current) {
        window.clearTimeout(closeFallbackTimerRef.current);
        closeFallbackTimerRef.current = null;
      }
      window.dispatchEvent(new CustomEvent('pulseim:rtc-window-force-hangup'));
      closeFallbackTimerRef.current = window.setTimeout(() => {
        closeFallbackTimerRef.current = null;
        handleStandaloneClose();
      }, timeoutMs);
    };

    void (async () => {
      const ok1 = await register<OutgoingCallRequest>('pulseim:rtc-start-call', (req) => {
        if (!active || !req?.peerUserId) return;
        setOutgoingCall(req);
      });
      if (!ok1) return;

      const ok2 = await register<RtcSignalPayload>('pulseim:rtc-incoming-offer', (sig) => {
        if (!active || !sig?.callId) return;
        setInitialOffer(sig);
      });
      if (!ok2) return;

      const ok3 = await register<boolean>('pulseim:logout', () => {
        if (!active) return;
        // 登出前先向对端发出 HANGUP/REJECT 并释放音视频轨，再销毁窗口（不再直接粗暴 kill）
        requestGracefulHangupAndClose(500);
      });
      if (!ok3) return;

      const ok4 = await register<boolean>('pulseim:rtc-request-close', () => {
        if (!active) return;
        requestGracefulHangupAndClose(800);
      });
      if (!ok4) return;

      // 等待子窗 store 引导完成（pulseim:session-sync / pulseim:rtc-signal-in 等监听全部挂好）再通知宿主就绪
      await waitForChildBootstrapReady().catch(() => {});
      if (active) {
        // 通知主窗口：独立通话窗已就绪，可以下发会话态、呼叫请求或来电 OFFER
        await emitDesktopEvent('pulseim:rtc-window-ready', true);
      }
    })();

    return () => {
      active = false;
      if (closeFallbackTimerRef.current) {
        window.clearTimeout(closeFallbackTimerRef.current);
        closeFallbackTimerRef.current = null;
      }
      unlisteners.forEach((fn) => fn());
    };
  }, [handleStandaloneClose]);

  return (
    <GlassProvider theme={theme} quality="balanced">
      <div className="desktop-rtc-root">
        <RtcCallModal
          standaloneMode="desktop"
          outgoingRequest={currentUser ? outgoingCall : null}
          onClearOutgoing={clearOutgoing}
          initialOfferSignal={currentUser ? initialOffer : null}
          onClearInitialOffer={clearInitialOffer}
          onStandaloneClose={handleStandaloneClose}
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
