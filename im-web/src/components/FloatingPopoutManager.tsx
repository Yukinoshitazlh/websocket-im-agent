import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useChatStore } from '../stores/chat';
import type { Conversation } from '../types/im';
import { PopoutChatPane } from './PopoutChatPane';
import { UserAvatar } from './UserAvatar';

export interface FloatingWindowItem {
  convId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  pinned: boolean;
  minimized: boolean;
  pulseNonce: number;
}

interface FloatingPopoutManagerProps {
  windows: FloatingWindowItem[];
  onFocus: (convId: string) => void;
  onMove: (convId: string, x: number, y: number) => void;
  onResize: (convId: string, width: number, height: number) => void;
  onTogglePin: (convId: string) => void;
  onMinimize: (convId: string) => void;
  onRestore: (convId: string) => void;
  onClose: (convId: string) => void;
  onStartCall: (conv: Conversation, callType: 'AUDIO' | 'VIDEO') => void;
}

const MIN_WIN_W = 344;
const MIN_WIN_H = 380;

export function FloatingPopoutManager({
  windows,
  onFocus,
  onMove,
  onResize,
  onTogglePin,
  onMinimize,
  onRestore,
  onClose,
  onStartCall
}: FloatingPopoutManagerProps) {
  const conversations = useChatStore((s) => s.conversations);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const visibleWindows = windows.filter((w) => !w.minimized);
  const minimizedWindows = windows.filter((w) => w.minimized);

  const startMove = (win: FloatingWindowItem, e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    onFocus(win.convId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = win.x;
    const origY = win.y;
    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const handleMove = (ev: PointerEvent) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const nextX = Math.max(-win.width + 120, Math.min(vw - 120, origX + (ev.clientX - startX)));
      const nextY = Math.max(8, Math.min(vh - 54, origY + (ev.clientY - startY)));
      onMove(win.convId, nextX, nextY);
    };

    const stop = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = stop;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  const startResize = (win: FloatingWindowItem, e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onFocus(win.convId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = win.width;
    const origH = win.height;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const handleMove = (ev: PointerEvent) => {
      const maxW = Math.max(MIN_WIN_W, window.innerWidth - win.x - 12);
      const maxH = Math.max(MIN_WIN_H, window.innerHeight - win.y - 12);
      const nextW = Math.max(MIN_WIN_W, Math.min(maxW, origW + (ev.clientX - startX)));
      const nextH = Math.max(MIN_WIN_H, Math.min(maxH, origH + (ev.clientY - startY)));
      onResize(win.convId, Math.round(nextW), Math.round(nextH));
    };

    const stop = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = stop;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  if (windows.length === 0) return null;

  return (
    <>
      {visibleWindows.map((win) => (
        <div
          key={`${win.convId}-${win.pulseNonce}`}
          className={`floating-popout-shell${win.pinned ? ' is-pinned' : ''}`}
          style={{
            transform: `translate3d(${Math.round(win.x)}px, ${Math.round(win.y)}px, 0)`,
            width: `${win.width}px`,
            height: `${win.height}px`,
            zIndex: win.pinned ? 450 + win.zIndex : 300 + win.zIndex
          }}
          onPointerDown={() => onFocus(win.convId)}
        >
          <PopoutChatPane
            convId={win.convId}
            mode="web"
            pinned={win.pinned}
            onTogglePin={() => onTogglePin(win.convId)}
            onMinimize={() => onMinimize(win.convId)}
            onClose={() => onClose(win.convId)}
            onHeaderPointerDown={(e) => startMove(win, e)}
            onStartCall={onStartCall}
          />
          <div
            className="floating-popout-resize"
            title="拖拽缩放窗口大小"
            onPointerDown={(e) => startResize(win, e)}
          />
        </div>
      ))}

      {/* Web 端最小化底部液态玻璃胶囊坞（点击一键还原小窗） */}
      {minimizedWindows.length > 0 ? (
        <div className="popout-minimized-dock" aria-label="已最小化的聊天小窗">
          {minimizedWindows.map((win) => {
            const conv = conversations.find((c) => c.id === win.convId);
            const label = conv ? conv.groupRemark || conv.title : '独立会话';
            const unread = conv?.unreadCount || 0;
            return (
              <div key={win.convId} className="popout-min-pill">
                <button
                  type="button"
                  className="popout-min-pill-main"
                  onClick={() => onRestore(win.convId)}
                  title={`还原「${label}」独立小窗`}
                >
                  <UserAvatar
                    name={label}
                    src={conv?.type === 1 ? conv.peerAvatar : null}
                    isGroup={conv?.type === 2}
                    online={conv?.type === 1 && Boolean(conv.peerOnline)}
                    size="xs"
                  />
                  <span className="popout-min-pill-title">{label}</span>
                  {unread > 0 ? (
                    <Badge variant="count">{unread > 99 ? '99+' : unread}</Badge>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="popout-min-pill-close"
                  aria-label={`关闭 ${label} 小窗`}
                  onClick={() => onClose(win.convId)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
