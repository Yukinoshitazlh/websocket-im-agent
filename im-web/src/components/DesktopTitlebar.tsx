import { useEffect, useState } from 'react';
import { Minus, Search, Square, X } from 'lucide-react';
import {
  closeDesktopWindow,
  getDesktopAppVersion,
  isTauriRuntime,
  minimizeDesktopWindow,
  toggleMaximizeDesktopWindow
} from '../utils/runtime';

interface DesktopTitlebarProps {
  loggedIn: boolean;
  onOpenGlobalSearch: () => void;
}

export function DesktopTitlebar({ loggedIn, onOpenGlobalSearch }: DesktopTitlebarProps) {
  const [version, setVersion] = useState('4.0.0');

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void getDesktopAppVersion().then((v) => {
      if (v) setVersion(v);
    });
  }, []);

  if (!isTauriRuntime()) return null;

  return (
    <header
      className="desktop-titlebar"
      data-tauri-drag-region
      onDoubleClick={() => {
        void toggleMaximizeDesktopWindow();
      }}
    >
      <div className="dt-brand" data-tauri-drag-region>
        <svg width="16" height="16" viewBox="0 0 512 512" fill="none" aria-hidden="true">
          <path
            d="M156 112H356A72 72 0 0 1 428 184V290A72 72 0 0 1 356 362H224L148 420V362A56 56 0 0 1 84 306V184A72 72 0 0 1 156 112Z"
            stroke="currentColor"
            strokeWidth="36"
            strokeLinejoin="round"
          />
          <path
            d="M138 238H196L222 192L254 294L286 168L310 238H374"
            stroke="currentColor"
            strokeWidth="34"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="dt-title" data-tauri-drag-region>
          脉信 PulseIM
        </span>
        <span className="dt-ver">v{version}</span>
      </div>

      {loggedIn ? (
        <button
          type="button"
          className="dt-search-pill"
          onClick={onOpenGlobalSearch}
          title="全局搜索联系人、会话、聊天记录与文件 (Ctrl+K)"
        >
          <Search size={12} />
          <span>全局搜索消息、联系人与文件...</span>
          <kbd>Ctrl K</kbd>
        </button>
      ) : (
        <div className="dt-spacer" data-tauri-drag-region />
      )}

      <div className="dt-win-controls">
        <button
          type="button"
          className="dt-win-btn"
          aria-label="最小化窗口"
          title="最小化"
          onClick={() => void minimizeDesktopWindow()}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className="dt-win-btn"
          aria-label="最大化或还原窗口"
          title="最大化 / 还原"
          onClick={() => void toggleMaximizeDesktopWindow()}
        >
          <Square size={11} />
        </button>
        <button
          type="button"
          className="dt-win-btn close"
          aria-label="最小化到系统托盘"
          title="关闭到系统托盘"
          onClick={() => void closeDesktopWindow()}
        >
          <X size={14} />
        </button>
      </div>
    </header>
  );
}
