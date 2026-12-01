import type { E2eeKeyInfo } from '../types/im';
import { apiRequest } from './api';

/**
 * 单聊端到端加密（E2EE）模块 —— 100% 复用浏览器/WebView 原生 WebCrypto API：
 * - 密钥协商：ECDH (P-256)
 * - 密钥派生：HKDF-SHA256
 * - 对称加密：AES-256-GCM（每次随机 12 字节 IV）
 * 私钥永不离开本地设备；服务端仅托管公钥 JWK 与指纹。
 */

interface StoredKeyPair {
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
}

export interface E2eeEnvelope {
  v: 1;
  alg: 'ECDH-P256-AES-GCM';
  iv: string;
  ct: string;
  senderPub: JsonWebKey;
  peerPub: JsonWebKey;
}

const KEYPAIR_PREFIX = 'pulseim_e2ee_kp_v1_';
const peerKeyCache = new Map<string, E2eeKeyInfo>();
const derivedAesCache = new Map<string, CryptoKey>();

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

export function isWebCryptoE2eeSupported(): boolean {
  return typeof window !== 'undefined' && Boolean(window.crypto?.subtle);
}

async function getOrCreateLocalKeyPair(userId: string): Promise<StoredKeyPair> {
  const storageKey = `${KEYPAIR_PREFIX}${userId}`;
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredKeyPair;
      if (parsed?.publicJwk?.kty === 'EC' && parsed?.privateJwk?.d) {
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
  localStorage.setItem(storageKey, JSON.stringify(stored));
  return stored;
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

async function deriveAesGcmKey(myPrivateJwk: JsonWebKey, otherPublicJwk: JsonWebKey): Promise<CryptoKey> {
  const cacheKey = `${myPrivateJwk.x || ''}:${otherPublicJwk.x || ''}:${otherPublicJwk.y || ''}`;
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
      salt: new Uint8Array(16),
      info: new TextEncoder().encode('pulseim-e2ee-v1')
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  derivedAesCache.set(cacheKey, aesKey);
  return aesKey;
}

export async function encryptE2eeMessage(
  myUserId: string,
  peerPublicJwkStr: string,
  plaintext: string
): Promise<string> {
  const kp = await getOrCreateLocalKeyPair(myUserId);
  const peerPub = JSON.parse(peerPublicJwkStr) as JsonWebKey;
  const aesKey = await deriveAesGcmKey(kp.privateJwk, peerPub);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    new TextEncoder().encode(plaintext)
  );
  const envelope: E2eeEnvelope = {
    v: 1,
    alg: 'ECDH-P256-AES-GCM',
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(encrypted)),
    senderPub: kp.publicJwk,
    peerPub
  };
  return JSON.stringify(envelope);
}

export async function decryptE2eeMessage(
  myUserId: string,
  senderId: string,
  rawEnvelope: string
): Promise<string> {
  if (!isWebCryptoE2eeSupported()) {
    return '🔒 当前环境不支持 WebCrypto，无法解密端到端消息';
  }
  try {
    const env = JSON.parse(rawEnvelope) as E2eeEnvelope;
    if (!env || env.v !== 1 || !env.iv || !env.ct) {
      return rawEnvelope;
    }
    const kp = await getOrCreateLocalKeyPair(myUserId);
    // 发送者用自己私钥 + peerPub 解密；接收者用自己私钥 + senderPub 解密（ECDH 对称派生同一密钥）
    const otherPub = String(senderId) === String(myUserId) ? env.peerPub : env.senderPub;
    if (!otherPub) {
      return '🔒 缺少对端公钥，无法解密此私密消息';
    }
    const aesKey = await deriveAesGcmKey(kp.privateJwk, otherPub);
    const ivBytes = fromBase64(env.iv);
    const ctBytes = fromBase64(env.ct);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes.buffer as ArrayBuffer },
      aesKey,
      ctBytes.buffer as ArrayBuffer
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return '🔒 该消息由其他设备密钥端到端加密，当前设备无法解密';
  }
}
