import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import {
  closeDesktopWindow,
  isTauriRuntime,
  listenDesktopWindowMaximized,
  minimizeDesktopWindow,
  toggleMaximizeDesktopWindow
} from '../utils/runtime';

interface WindowControlsProps {
  className?: string;
}

/**
 * 方案 C（冰川液态）内嵌式圆形磨砂玻璃窗口控制按钮（最小化 / 最大化还原 / 关闭到托盘）。
 * 仅在 Tauri 桌面端渲染；自动跟随窗口最大化状态切换图标。
 */
export function WindowControls({ className = '' }: WindowControlsProps) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listenDesktopWindowMaximized((next) => {
      if (active) setMaximized(next);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  if (!isTauriRuntime()) return null;

  return (
    <div
      className={`sc-win-controls${className ? ` ${className}` : ''}`}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="sc-win-btn"
        aria-label="最小化窗口"
        title="最小化"
        onClick={() => void minimizeDesktopWindow()}
      >
        <Minus size={14} strokeWidth={2} />
      </button>
      <button
        type="button"
        className="sc-win-btn"
        aria-label={maximized ? '还原窗口' : '最大化窗口'}
        title={maximized ? '向下还原' : '最大化'}
        onClick={() => void toggleMaximizeDesktopWindow()}
      >
        {maximized ? <Copy size={11} strokeWidth={2} /> : <Square size={11} strokeWidth={2} />}
      </button>
      <button
        type="button"
        className="sc-win-btn is-close"
        aria-label="最小化到系统托盘"
        title="关闭到系统托盘"
        onClick={() => void closeDesktopWindow()}
      >
        <X size={14} strokeWidth={2} />
      </button>
    </div>
  );
}
