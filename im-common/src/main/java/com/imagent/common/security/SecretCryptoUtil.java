package com.imagent.common.security;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.ConcurrentHashMap;
import java.util.logging.Logger;

/**
 * 敏感配置与消息静态加密工具（AES-256-GCM 随机 12 字节 IV + 128-bit 认证标签 + HKDF 域分离 + HMAC-SHA256 签名），
 * 用于加密存储用户自带 LLM API Key（BYOK）、服务端消息静态落盘加密与附件短期防盗链签名。
 * <p>
 * 性能与内存优化（零安全性妥协）：
 * - 对确定性 HKDF/SHA-256 派生子密钥做有界缓存（上限 64 条 + 单槽位零分配快路径），避免每次加解密重复执行两次 HMAC；
 * - 复用线程局部 Cipher / Mac / MessageDigest 实例，消除 JCA Provider 查找与锁竞争；
 * - 加密阶段单缓冲区直出（IV + Ciphertext + Tag），避免 ByteBuffer 与二次数组拷贝。
 */
public final class SecretCryptoUtil {

    private static final Logger LOG = Logger.getLogger(SecretCryptoUtil.class.getName());

    /** 新版静态加密前缀（HKDF 域分离 + 可选 AAD + 永不跳过用户输入前缀） */
    public static final String AT_REST_PREFIX = "ENC2:";
    /** 兼容历史 v4.0/v4.1 静态密文解密的前缀（仅用于读取兼容，不再新签） */
    public static final String LEGACY_AT_REST_PREFIX = "ENC1:";
    /** BYOK API Key 域分离加密前缀 */
    public static final String BYOK_PREFIX = "BYOK2:";

    private static final String PURPOSE_MSG_AT_REST = "pulseim-msg-at-rest-v2";
    private static final String PURPOSE_BYOK_API_KEY = "pulseim-byok-api-key-v2";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String HMAC_SHA256 = "HmacSHA256";
    private static final int IV_LENGTH = 12;
    private static final int TAG_BITS = 128;
    private static final int MIN_CIPHER_BYTES = IV_LENGTH + (TAG_BITS / 8);
    private static final int MAX_CACHED_KEYS = 64;

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder B64_ENCODER = Base64.getEncoder();
    private static final Base64.Decoder B64_DECODER = Base64.getDecoder();
    private static final SecretKeySpec HKDF_SALT_KEY =
            new SecretKeySpec("pulseim-hkdf-salt-v2".getBytes(StandardCharsets.UTF_8), HMAC_SHA256);
    private static final byte[] HEX_DIGITS = "0123456789abcdef".getBytes(StandardCharsets.US_ASCII);

    private record KeyCacheEntry(String secret, String purpose, SecretKeySpec key) {
    }

    private static volatile KeyCacheEntry lastMsgAtRestKey;
    private static volatile KeyCacheEntry lastByokKey;
    private static volatile KeyCacheEntry lastRawAesKey;
    private static volatile KeyCacheEntry lastHmacKey;
    private static final ConcurrentHashMap<String, SecretKeySpec> PURPOSE_KEY_CACHE = new ConcurrentHashMap<>(8);

    private static final ThreadLocal<Cipher> AES_GCM_CIPHER = ThreadLocal.withInitial(() -> {
        try {
            return Cipher.getInstance(TRANSFORMATION);
        } catch (Exception e) {
            throw new IllegalStateException("初始化 AES-GCM Cipher 失败", e);
        }
    });

    private static final ThreadLocal<Mac> HMAC_SHA256_MAC = ThreadLocal.withInitial(() -> {
        try {
            return Mac.getInstance(HMAC_SHA256);
        } catch (Exception e) {
            throw new IllegalStateException("初始化 HmacSHA256 Mac 失败", e);
        }
    });

    private static final ThreadLocal<MessageDigest> SHA256_DIGEST = ThreadLocal.withInitial(() -> {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (Exception e) {
            throw new IllegalStateException("初始化 SHA-256 MessageDigest 失败", e);
        }
    });

    private static final ThreadLocal<byte[]> IV_SCRATCH = ThreadLocal.withInitial(() -> new byte[IV_LENGTH]);
    private static final ThreadLocal<byte[]> HASH32_SCRATCH = ThreadLocal.withInitial(() -> new byte[32]);

    private SecretCryptoUtil() {
    }

    public static String encrypt(String plaintext, String masterSecret) {
        if (plaintext == null || plaintext.isEmpty()) {
            return "";
        }
        try {
            return aesGcmEncrypt(plaintext, deriveAes256Key(masterSecret), null);
        } catch (Exception e) {
            throw new IllegalStateException("敏感密钥加密失败", e);
        }
    }

    public static String decrypt(String encoded, String masterSecret) {
        if (encoded == null || encoded.isBlank()) {
            return "";
        }
        try {
            return aesGcmDecrypt(encoded, deriveAes256Key(masterSecret), null);
        } catch (Exception e) {
            throw new IllegalStateException("敏感密钥解密失败", e);
        }
    }

    /**
     * 域分离 + AAD 认证加密（HKDF-SHA256 派生用途子密钥，防止跨表/跨会话密文移植与解密预言机）
     */
    public static String encryptWithPurpose(String plaintext, String masterSecret, String purpose, String aad) {
        if (plaintext == null || plaintext.isEmpty()) {
            return "";
        }
        try {
            return aesGcmEncrypt(plaintext, derivePurposeKey(masterSecret, purpose), aad);
        } catch (Exception e) {
            throw new IllegalStateException("域分离加密失败", e);
        }
    }

    public static String decryptWithPurpose(String encoded, String masterSecret, String purpose, String aad) {
        if (encoded == null || encoded.isBlank()) {
            return "";
        }
        try {
            return aesGcmDecrypt(encoded, derivePurposeKey(masterSecret, purpose), aad);
        } catch (Exception e) {
            throw new IllegalStateException("域分离解密失败", e);
        }
    }

    private static String aesGcmEncrypt(String plaintext, SecretKeySpec key, String aad) throws Exception {
        byte[] plainBytes = plaintext.getBytes(StandardCharsets.UTF_8);
        byte[] iv = IV_SCRATCH.get();
        RANDOM.nextBytes(iv);
        Cipher cipher = AES_GCM_CIPHER.get();
        try {
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            if (aad != null && !aad.isEmpty()) {
                cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            }
            int outLen = cipher.getOutputSize(plainBytes.length);
            byte[] combined = new byte[IV_LENGTH + outLen];
            System.arraycopy(iv, 0, combined, 0, IV_LENGTH);
            int written = cipher.doFinal(plainBytes, 0, plainBytes.length, combined, IV_LENGTH);
            if (written != outLen) {
                combined = Arrays.copyOf(combined, IV_LENGTH + written);
            }
            return B64_ENCODER.encodeToString(combined);
        } catch (Exception e) {
            AES_GCM_CIPHER.remove();
            throw e;
        }
    }

    private static String aesGcmDecrypt(String encoded, SecretKeySpec key, String aad) throws Exception {
        byte[] combined = B64_DECODER.decode(encoded.trim());
        if (combined.length < MIN_CIPHER_BYTES) {
            throw new IllegalArgumentException("密文格式不合法");
        }
        Cipher cipher = AES_GCM_CIPHER.get();
        try {
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, combined, 0, IV_LENGTH));
            if (aad != null && !aad.isEmpty()) {
                cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            }
            byte[] plain = cipher.doFinal(combined, IV_LENGTH, combined.length - IV_LENGTH);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (Exception e) {
            AES_GCM_CIPHER.remove();
            throw e;
        }
    }

    /**
     * 加密用户自带 LLM API Key（BYOK）：独立 HKDF 用途子密钥 + userId AAD 绑定
     */
    public static String encryptByok(String apiKey, String masterSecret, Long userId) {
        if (apiKey == null || apiKey.isEmpty()) {
            return "";
        }
        String aad = userId == null ? "byok" : "byok:" + userId;
        return BYOK_PREFIX + encryptWithPurpose(apiKey, masterSecret, PURPOSE_BYOK_API_KEY, aad);
    }

    /**
     * 解密用户 BYOK API Key（支持 BYOK2: 新格式，同时透明兼容历史旧格式）
     */
    public static String decryptByok(String stored, String masterSecret, Long userId) {
        if (stored == null || stored.isBlank()) {
            return "";
        }
        String trimmed = stored.trim();
        if (trimmed.startsWith(BYOK_PREFIX)) {
            String aad = userId == null ? "byok" : "byok:" + userId;
            return decryptWithPurpose(trimmed.substring(BYOK_PREFIX.length()), masterSecret, PURPOSE_BYOK_API_KEY, aad);
        }
        return decrypt(trimmed, masterSecret);
    }

    /**
     * 服务端消息静态落盘加密（无条件加密，绝不跳过用户输入的 ENC1:/ENC2: 前缀）
     */
    public static String encryptAtRest(String plaintext, String masterSecret) {
        return encryptAtRest(plaintext, masterSecret, null);
    }

    public static String encryptAtRest(String plaintext, String masterSecret, String aad) {
        if (plaintext == null || plaintext.isEmpty()) {
            return "";
        }
        return AT_REST_PREFIX + encryptWithPurpose(plaintext, masterSecret, PURPOSE_MSG_AT_REST, aad);
    }

    /**
     * 透明解密静态落盘消息：支持 ENC2:（HKDF + 可选 AAD）与历史 ENC1: 密文，解密异常告警并返回安全占位
     */
    public static String decryptAtRest(String stored, String masterSecret) {
        return decryptAtRest(stored, masterSecret, null);
    }

    public static String decryptAtRest(String stored, String masterSecret, String aad) {
        if (stored == null || stored.isEmpty()) {
            return "";
        }
        if (stored.startsWith(AT_REST_PREFIX)) {
            String body = stored.substring(AT_REST_PREFIX.length());
            try {
                return decryptWithPurpose(body, masterSecret, PURPOSE_MSG_AT_REST, aad);
            } catch (Exception e) {
                if (aad != null && !aad.isEmpty()) {
                    try {
                        return decryptWithPurpose(body, masterSecret, PURPOSE_MSG_AT_REST, null);
                    } catch (Exception ignored) {
                        // fall through to warning
                    }
                }
                LOG.warning("静态加密消息 ENC2 解密失败，请检查 IM_MSG_ENC_KEY 配置或 AAD 一致性");
                return stored;
            }
        }
        if (stored.startsWith(LEGACY_AT_REST_PREFIX)) {
            try {
                return decrypt(stored.substring(LEGACY_AT_REST_PREFIX.length()), masterSecret);
            } catch (Exception e) {
                LOG.warning("历史静态加密消息 ENC1 解密失败，请检查密钥配置");
                return stored;
            }
        }
        return stored;
    }

    public static String sha256Hex(String raw) {
        try {
            MessageDigest md = SHA256_DIGEST.get();
            md.reset();
            md.update((raw == null ? "" : raw).getBytes(StandardCharsets.UTF_8));
            byte[] out = HASH32_SCRATCH.get();
            md.digest(out, 0, 32);
            return formatHex32(out);
        } catch (Exception e) {
            SHA256_DIGEST.remove();
            throw new IllegalStateException("SHA-256 计算失败", e);
        }
    }

    public static String hmacSha256Hex(String data, String secret) {
        if (secret == null || secret.isBlank()) {
            throw new IllegalArgumentException("HMAC 签名密钥不能为空");
        }
        try {
            Mac mac = HMAC_SHA256_MAC.get();
            mac.init(getOrCreateHmacKey(secret));
            mac.update((data == null ? "" : data).getBytes(StandardCharsets.UTF_8));
            byte[] out = HASH32_SCRATCH.get();
            mac.doFinal(out, 0);
            return formatHex32(out);
        } catch (Exception e) {
            HMAC_SHA256_MAC.remove();
            throw new IllegalStateException("HMAC-SHA256 签名失败", e);
        }
    }

    public static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) {
            return false;
        }
        return MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }

    public static String maskApiKey(String apiKey) {
        if (apiKey == null || apiKey.isBlank()) {
            return "";
        }
        String trimmed = apiKey.trim();
        if (trimmed.length() <= 8) {
            return "****";
        }
        return trimmed.substring(0, 4) + "****" + trimmed.substring(trimmed.length() - 4);
    }

    private static SecretKeySpec getOrCreateHmacKey(String secret) {
        KeyCacheEntry cached = lastHmacKey;
        if (cached != null && cached.secret.equals(secret)) {
            return cached.key;
        }
        SecretKeySpec spec = new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), HMAC_SHA256);
        lastHmacKey = new KeyCacheEntry(secret, null, spec);
        return spec;
    }

    private static SecretKeySpec deriveAes256Key(String masterSecret) throws Exception {
        if (masterSecret == null || masterSecret.isBlank()) {
            throw new IllegalArgumentException("加密主密钥不能为空");
        }
        KeyCacheEntry cached = lastRawAesKey;
        if (cached != null && cached.secret.equals(masterSecret)) {
            return cached.key;
        }
        MessageDigest md = SHA256_DIGEST.get();
        md.reset();
        byte[] hash = md.digest(masterSecret.getBytes(StandardCharsets.UTF_8));
        SecretKeySpec spec = new SecretKeySpec(hash, "AES");
        lastRawAesKey = new KeyCacheEntry(masterSecret, null, spec);
        return spec;
    }

    /**
     * HKDF-SHA256 (RFC 5869) 派生 256-bit 用途隔离子密钥（带零分配快路径与有界缓存）
     */
    private static SecretKeySpec derivePurposeKey(String masterSecret, String purpose) throws Exception {
        if (masterSecret == null || masterSecret.isBlank()) {
            throw new IllegalArgumentException("加密主密钥不能为空");
        }
        if (purpose == null || purpose.isBlank()) {
            throw new IllegalArgumentException("密钥派生用途不能为空");
        }
        if (PURPOSE_MSG_AT_REST.equals(purpose)) {
            KeyCacheEntry cached = lastMsgAtRestKey;
            if (cached != null && cached.secret.equals(masterSecret)) {
                return cached.key;
            }
            SecretKeySpec derived = computeHkdfPurposeKey(masterSecret, purpose);
            lastMsgAtRestKey = new KeyCacheEntry(masterSecret, purpose, derived);
            return derived;
        }
        if (PURPOSE_BYOK_API_KEY.equals(purpose)) {
            KeyCacheEntry cached = lastByokKey;
            if (cached != null && cached.secret.equals(masterSecret)) {
                return cached.key;
            }
            SecretKeySpec derived = computeHkdfPurposeKey(masterSecret, purpose);
            lastByokKey = new KeyCacheEntry(masterSecret, purpose, derived);
            return derived;
        }
        String cacheKey = purpose + '\0' + masterSecret;
        SecretKeySpec cached = PURPOSE_KEY_CACHE.get(cacheKey);
        if (cached != null) {
            return cached;
        }
        SecretKeySpec derived = computeHkdfPurposeKey(masterSecret, purpose);
        if (PURPOSE_KEY_CACHE.size() >= MAX_CACHED_KEYS) {
            PURPOSE_KEY_CACHE.clear();
        }
        PURPOSE_KEY_CACHE.put(cacheKey, derived);
        return derived;
    }

    private static SecretKeySpec computeHkdfPurposeKey(String masterSecret, String purpose) throws Exception {
        Mac mac = HMAC_SHA256_MAC.get();
        // Extract: PRK = HMAC-SHA256(salt="pulseim-hkdf-salt-v2", IKM=masterSecret)
        mac.init(HKDF_SALT_KEY);
        byte[] prk = mac.doFinal(masterSecret.getBytes(StandardCharsets.UTF_8));

        // Expand (single 32-byte block T(1) = HMAC-SHA256(PRK, info || 0x01))
        mac.init(new SecretKeySpec(prk, HMAC_SHA256));
        mac.update(purpose.getBytes(StandardCharsets.UTF_8));
        mac.update((byte) 0x01);
        byte[] okm = mac.doFinal();
        return new SecretKeySpec(okm, "AES");
    }

    private static String formatHex32(byte[] hash) {
        byte[] hex = new byte[64];
        for (int i = 0; i < 32; i++) {
            int v = hash[i] & 0xFF;
            hex[i << 1] = HEX_DIGITS[v >>> 4];
            hex[(i << 1) | 1] = HEX_DIGITS[v & 0x0F];
        }
        return new String(hex, StandardCharsets.ISO_8859_1);
    }
}
