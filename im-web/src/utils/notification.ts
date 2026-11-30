import { focusDesktopWindow, isTauriRuntime } from './runtime';

/**
 * 统一系统级桌面通知封装：
 * - Tauri 2 桌面客户端：走原生 OS 通知中心（@tauri-apps/plugin-notification），不依赖 HTTPS 限制；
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
        sendNotification({
          title: options.title,
          body: options.body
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
