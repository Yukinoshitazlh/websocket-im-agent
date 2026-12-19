const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit'
]);

export type EditableElement = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

export interface TextContextMenuRequest {
  mode: 'editable' | 'selection';
  x: number;
  y: number;
  editableEl: EditableElement | null;
  readOnly: boolean;
  hasSelection: boolean;
  hasValue: boolean;
  selectedText: string;
  selectionStart: number | null;
  selectionEnd: number | null;
}

export interface ContextMenuGuardOptions {
  onOpenMenu?: (req: TextContextMenuRequest) => void;
  onDismissMenu?: () => void;
}

const installedDocs = new WeakSet<Document>();

function asElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') return null;
  const node = target as Node;
  if (node.nodeType === 1) return node as Element;
  if (node.nodeType === 3) return node.parentElement;
  return null;
}

export function findEditableTarget(target: EventTarget | null): EditableElement | null {
  const el = asElement(target);
  if (!el) return null;
  const editable = el.closest('textarea, input, [contenteditable]');
  if (!editable) return null;

  const tag = editable.tagName.toUpperCase();
  if (tag === 'TEXTAREA') {
    const ta = editable as HTMLTextAreaElement;
    return ta.disabled ? null : ta;
  }
  if (tag === 'INPUT') {
    const input = editable as HTMLInputElement;
    if (input.disabled) return null;
    const type = (input.type || 'text').toLowerCase();
    return NON_TEXT_INPUT_TYPES.has(type) ? null : input;
  }
  const htmlEl = editable as HTMLElement;
  return htmlEl.isContentEditable ? htmlEl : null;
}

function getHitSelectionText(doc: Document, clientX: number, clientY: number): string {
  const win = doc.defaultView;
  const sel = win?.getSelection?.();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return '';
  }
  const text = sel.toString();
  if (!text.trim()) {
    return '';
  }
  const pad = 6;
  for (let i = 0; i < sel.rangeCount; i += 1) {
    const range = sel.getRangeAt(i);
    const rects = range.getClientRects();
    for (let j = 0; j < rects.length; j += 1) {
      const r = rects[j];
      if (
        r.width > 0 &&
        r.height > 0 &&
        clientX >= r.left - pad &&
        clientX <= r.right + pad &&
        clientY >= r.top - pad &&
        clientY <= r.bottom + pad
      ) {
        return text;
      }
    }
  }
  return '';
}

function buildEditableRequest(
  doc: Document,
  editableEl: EditableElement,
  x: number,
  y: number
): TextContextMenuRequest {
  const tag = editableEl.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const field = editableEl as HTMLInputElement | HTMLTextAreaElement;
    const start = typeof field.selectionStart === 'number' ? field.selectionStart : null;
    const end = typeof field.selectionEnd === 'number' ? field.selectionEnd : null;
    const selectedText =
      start !== null && end !== null && end > start ? field.value.slice(start, end) : '';
    return {
      mode: 'editable',
      x,
      y,
      editableEl: field,
      readOnly: Boolean(field.readOnly),
      hasSelection: selectedText.length > 0,
      hasValue: field.value.length > 0,
      selectedText,
      selectionStart: start,
      selectionEnd: end
    };
  }

  const sel = doc.defaultView?.getSelection?.();
  const rawSel = sel && !sel.isCollapsed ? sel.toString() : '';
  const inEditable =
    Boolean(rawSel) &&
    Boolean(sel?.anchorNode && editableEl.contains(sel.anchorNode)) &&
    Boolean(sel?.focusNode && editableEl.contains(sel.focusNode));
  const selectedText = inEditable ? rawSel : '';
  return {
    mode: 'editable',
    x,
    y,
    editableEl,
    readOnly: false,
    hasSelection: selectedText.length > 0,
    hasValue: (editableEl.textContent || '').length > 0,
    selectedText,
    selectionStart: null,
    selectionEnd: null
  };
}

/**
 * 全局右键菜单守卫（彻底替代 WebView2 / 浏览器原生菜单）：
 * - 已由业务 ContextMenu（消息气泡、会话列表等）接管的事件保持原样；
 * - 文本输入框与划选文本区域由液态玻璃自定义编辑菜单接管（剪切 / 复制 / 粘贴 / 全选）；
 * - 其余空白区域静默屏蔽，不弹出任何原生菜单。
 */
export function installContextMenuGuard(
  doc: Document = document,
  options?: ContextMenuGuardOptions
): () => void {
  if (installedDocs.has(doc)) {
    return () => {};
  }
  installedDocs.add(doc);

  const onContextMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) {
      options?.onDismissMenu?.();
      return;
    }

    // 彻底禁止浏览器 / WebView2 原生右键菜单（消除返回、刷新、书写方向、更多工具等）
    e.preventDefault();

    const editable = findEditableTarget(e.target);
    if (editable) {
      options?.onOpenMenu?.(buildEditableRequest(doc, editable, e.clientX, e.clientY));
      return;
    }

    const hitSelection = getHitSelectionText(doc, e.clientX, e.clientY);
    if (hitSelection) {
      options?.onOpenMenu?.({
        mode: 'selection',
        x: e.clientX,
        y: e.clientY,
        editableEl: null,
        readOnly: true,
        hasSelection: true,
        hasValue: true,
        selectedText: hitSelection,
        selectionStart: null,
        selectionEnd: null
      });
      return;
    }

    options?.onDismissMenu?.();
  };

  doc.addEventListener('contextmenu', onContextMenu);
  return () => {
    doc.removeEventListener('contextmenu', onContextMenu);
    installedDocs.delete(doc);
  };
}
