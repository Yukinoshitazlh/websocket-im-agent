package com.imagent.common.security;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.logging.Logger;

/**
 * 敏感配置与消息静态加密工具（AES-256-GCM 随机 12 字节 IV + 128-bit 认证标签 + HKDF 域分离 + HMAC-SHA256 签名），
 * 用于加密存储用户自带 LLM API Key（BYOK）、服务端消息静态落盘加密与附件短期防盗链签名。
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
    private static final SecureRandom RANDOM = new SecureRandom();

    private SecretCryptoUtil() {
    }

    public static String encrypt(String plaintext, String masterSecret) {
        if (plaintext == null || plaintext.isEmpty()) {
            return "";
        }
        try {
            SecretKeySpec key = deriveAes256Key(masterSecret);
            byte[] iv = new byte[IV_LENGTH];
            RANDOM.nextBytes(iv);

            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            byte[] ciphertext = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));

            ByteBuffer buf = ByteBuffer.allocate(IV_LENGTH + ciphertext.length);
            buf.put(iv);
            buf.put(ciphertext);
            return Base64.getEncoder().encodeToString(buf.array());
        } catch (Exception e) {
            throw new IllegalStateException("敏感密钥加密失败", e);
        }
    }

    public static String decrypt(String encoded, String masterSecret) {
        if (encoded == null || encoded.isBlank()) {
            return "";
        }
        try {
            byte[] combined = Base64.getDecoder().decode(encoded.trim());
            if (combined.length < MIN_CIPHER_BYTES) {
                throw new IllegalArgumentException("密文格式不合法");
            }
            byte[] iv = new byte[IV_LENGTH];
            byte[] ciphertext = new byte[combined.length - IV_LENGTH];
            System.arraycopy(combined, 0, iv, 0, IV_LENGTH);
            System.arraycopy(combined, IV_LENGTH, ciphertext, 0, ciphertext.length);

            SecretKeySpec key = deriveAes256Key(masterSecret);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            byte[] plain = cipher.doFinal(ciphertext);
            return new String(plain, StandardCharsets.UTF_8);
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
            SecretKeySpec key = derivePurposeKey(masterSecret, purpose);
            byte[] iv = new byte[IV_LENGTH];
            RANDOM.nextBytes(iv);

            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            if (aad != null && !aad.isEmpty()) {
                cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            }
            byte[] ciphertext = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));

            ByteBuffer buf = ByteBuffer.allocate(IV_LENGTH + ciphertext.length);
            buf.put(iv);
            buf.put(ciphertext);
            return Base64.getEncoder().encodeToString(buf.array());
        } catch (Exception e) {
            throw new IllegalStateException("域分离加密失败", e);
        }
    }

    public static String decryptWithPurpose(String encoded, String masterSecret, String purpose, String aad) {
        if (encoded == null || encoded.isBlank()) {
            return "";
        }
        try {
            byte[] combined = Base64.getDecoder().decode(encoded.trim());
            if (combined.length < MIN_CIPHER_BYTES) {
                throw new IllegalArgumentException("密文格式不合法");
            }
            byte[] iv = new byte[IV_LENGTH];
            byte[] ciphertext = new byte[combined.length - IV_LENGTH];
            System.arraycopy(combined, 0, iv, 0, IV_LENGTH);
            System.arraycopy(combined, IV_LENGTH, ciphertext, 0, ciphertext.length);

            SecretKeySpec key = derivePurposeKey(masterSecret, purpose);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            if (aad != null && !aad.isEmpty()) {
                cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            }
            byte[] plain = cipher.doFinal(ciphertext);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new IllegalStateException("域分离解密失败", e);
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
            byte[] hash = MessageDigest.getInstance("SHA-256")
                    .digest((raw == null ? "" : raw).getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(hash);
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 计算失败", e);
        }
    }

    public static String hmacSha256Hex(String data, String secret) {
        if (secret == null || secret.isBlank()) {
            throw new IllegalArgumentException("HMAC 签名密钥不能为空");
        }
        try {
            Mac mac = Mac.getInstance(HMAC_SHA256);
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), HMAC_SHA256));
            byte[] raw = mac.doFinal((data == null ? "" : data).getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(raw);
        } catch (Exception e) {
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

    private static SecretKeySpec deriveAes256Key(String masterSecret) throws Exception {
        if (masterSecret == null || masterSecret.isBlank()) {
            throw new IllegalArgumentException("加密主密钥不能为空");
        }
        byte[] hash = MessageDigest.getInstance("SHA-256")
                .digest(masterSecret.getBytes(StandardCharsets.UTF_8));
        return new SecretKeySpec(hash, "AES");
    }

    /**
     * HKDF-SHA256 (RFC 5869) 派生 256-bit 用途隔离子密钥
     */
    private static SecretKeySpec derivePurposeKey(String masterSecret, String purpose) throws Exception {
        if (masterSecret == null || masterSecret.isBlank()) {
            throw new IllegalArgumentException("加密主密钥不能为空");
        }
        if (purpose == null || purpose.isBlank()) {
            throw new IllegalArgumentException("密钥派生用途不能为空");
        }
        // Extract: PRK = HMAC-SHA256(salt="pulseim-hkdf-salt-v2", IKM=masterSecret)
        Mac extractMac = Mac.getInstance(HMAC_SHA256);
        extractMac.init(new SecretKeySpec("pulseim-hkdf-salt-v2".getBytes(StandardCharsets.UTF_8), HMAC_SHA256));
        byte[] prk = extractMac.doFinal(masterSecret.getBytes(StandardCharsets.UTF_8));

        // Expand (single 32-byte block T(1) = HMAC-SHA256(PRK, info || 0x01))
        Mac expandMac = Mac.getInstance(HMAC_SHA256);
        expandMac.init(new SecretKeySpec(prk, HMAC_SHA256));
        expandMac.update(purpose.getBytes(StandardCharsets.UTF_8));
        expandMac.update((byte) 0x01);
        byte[] okm = expandMac.doFinal();
        return new SecretKeySpec(okm, "AES");
    }
}
