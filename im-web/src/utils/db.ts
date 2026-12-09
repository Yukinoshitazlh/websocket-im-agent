import type { ChatMessage, OutboxItem } from '../types/im';

const DB_NAME = 'pulse_im_cache_v2';
const MSG_STORE = 'messages';
const OUTBOX_STORE = 'outbox';
const MAX_IDB_MESSAGES_PER_CONV = 80;

let sharedDbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (sharedDbPromise) {
    return sharedDbPromise;
  }
  sharedDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MSG_STORE)) {
        const store = db.createObjectStore(MSG_STORE, { keyPath: 'cacheKey' });
        store.createIndex('by_conv', 'conversationId', { unique: false });
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const outbox = db.createObjectStore(OUTBOX_STORE, { keyPath: 'clientMsgId' });
        outbox.createIndex('by_user', 'userId', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        sharedDbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        sharedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      sharedDbPromise = null;
      reject(req.error);
    };
  });
  return sharedDbPromise;
}

export async function cacheConversationMessages(
  userId: string,
  conversationId: string,
  messages: ChatMessage[]
): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(MSG_STORE, 'readwrite');
    const store = tx.objectStore(MSG_STORE);
    const valid = messages.filter((m) => m.seq > 0).slice(-MAX_IDB_MESSAGES_PER_CONV);
    const keepKeys = new Set<string>();
    for (const msg of valid) {
      const cacheKey = `${userId}:${conversationId}:${msg.seq}`;
      keepKeys.add(cacheKey);
      store.put({
        ...msg,
        cacheKey
      });
    }
    // 同步清理超出窗口的历史缓存键，避免本地 IndexedDB 随聊天无限膨胀
    const prefix = `${userId}:${conversationId}:`;
    const keysReq = store.index('by_conv').getAllKeys(IDBKeyRange.only(conversationId));
    keysReq.onsuccess = () => {
      for (const key of keysReq.result || []) {
        if (typeof key === 'string' && key.startsWith(prefix) && !keepKeys.has(key)) {
          store.delete(key);
        }
      }
    };
  } catch {
    // 浏览器隐私模式禁用 IndexedDB 时静默降级
  }
}

export async function loadCachedMessages(
  userId: string,
  conversationId: string
): Promise<ChatMessage[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(MSG_STORE, 'readonly');
      const index = tx.objectStore(MSG_STORE).index('by_conv');
      const req = index.getAll(IDBKeyRange.only(conversationId));
      req.onsuccess = () => {
        const prefix = `${userId}:${conversationId}:`;
        const rows = (req.result || [])
          .filter((item: any) => typeof item.cacheKey === 'string' && item.cacheKey.startsWith(prefix))
          .sort((a: ChatMessage, b: ChatMessage) => a.seq - b.seq)
          .slice(-MAX_IDB_MESSAGES_PER_CONV);
        resolve(rows);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function clearCachedMessages(
  userId: string,
  conversationId: string
): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(MSG_STORE, 'readwrite');
      const store = tx.objectStore(MSG_STORE);
      const index = store.index('by_conv');
      const req = index.getAllKeys(IDBKeyRange.only(conversationId));
      req.onsuccess = () => {
        const prefix = `${userId}:${conversationId}:`;
        for (const key of req.result || []) {
          if (typeof key === 'string' && key.startsWith(prefix)) {
            store.delete(key);
          }
        }
        resolve();
      };
      req.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function saveOutboxItem(item: OutboxItem): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
    tx.objectStore(OUTBOX_STORE).put(item);
  } catch {
    // ignore
  }
}

export async function removeOutboxItem(clientMsgId: string): Promise<void> {
  if (!clientMsgId) return;
  try {
    const db = await openDb();
    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
    tx.objectStore(OUTBOX_STORE).delete(clientMsgId);
  } catch {
    // ignore
  }
}

export async function loadUserOutbox(userId: string): Promise<OutboxItem[]> {
  if (!userId) return [];
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(OUTBOX_STORE, 'readonly');
      const index = tx.objectStore(OUTBOX_STORE).index('by_user');
      const req = index.getAll(IDBKeyRange.only(userId));
      req.onsuccess = () => {
        const rows = ((req.result || []) as OutboxItem[]).sort((a, b) => a.createdAt - b.createdAt);
        resolve(rows);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}
