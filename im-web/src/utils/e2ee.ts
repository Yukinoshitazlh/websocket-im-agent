import type { E2eeKeyInfo } from '../types/im';
import { apiRequest } from './api';
import { isTauriRuntime } from './runtime';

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
const peerKeyCache = new Map<string, E2eeKeyInfo>();
const derivedAesCache = new Map<string, CryptoKey>();
const memoryKeyPairCache = new Map<string, StoredKeyPair>();

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function jwkThumbIdentity(jwk?: JsonWebKey | null): string {
  if (!jwk || jwk.kty !== 'EC' || !jwk.x || !jwk.y) return '';
  return `${jwk.crv || 'P-256'}:${jwk.x}:${jwk.y}`;
}

export function clearE2eeRuntimeCaches(): void {
  peerKeyCache.clear();
  derivedAesCache.clear();
  memoryKeyPairCache.clear();
}

export function isWebCryptoE2eeSupported(): boolean {
  return typeof window !== 'undefined' && Boolean(window.crypto?.subtle);
}

async function readDesktopKeyPair(storageKey: string): Promise<StoredKeyPair | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = await invoke<string | null>('read_secure_secret', { key: storageKey });
    if (raw) {
      const parsed = JSON.parse(raw) as StoredKeyPair;
      if (parsed?.publicJwk?.kty === 'EC' && parsed?.privateJwk?.d) {
        return parsed;
      }
    }
  } catch {
    // fallback below
  }
  return null;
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

async function getOrCreateLocalKeyPair(userId: string): Promise<StoredKeyPair> {
  const cached = memoryKeyPairCache.get(userId);
  if (cached) return cached;

  const storageKey = `${KEYPAIR_PREFIX}${userId}`;
  const desktopStored = await readDesktopKeyPair(storageKey);
  if (desktopStored) {
    memoryKeyPairCache.set(userId, desktopStored);
    return desktopStored;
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
  memoryKeyPairCache.set(userId, stored);

  if (!(await writeDesktopKeyPair(storageKey, stored))) {
    localStorage.setItem(storageKey, JSON.stringify(stored));
  }
  return stored;
}

function getPinnedPeerMap(myUserId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(`${PINNED_KEYS_PREFIX}${myUserId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function pinPeerPublicKey(myUserId: string, peerUserId: string, jwk: JsonWebKey): void {
  const thumb = jwkThumbIdentity(jwk);
  if (!thumb) return;
  try {
    const map = getPinnedPeerMap(myUserId);
    if (map[peerUserId] === thumb) return;
    map[peerUserId] = thumb;
    localStorage.setItem(`${PINNED_KEYS_PREFIX}${myUserId}`, JSON.stringify(map));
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
    peerKeyCache.set(userId, info);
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
      peerKeyCache.set(peerUserId, info);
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
  const infoText = version === 2 ? 'pulseim-e2ee-v2' : 'pulseim-e2ee-v1';
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(16),
      info: new TextEncoder().encode(infoText)
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  derivedAesCache.set(cacheKey, aesKey);
  return aesKey;
}

function buildV2Aad(convId: string, senderId: string, senderPub: JsonWebKey, peerPub: JsonWebKey): Uint8Array {
  const aadStr = `v2|${convId}|${senderId}|${jwkThumbIdentity(senderPub)}|${jwkThumbIdentity(peerPub)}`;
  return new TextEncoder().encode(aadStr);
}

export async function encryptE2eeMessage(
  myUserId: string,
  peerPublicJwkStr: string,
  plaintext: string,
  conversationId = ''
): Promise<string> {
  const kp = await getOrCreateLocalKeyPair(myUserId);
  const peerPub = JSON.parse(peerPublicJwkStr) as JsonWebKey;
  const aesKey = await deriveAesGcmKey(kp.privateJwk, peerPub, 2);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = buildV2Aad(conversationId, String(myUserId), kp.publicJwk, peerPub);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad as unknown as BufferSource },
    aesKey,
    new TextEncoder().encode(plaintext)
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
    const kp = await getOrCreateLocalKeyPair(myUserId);
    const isSelfSender = String(senderId) === String(myUserId);
    const otherPub = isSelfSender ? env.peerPub : env.senderPub;
    const otherThumb = jwkThumbIdentity(otherPub);
    if (!otherThumb) {
      return '🔒 缺少合法的对端公钥，无法解密此私密消息';
    }

    // 收到他人发来的密文时，核验信封 senderPub 必须匹配已知对端公钥或本地 TOFU 固定公钥，防止恶意服务端替换公钥伪造消息
    if (!isSelfSender) {
      const expectedStr = options?.expectedPeerPubJwk || peerKeyCache.get(String(senderId))?.publicKeyJwk || null;
      if (expectedStr) {
        try {
          const expectedThumb = jwkThumbIdentity(JSON.parse(expectedStr) as JsonWebKey);
          if (expectedThumb && expectedThumb !== otherThumb) {
            return '⚠️ 端到端加密校验失败：发送方公钥与已注册公钥不匹配（可能被篡改或对方更换了设备）';
          }
          pinPeerPublicKey(myUserId, String(senderId), otherPub);
        } catch {
          // ignore parse error on cached key
        }
      } else {
        const pinned = getPinnedPeerMap(myUserId)[String(senderId)];
        if (pinned && pinned !== otherThumb) {
          return '⚠️ 端到端加密校验失败：发送方公钥与历史信任指纹不一致';
        }
        pinPeerPublicKey(myUserId, String(senderId), otherPub);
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
    return new TextDecoder().decode(plainBuf);
  } catch {
    return '🔒 该消息由其他设备密钥端到端加密，或校验未通过，当前设备无法解密';
  }
}
