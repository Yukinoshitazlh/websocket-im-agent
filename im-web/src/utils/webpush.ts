import { apiRequest } from './api';
import { isTauriRuntime } from './runtime';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * 注册标准 Service Worker + Web Push (VAPID) 离线推送订阅（仅浏览器 HTTPS / localhost 生效；桌面端由系统托盘常驻负责）
 */
export async function syncWebPushSubscription(token: string, deviceId: string): Promise<boolean> {
  if (isTauriRuntime() || typeof window === 'undefined' || !token) return false;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;

  try {
    const cfg = await apiRequest<{ enabled: boolean; publicKey: string }>('/api/push/vapid-public-key', '');
    if (!cfg?.enabled || !cfg.publicKey) {
      return false;
    }

    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.publicKey).buffer as ArrayBuffer
      });
    }

    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return false;
    }
    await apiRequest<void>('/api/push/subscribe', token, {
      method: 'POST',
      body: JSON.stringify({
        endpoint: json.endpoint,
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
        deviceId
      })
    });
    return true;
  } catch {
    return false;
  }
}
