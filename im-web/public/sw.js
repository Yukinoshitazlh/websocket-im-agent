/* PulseIM Standard Web Push Service Worker (RFC 8291 / VAPID) */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = { title: '脉信 PulseIM', body: '你收到一条新消息', conversationId: '' };
  try {
    payload = { ...payload, ...event.data.json() };
  } catch {
    payload.body = event.data.text() || payload.body;
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      tag: payload.conversationId ? `pulseim-conv-${payload.conversationId}` : 'pulseim-msg',
      data: { conversationId: payload.conversationId || '' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const convId = event.notification?.data?.conversationId || '';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.focus();
          if (convId) {
            client.postMessage({ type: 'OPEN_CONVERSATION', conversationId: convId });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        const targetUrl = convId ? `/?conv=${encodeURIComponent(convId)}` : '/';
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
