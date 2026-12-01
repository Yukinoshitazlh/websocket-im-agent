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

/**
 * 敏感配置与消息静态加密工具（AES-256-GCM 随机 12 字节 IV + 128-bit 认证标签 + HMAC-SHA256 签名），
 * 用于加密存储用户自带 LLM API Key（BYOK）、服务端消息静态落盘加密与附件短期防盗链签名。
 */
public final class SecretCryptoUtil {

    public static final String AT_REST_PREFIX = "ENC1:";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String HMAC_SHA256 = "HmacSHA256";
    private static final int IV_LENGTH = 12;
    private static final int TAG_BITS = 128;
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
            if (combined.length <= IV_LENGTH) {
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
     * 服务端消息静态落盘加密（前缀 ENC1: 兼容历史明文记录）
     */
    public static String encryptAtRest(String plaintext, String masterSecret) {
        if (plaintext == null || plaintext.isEmpty()) {
            return "";
        }
        if (plaintext.startsWith(AT_REST_PREFIX)) {
            return plaintext;
        }
        return AT_REST_PREFIX + encrypt(plaintext, masterSecret);
    }

    /**
     * 透明解密静态落盘消息：命中 ENC1: 前缀则解密，历史明文或解密异常安全回退
     */
    public static String decryptAtRest(String stored, String masterSecret) {
        if (stored == null || stored.isEmpty()) {
            return "";
        }
        if (!stored.startsWith(AT_REST_PREFIX)) {
            return stored;
        }
        try {
            return decrypt(stored.substring(AT_REST_PREFIX.length()), masterSecret);
        } catch (Exception e) {
            return stored;
        }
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
}
