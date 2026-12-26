import { focusDesktopWindow, isTauriRuntime } from './runtime';

const MAX_PENDING_DESKTOP_NOTIF_HANDLERS = 32;
const pendingDesktopNotifHandlers = new Map<number, () => void>();
let nextDesktopNotifId = 1;
let desktopActionListenerInit: Promise<void> | null = null;

function allocateDesktopNotificationId(tag?: string): number {
  if (tag) {
    // 确定性正整数 ID：同会话通知可在系统通知中心自动折叠更新，同时精确映射最新点击回调
    let hash = 2166136261;
    for (let i = 0; i < tag.length; i++) {
      hash ^= tag.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return ((hash >>> 0) % 2_000_000_000) + 1;
  }
  nextDesktopNotifId = (nextDesktopNotifId % 2_000_000_000) + 1;
  return nextDesktopNotifId;
}

function registerDesktopNotificationHandler(id: number, onClick: () => void): void {
  if (pendingDesktopNotifHandlers.has(id)) {
    pendingDesktopNotifHandlers.delete(id);
  }
  pendingDesktopNotifHandlers.set(id, onClick);
  while (pendingDesktopNotifHandlers.size > MAX_PENDING_DESKTOP_NOTIF_HANDLERS) {
    const oldest = pendingDesktopNotifHandlers.keys().next().value;
    if (oldest === undefined) break;
    pendingDesktopNotifHandlers.delete(oldest);
  }
}

async function ensureDesktopNotificationActionListener(): Promise<void> {
  if (desktopActionListenerInit) return desktopActionListenerInit;
  desktopActionListenerInit = (async () => {
    try {
      const mod = await import('@tauri-apps/plugin-notification');
      if (typeof mod.onAction === 'function') {
        await mod.onAction((action) => {
          const notifId = Number((action as { notification?: { id?: number } })?.notification?.id);
          const handler = Number.isFinite(notifId) ? pendingDesktopNotifHandlers.get(notifId) : undefined;
          if (Number.isFinite(notifId)) {
            pendingDesktopNotifHandlers.delete(notifId);
          }
          void focusDesktopWindow();
          handler?.();
        });
      }
    } catch {
      desktopActionListenerInit = null;
    }
  })();
  return desktopActionListenerInit;
}

/**
 * 统一系统级桌面通知封装：
 * - Tauri 2 桌面客户端：走原生 OS 通知中心（@tauri-apps/plugin-notification），不依赖 HTTPS 限制，
 *   并透传通知 ID / 分组 tag 与点击聚焦跳转回调；
 * - Web 浏览器环境：走原生 Notification API，点击自动聚焦窗口并执行跳转回调。
 */
export function isDesktopNotificationSupported(): boolean {
  if (isTauriRuntime()) return true;
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getDesktopNotificationPermission(): NotificationPermission | 'unsupported' {
  if (isTauriRuntime()) return 'granted';
  if (!isDesktopNotificationSupported()) return 'unsupported';
  return window.Notification.permission;
}

export async function requestDesktopNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (isTauriRuntime()) {
    try {
      const { isPermissionGranted, requestPermission } = await import('@tauri-apps/plugin-notification');
      if (await isPermissionGranted()) return 'granted';
      const result = await requestPermission();
      return result === 'granted' ? 'granted' : 'denied';
    } catch {
      return 'denied';
    }
  }
  if (!isDesktopNotificationSupported()) return 'unsupported';
  if (window.Notification.permission === 'granted') return 'granted';
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

export function showDesktopNotification(options: {
  title: string;
  body: string;
  tag?: string;
  icon?: string;
  onClick?: () => void;
}) {
  if (isTauriRuntime()) {
    void (async () => {
      try {
        const { isPermissionGranted, requestPermission, sendNotification } = await import(
          '@tauri-apps/plugin-notification'
        );
        let granted = await isPermissionGranted();
        if (!granted) {
          granted = (await requestPermission()) === 'granted';
        }
        if (!granted) return;
        const id = allocateDesktopNotificationId(options.tag);
        if (options.onClick) {
          registerDesktopNotificationHandler(id, options.onClick);
          await ensureDesktopNotificationActionListener();
        }
        sendNotification({
          id,
          title: options.title,
          body: options.body,
          group: options.tag || undefined,
          autoCancel: true
        });
      } catch {
        // ignore native notification error
      }
    })();
    return;
  }

  if (!isDesktopNotificationSupported()) return;
  if (window.Notification.permission !== 'granted') return;
  try {
    const notice = new window.Notification(options.title, {
      body: options.body,
      tag: options.tag,
      icon: options.icon || undefined
    });
    notice.onclick = () => {
      void focusDesktopWindow();
      options.onClick?.();
      notice.close();
    };
    window.setTimeout(() => notice.close(), 6000);
  } catch {
    // 忽略部分浏览器在非 HTTPS 下的通知限制
  }
}
