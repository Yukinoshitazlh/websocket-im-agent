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

const installedDocs = new WeakSet<Document>();

function asElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') return null;
  const node = target as Node;
  if (node.nodeType === 1) return node as Element;
  if (node.nodeType === 3) return node.parentElement;
  return null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  const editable = el.closest('textarea, input, [contenteditable]');
  if (!editable) return false;

  const tag = editable.tagName.toUpperCase();
  if (tag === 'TEXTAREA') {
    return !(editable as HTMLTextAreaElement).disabled;
  }
  if (tag === 'INPUT') {
    const input = editable as HTMLInputElement;
    if (input.disabled) return false;
    const type = (input.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return Boolean((editable as HTMLElement).isContentEditable);
}

function isPointInsideSelection(doc: Document, clientX: number, clientY: number): boolean {
  const win = doc.defaultView;
  const sel = win?.getSelection?.();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !sel.toString().trim()) {
    return false;
  }
  const pad = 4;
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
        return true;
      }
    }
  }
  return false;
}

/**
 * 微信 PC 端风格全局右键守卫：
 * - 放行已由业务 ContextMenu（消息气泡、会话列表等）接管的事件；
 * - 放行文本输入框与命中划选文本区域的系统右键（保留剪切 / 复制 / 粘贴）；
 * - 静默屏蔽其余空白区域的浏览器 / WebView2 默认右键菜单（返回 / 刷新 / 另存为 / 打印等）。
 */
export function installContextMenuGuard(doc: Document = document): () => void {
  if (installedDocs.has(doc)) {
    return () => {};
  }
  installedDocs.add(doc);

  const onContextMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    if (isEditableTarget(e.target)) return;
    if (isPointInsideSelection(doc, e.clientX, e.clientY)) return;
    e.preventDefault();
  };

  doc.addEventListener('contextmenu', onContextMenu);
  return () => {
    doc.removeEventListener('contextmenu', onContextMenu);
    installedDocs.delete(doc);
  };
}
