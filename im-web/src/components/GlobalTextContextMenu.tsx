import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ClipboardPaste, Copy, Scissors, TextSelect } from 'lucide-react';
import { useChatStore } from '../stores/chat';
import {
  installContextMenuGuard,
  type EditableElement,
  type TextContextMenuRequest
} from '../utils/contextMenuGuard';

const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';
const SUPPORTS_POPOVER =
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

function isInputOrTextarea(el: EditableElement | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA';
}

async function writeTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

function replaceTextInInput(
  field: HTMLInputElement | HTMLTextAreaElement,
  replacement: string,
  fallbackStart: number | null,
  fallbackEnd: number | null
) {
  field.focus();
  const start =
    typeof field.selectionStart === 'number'
      ? field.selectionStart
      : fallbackStart ?? field.value.length;
  const end =
    typeof field.selectionEnd === 'number'
      ? field.selectionEnd
      : fallbackEnd ?? start;

  try {
    field.setSelectionRange(start, end);
  } catch {
    // Some input types (e.g. email/number) do not support setSelectionRange
  }

  // 优先走 execCommand('insertText')，天然触发 React 受控 onChange 并保留原生 Ctrl+Z 撤销栈
  let inserted = false;
  try {
    inserted = document.execCommand('insertText', false, replacement);
  } catch {
    inserted = false;
  }
  if (inserted) return;

  // 兜底：通过原生 value setter 写入并派发 input 事件，确保 React 受控状态同步
  const nextVal = field.value.slice(0, start) + replacement + field.value.slice(end);
  const proto =
    field.tagName.toUpperCase() === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(field, nextVal);
  } else {
    field.value = nextVal;
  }
  const caret = start + replacement.length;
  try {
    field.setSelectionRange(caret, caret);
  } catch {
    // ignore
  }
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function dispatchClipboardImagesIfAny(target: EditableElement, files: File[]): boolean {
  if (files.length === 0 || typeof DataTransfer === 'undefined' || typeof ClipboardEvent === 'undefined') {
    return false;
  }
  try {
    const dt = new DataTransfer();
    for (const file of files) {
      dt.items.add(file);
    }
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true
    });
    target.dispatchEvent(evt);
    return evt.defaultPrevented;
  } catch {
    return false;
  }
}

export function GlobalTextContextMenu() {
  const pushToast = useChatStore((s) => s.pushToast);
  const [menu, setMenu] = useState<TextContextMenuRequest | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });
  const menuRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback(() => {
    setMenu(null);
  }, []);

  useEffect(() => {
    return installContextMenuGuard(document, {
      onOpenMenu: (req) => {
        setMenu(req);
      },
      onDismissMenu: () => {
        setMenu(null);
      }
    });
  }, []);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;

    if (SUPPORTS_POPOVER && typeof el.showPopover === 'function') {
      try {
        if (!el.matches(':popover-open')) {
          el.showPopover();
        }
      } catch {
        // Fallback cleanly to fixed z-index layering when Popover API rejects promotion
      }
    }

    const rect = el.getBoundingClientRect();
    const margin = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = menu.x;
    let top = menu.y;

    if (left + rect.width + margin > vw) {
      left = Math.max(margin, menu.x - rect.width);
    }
    if (top + rect.height + margin > vh) {
      top = Math.max(margin, menu.y - rect.height);
    }
    left = Math.max(margin, Math.min(left, vw - rect.width - margin));
    top = Math.max(margin, Math.min(top, vh - rect.height - margin));

    setCoords({ left, top });

    return () => {
      if (SUPPORTS_POPOVER && typeof el.hidePopover === 'function') {
        try {
          if (el.matches(':popover-open')) {
            el.hidePopover();
          }
        } catch {
          // ignore
        }
      }
    };
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      setMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(null);
      }
    };
    const handleDismiss = () => setMenu(null);

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleDismiss);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleDismiss);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
    };
  }, [menu]);

  const handleCopy = async () => {
    if (!menu) return;
    const text = menu.selectedText;
    closeMenu();
    if (!text) return;
    await writeTextToClipboard(text);
  };

  const handleCut = async () => {
    if (!menu || menu.mode !== 'editable' || menu.readOnly || !menu.editableEl || !menu.hasSelection) {
      return;
    }
    const { editableEl, selectedText, selectionStart, selectionEnd } = menu;
    closeMenu();
    await writeTextToClipboard(selectedText);
    if (isInputOrTextarea(editableEl)) {
      replaceTextInInput(editableEl, '', selectionStart, selectionEnd);
    } else {
      editableEl.focus();
      try {
        document.execCommand('delete');
      } catch {
        // ignore
      }
    }
  };

  const handlePaste = async () => {
    if (!menu || menu.mode !== 'editable' || menu.readOnly || !menu.editableEl) {
      return;
    }
    const { editableEl, selectionStart, selectionEnd } = menu;
    closeMenu();

    // 1. 优先尝试读取剪贴板中的截图/图片，兼容聊天输入框粘贴图片发送
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        const imageFiles: File[] = [];
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const ext = imgType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
            imageFiles.push(new File([blob], `pasted-${Date.now()}.${ext}`, { type: imgType }));
          }
        }
        if (imageFiles.length > 0 && dispatchClipboardImagesIfAny(editableEl, imageFiles)) {
          return;
        }
      }
    } catch {
      // 无图片或权限受限，继续尝试读取纯文本
    }

    // 2. 读取纯文本并插入到输入框光标/选区
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) {
          if (isInputOrTextarea(editableEl)) {
            replaceTextInInput(editableEl, text, selectionStart, selectionEnd);
          } else {
            editableEl.focus();
            document.execCommand('insertText', false, text);
          }
        }
        return;
      }
    } catch {
      // 降级尝试 execCommand('paste')
    }

    editableEl.focus();
    try {
      const ok = document.execCommand('paste');
      if (!ok) {
        pushToast(`当前环境限制右键读取剪贴板，请按 ${MOD_KEY}V 粘贴`, 'info');
      }
    } catch {
      pushToast(`当前环境限制右键读取剪贴板，请按 ${MOD_KEY}V 粘贴`, 'info');
    }
  };

  const handleSelectAll = () => {
    if (!menu || menu.mode !== 'editable' || !menu.editableEl) return;
    const { editableEl } = menu;
    closeMenu();
    editableEl.focus();
    if (isInputOrTextarea(editableEl)) {
      editableEl.select();
    } else {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(editableEl);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  };

  if (!menu) return null;

  return (
    <div
      ref={menuRef}
      popover={SUPPORTS_POPOVER ? 'manual' : undefined}
      role="menu"
      aria-label={menu.mode === 'editable' ? '文本编辑菜单' : '选中文本菜单'}
      className="global-text-ctx-menu"
      style={{ left: coords.left, top: coords.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.mode === 'editable' ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="global-text-ctx-item"
            disabled={!menu.hasSelection || menu.readOnly}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCut()}
          >
            <span className="global-text-ctx-label">
              <Scissors size={14} />
              <span>剪切</span>
            </span>
            <span className="global-text-ctx-kbd">{MOD_KEY}X</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="global-text-ctx-item"
            disabled={!menu.hasSelection}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCopy()}
          >
            <span className="global-text-ctx-label">
              <Copy size={14} />
              <span>复制</span>
            </span>
            <span className="global-text-ctx-kbd">{MOD_KEY}C</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="global-text-ctx-item"
            disabled={menu.readOnly}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handlePaste()}
          >
            <span className="global-text-ctx-label">
              <ClipboardPaste size={14} />
              <span>粘贴</span>
            </span>
            <span className="global-text-ctx-kbd">{MOD_KEY}V</span>
          </button>

          <div className="global-text-ctx-sep" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="global-text-ctx-item"
            disabled={!menu.hasValue}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleSelectAll}
          >
            <span className="global-text-ctx-label">
              <TextSelect size={14} />
              <span>全选</span>
            </span>
            <span className="global-text-ctx-kbd">{MOD_KEY}A</span>
          </button>
        </>
      ) : (
        <button
          type="button"
          role="menuitem"
          className="global-text-ctx-item"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void handleCopy()}
        >
          <span className="global-text-ctx-label">
            <Copy size={14} />
            <span>复制</span>
          </span>
          <span className="global-text-ctx-kbd">{MOD_KEY}C</span>
        </button>
      )}
    </div>
  );
}
