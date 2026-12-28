import type { E2eeKeyInfo } from '../types/im';
import { apiRequest } from './api';
import {
  isTauriRuntime,
  readDesktopSecureSecretStatus,
  SecureSecretError
} from './runtime';

/**
 * 单聊端到端加密（E2EE）模块 —— 基于原生 WebCrypto API：
 * - 密钥协商：ECDH (P-256)
 * - 密钥派生：HKDF-SHA256
 * - 对称加密：AES-256-GCM（随机 12 字节 IV + v2 AAD 绑定会话/发送方/双方公钥，防反射与跨会话重放）
 * - 公钥核验：核对信封公钥与已信任/服务端对端公钥一致（TOFU 固定 + 防服务端篡改伪造）
 * - 失败闭环（Fail-Closed）：非法/非 JSON 的 E2EE_TEXT 绝不静默以明文展示。
 */

interface StoredKeyPair {
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
}

export interface E2eeEnvelope {
  v: 1 | 2;
  alg: 'ECDH-P256-AES-GCM';
  iv: string;
  ct: string;
  senderPub: JsonWebKey;
  peerPub: JsonWebKey;
  convId?: string;
  senderId?: string;
}

const KEYPAIR_PREFIX = 'pulseim_e2ee_kp_v1_';
const PINNED_KEYS_PREFIX = 'pulseim_e2ee_pinned_v1_';
const MAX_PEER_KEY_CACHE = 128;
const MAX_DERIVED_AES_CACHE = 64;
const MAX_PARSED_JWK_CACHE = 64;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const HKDF_ZERO_SALT = new Uint8Array(16);
const HKDF_INFO_V1 = TEXT_ENCODER.encode('pulseim-e2ee-v1');
const HKDF_INFO_V2 = TEXT_ENCODER.encode('pulseim-e2ee-v2');
const peerKeyCache = new Map<string, E2eeKeyInfo>();
const derivedAesCache = new Map<string, CryptoKey>();
const memoryKeyPairCache = new Map<string, StoredKeyPair>();
const inFlightKeyPairPromises = new Map<string, Promise<StoredKeyPair>>();
const pinnedPeerMapCache = new Map<string, { raw: string | null; map: Record<string, string> }>();
const parsedPubJwkCache = new Map<string, { jwk: JsonWebKey; thumb: string }>();
let pinnedStorageListenerBound = false;

function ensurePinnedStorageSyncListener(): void {
  if (pinnedStorageListenerBound) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  pinnedStorageListenerBound = true;
  window.addEventListener('storage', (ev: StorageEvent) => {
    if (!ev || ev.key === null) {
      pinnedPeerMapCache.clear();
      return;
    }
    if (ev.key.startsWith(PINNED_KEYS_PREFIX)) {
      pinnedPeerMapCache.delete(ev.key.slice(PINNED_KEYS_PREFIX.length));
    }
  });
}

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (cache.has(key)) {
    cache.delete(key);
  }
  cache.set(key, value);
  while (cache.size > maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x2000;
  if (bytes.length <= CHUNK) {
    return btoa(String.fromCharCode.apply(null, bytes as unknown as number[]));
  }
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]));
  }
  return btoa(parts.join(''));
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function jwkThumbIdentity(jwk?: JsonWebKey | null): string {
  if (!jwk || jwk.kty !== 'EC' || !jwk.x || !jwk.y) return '';
  return `${jwk.crv || 'P-256'}:${jwk.x}:${jwk.y}`;
}

function getParsedPubJwk(jwkStr: string): { jwk: JsonWebKey; thumb: string } {
  const hit = parsedPubJwkCache.get(jwkStr);
  if (hit) return hit;
  const jwk = JSON.parse(jwkStr) as JsonWebKey;
  const entry = { jwk, thumb: jwkThumbIdentity(jwk) };
  setBoundedCache(parsedPubJwkCache, jwkStr, entry, MAX_PARSED_JWK_CACHE);
  return entry;
}

export function clearE2eeRuntimeCaches(): void {
  peerKeyCache.clear();
  derivedAesCache.clear();
  memoryKeyPairCache.clear();
  inFlightKeyPairPromises.clear();
  pinnedPeerMapCache.clear();
  parsedPubJwkCache.clear();
}

export function isWebCryptoE2eeSupported(): boolean {
  return typeof window !== 'undefined' && Boolean(window.crypto?.subtle);
}

type DesktopKeyPairReadResult =
  | { status: 'found'; keyPair: StoredKeyPair }
  | { status: 'missing' }
  | { status: 'error'; error: SecureSecretError };

async function readDesktopKeyPair(storageKey: string): Promise<DesktopKeyPairReadResult> {
  if (!isTauriRuntime()) return { status: 'missing' };
  const res = await readDesktopSecureSecretStatus(storageKey);
  if (res.status === 'error') {
    return { status: 'error', error: res.error };
  }
  if (res.status === 'missing') {
    return { status: 'missing' };
  }
  try {
    const parsed = JSON.parse(res.value) as StoredKeyPair;
    if (parsed?.publicJwk?.kty === 'EC' && parsed?.privateJwk?.d) {
      return { status: 'found', keyPair: parsed };
    }
    return {
      status: 'error',
      error: new SecureSecretError(
        storageKey,
        '系统密钥链中的端到端私钥数据受损，已中止自动重建以防覆盖原密钥'
      )
    };
  } catch (err) {
    return {
      status: 'error',
      error: new SecureSecretError(
        storageKey,
        '系统密钥链中的端到端私钥解析失败，已中止自动重建以防覆盖原密钥',
        err
      )
    };
  }
}

async function writeDesktopKeyPair(storageKey: string, stored: StoredKeyPair): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('store_secure_secret', { key: storageKey, value: JSON.stringify(stored) });
    return true;
  } catch {
    return false;
  }
}

async function loadOrGenerateKeyPairUnlocked(userId: string): Promise<StoredKeyPair> {
  const cached = memoryKeyPairCache.get(userId);
  if (cached) return cached;

  const storageKey = `${KEYPAIR_PREFIX}${userId}`;
  const desktopRes = await readDesktopKeyPair(storageKey);
  if (desktopRes.status === 'found') {
    memoryKeyPairCache.set(userId, desktopRes.keyPair);
    return desktopRes.keyPair;
  }
  if (desktopRes.status === 'error') {
    // 密钥链读取异常或密钥内容异常时严禁静默重新生成，防止覆盖用户原 ECDH 私钥导致历史密文永久不可解密
    throw desktopRes.error;
  }

  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredKeyPair;
      if (parsed?.publicJwk?.kty === 'EC' && parsed?.privateJwk?.d) {
        memoryKeyPairCache.set(userId, parsed);
        // 桌面端自动迁移历史 localStorage 私钥到系统安全密钥链
        if (await writeDesktopKeyPair(storageKey, parsed)) {
          try {
            localStorage.removeItem(storageKey);
          } catch {
            // ignore
          }
        }
        return parsed;
      }
    }
  } catch {
    // regenerate if corrupted
  }

  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const stored: StoredKeyPair = { publicJwk, privateJwk };

  if (isTauriRuntime()) {
    if (!(await writeDesktopKeyPair(storageKey, stored))) {
      localStorage.setItem(storageKey, JSON.stringify(stored));
    }
  } else {
    localStorage.setItem(storageKey, JSON.stringify(stored));
  }
  memoryKeyPairCache.set(userId, stored);
  return stored;
}

async function getOrCreateLocalKeyPair(userId: string): Promise<StoredKeyPair> {
  const cached = memoryKeyPairCache.get(userId);
  if (cached) return cached;

  const existing = inFlightKeyPairPromises.get(userId);
  if (existing) return existing;

  const task = (async () => {
    // 使用浏览器 Web Locks 跨窗口互斥，杜绝主窗与独立小窗并发生成两套冲突 ECDH 私钥
    const navLocks = typeof navigator !== 'undefined' ? (navigator as unknown as { locks?: LockManager }).locks : undefined;
    if (navLocks && typeof navLocks.request === 'function') {
      return navLocks.request(`pulseim_e2ee_kp_${userId}`, () => loadOrGenerateKeyPairUnlocked(userId));
    }
    return loadOrGenerateKeyPairUnlocked(userId);
  })().finally(() => {
    inFlightKeyPairPromises.delete(userId);
  });

  inFlightKeyPairPromises.set(userId, task);
  return task;
}

function readPinnedPeerMapFromStorage(myUserId: string): {
  raw: string | null;
  map: Record<string, string>;
} {
  try {
    const raw = localStorage.getItem(`${PINNED_KEYS_PREFIX}${myUserId}`);
    if (!raw) {
      return { raw: null, map: {} };
    }
    const parsed = JSON.parse(raw);
    const map: Record<string, string> = {};
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v) {
          map[k] = v;
        }
      }
    }
    return { raw, map };
  } catch {
    return { raw: null, map: {} };
  }
}

function getPinnedPeerMap(myUserId: string): Record<string, string> {
  ensurePinnedStorageSyncListener();
  try {
    const storageKey = `${PINNED_KEYS_PREFIX}${myUserId}`;
    const raw = localStorage.getItem(storageKey);
    const cached = pinnedPeerMapCache.get(myUserId);
    if (cached && cached.raw === raw) {
      return cached.map;
    }
    const fresh = readPinnedPeerMapFromStorage(myUserId);
    setBoundedCache(pinnedPeerMapCache, myUserId, fresh, 4);
    return fresh.map;
  } catch {
    return {};
  }
}

function pinPeerPublicKey(myUserId: string, peerUserId: string, jwk: JsonWebKey, precomputedThumb?: string): void {
  const thumb = precomputedThumb || jwkThumbIdentity(jwk);
  if (!thumb) return;
  ensurePinnedStorageSyncListener();
  try {
    // 写前强制重读磁盘最新映射并合并，防止主窗与独立小窗并发写入发生丢更新覆盖
    const { raw: diskRaw, map: diskMap } = readPinnedPeerMapFromStorage(myUserId);
    if (diskMap[peerUserId]) {
      // 严禁静默覆盖已固定 TOFU 指纹；同步更新本地缓存后直接返回
      setBoundedCache(pinnedPeerMapCache, myUserId, { raw: diskRaw, map: diskMap }, 4);
      return;
    }
    const nextMap: Record<string, string> = { ...diskMap, [peerUserId]: thumb };
    const serialized = JSON.stringify(nextMap);
    localStorage.setItem(`${PINNED_KEYS_PREFIX}${myUserId}`, serialized);
    setBoundedCache(pinnedPeerMapCache, myUserId, { raw: serialized, map: nextMap }, 4);
  } catch {
    // ignore storage quota
  }
}

export async function ensureAndPublishMyE2eeKey(userId: string, token: string): Promise<E2eeKeyInfo | null> {
  if (!isWebCryptoE2eeSupported() || !userId || !token) return null;
  try {
    const kp = await getOrCreateLocalKeyPair(userId);
    const info = await apiRequest<E2eeKeyInfo>('/api/e2ee/keys/me', token, {
      method: 'PUT',
      body: JSON.stringify({
        algorithm: 'ECDH-P256',
        publicKeyJwk: JSON.stringify(kp.publicJwk)
      })
    });
    setBoundedCache(peerKeyCache, userId, info, MAX_PEER_KEY_CACHE);
    return info;
  } catch {
    return null;
  }
}

export async function fetchPeerE2eeKey(
  peerUserId: string,
  token: string,
  forceRefresh = false
): Promise<E2eeKeyInfo | null> {
  if (!peerUserId || !token) return null;
  if (!forceRefresh && peerKeyCache.has(peerUserId)) {
    return peerKeyCache.get(peerUserId) || null;
  }
  try {
    const info = await apiRequest<E2eeKeyInfo | null>(`/api/e2ee/keys/${encodeURIComponent(peerUserId)}`, token);
    if (info) {
      setBoundedCache(peerKeyCache, peerUserId, info, MAX_PEER_KEY_CACHE);
    }
    return info;
  } catch {
    return null;
  }
}

async function deriveAesGcmKey(myPrivateJwk: JsonWebKey, otherPublicJwk: JsonWebKey, version: 1 | 2): Promise<CryptoKey> {
  const cacheKey = `v${version}:${myPrivateJwk.x || ''}:${otherPublicJwk.x || ''}:${otherPublicJwk.y || ''}`;
  const cached = derivedAesCache.get(cacheKey);
  if (cached) return cached;

  const privKey = await crypto.subtle.importKey(
    'jwk',
    myPrivateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const pubKey = await crypto.subtle.importKey(
    'jwk',
    otherPublicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey }, privKey, 256);
  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_ZERO_SALT,
      info: version === 2 ? HKDF_INFO_V2 : HKDF_INFO_V1
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  setBoundedCache(derivedAesCache, cacheKey, aesKey, MAX_DERIVED_AES_CACHE);
  return aesKey;
}

function buildV2Aad(convId: string, senderId: string, senderPub: JsonWebKey, peerPub: JsonWebKey): Uint8Array {
  const aadStr = `v2|${convId}|${senderId}|${jwkThumbIdentity(senderPub)}|${jwkThumbIdentity(peerPub)}`;
  return TEXT_ENCODER.encode(aadStr);
}

export async function encryptE2eeMessage(
  myUserId: string,
  peerPublicJwkStr: string,
  plaintext: string,
  conversationId = ''
): Promise<string> {
  const kp = await getOrCreateLocalKeyPair(myUserId);
  const { jwk: peerPub } = getParsedPubJwk(peerPublicJwkStr);
  const aesKey = await deriveAesGcmKey(kp.privateJwk, peerPub, 2);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = buildV2Aad(conversationId, String(myUserId), kp.publicJwk, peerPub);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad as unknown as BufferSource },
    aesKey,
    TEXT_ENCODER.encode(plaintext)
  );
  const envelope: E2eeEnvelope = {
    v: 2,
    alg: 'ECDH-P256-AES-GCM',
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(encrypted)),
    senderPub: kp.publicJwk,
    peerPub,
    convId: conversationId || undefined,
    senderId: String(myUserId)
  };
  return JSON.stringify(envelope);
}

export async function decryptE2eeMessage(
  myUserId: string,
  senderId: string,
  rawEnvelope: string,
  options?: { conversationId?: string; expectedPeerPubJwk?: string | null }
): Promise<string> {
  if (!isWebCryptoE2eeSupported()) {
    return '🔒 当前环境不支持 WebCrypto，无法解密端到端消息';
  }
  try {
    const env = JSON.parse(rawEnvelope) as E2eeEnvelope;
    if (!env || (env.v !== 1 && env.v !== 2) || !env.iv || !env.ct || !env.senderPub || !env.peerPub) {
      return '🔒 端到端加密信封格式异常（已拦截未加密或被篡改内容）';
    }
    if (env.convId && options?.conversationId && String(env.convId) !== String(options.conversationId)) {
      return '🔒 端到端加密校验失败：消息会话标识不匹配（已拦截跨会话重放）';
    }
    if (env.v === 2 && env.senderId && String(env.senderId) !== String(senderId)) {
      return '⚠️ 端到端加密校验失败：发送方身份与信封声明不一致';
    }
    const kp = await getOrCreateLocalKeyPair(myUserId);
    const isSelfSender = String(senderId) === String(myUserId);
    const otherPub = isSelfSender ? env.peerPub : env.senderPub;
    const otherThumb = jwkThumbIdentity(otherPub);
    if (!otherThumb) {
      return '🔒 缺少合法的对端公钥，无法解密此私密消息';
    }

    // 收到他人发来的密文时：
    // 1. 无条件优先核验本地已固定的 TOFU 信任指纹，严禁服务端下发公钥绕过或静默覆盖；
    // 2. 若存在服务端/缓存对端公钥，再执行交叉核验，且解析失败按 Fail-Closed 拒绝解密；
    // 3. 仅在未固定过该对端指纹且两道校验均通过时写入首次 TOFU 记录。
    if (!isSelfSender) {
      const senderKey = String(senderId);
      const pinned = getPinnedPeerMap(myUserId)[senderKey];
      if (pinned && pinned !== otherThumb) {
        return '⚠️ 端到端加密校验失败：发送方公钥与历史信任指纹不一致（可能存在服务端公钥篡改或对方更换了设备）';
      }

      const expectedStr = options?.expectedPeerPubJwk || peerKeyCache.get(senderKey)?.publicKeyJwk || null;
      if (expectedStr) {
        let expectedThumb = '';
        try {
          expectedThumb = getParsedPubJwk(expectedStr).thumb;
        } catch {
          return '⚠️ 端到端加密校验失败：对端已注册公钥格式异常（已拦截解密）';
        }
        if (!expectedThumb) {
          return '⚠️ 端到端加密校验失败：对端已注册公钥缺少有效坐标（已拦截解密）';
        }
        if (expectedThumb !== otherThumb) {
          return '⚠️ 端到端加密校验失败：发送方公钥与已注册公钥不匹配（可能被篡改或对方更换了设备）';
        }
      }

      if (!pinned) {
        pinPeerPublicKey(myUserId, senderKey, otherPub, otherThumb);
      }
    }

    const aesKey = await deriveAesGcmKey(kp.privateJwk, otherPub, env.v);
    const ivBytes = fromBase64(env.iv);
    const ctBytes = fromBase64(env.ct);
    const decryptParams: AesGcmParams =
      env.v === 2
        ? {
            name: 'AES-GCM',
            iv: ivBytes.buffer as ArrayBuffer,
            additionalData: buildV2Aad(
              options?.conversationId || env.convId || '',
              String(senderId),
              env.senderPub,
              env.peerPub
            ) as unknown as BufferSource
          }
        : {
            name: 'AES-GCM',
            iv: ivBytes.buffer as ArrayBuffer
          };

    const plainBuf = await crypto.subtle.decrypt(decryptParams, aesKey, ctBytes.buffer as ArrayBuffer);
    return TEXT_DECODER.decode(plainBuf);
  } catch (err) {
    if (err instanceof SecureSecretError) {
      return '🔒 系统安全密钥链暂时不可用，无法读取本机端到端私钥（请解锁系统凭据库后重试）';
    }
    return '🔒 该消息由其他设备密钥端到端加密，或校验未通过，当前设备无法解密';
  }
}
