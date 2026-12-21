package com.imagent.common.security;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SecretCryptoUtilTest {

    private static final String MASTER = "pulseim-unit-test-master-secret-key-32bytes!";

    @Test
    void encryptAtRestMustNeverSkipUserInputPrefixedWithEnc1OrEnc2() {
        String fakeEnc1 = "ENC1:attacker-injected-blob";
        String fakeEnc2 = "ENC2:attacker-injected-blob";

        String stored1 = SecretCryptoUtil.encryptAtRest(fakeEnc1, MASTER, "conv:1001");
        String stored2 = SecretCryptoUtil.encryptAtRest(fakeEnc2, MASTER, "conv:1001");

        assertTrue(stored1.startsWith(SecretCryptoUtil.AT_REST_PREFIX));
        assertTrue(stored2.startsWith(SecretCryptoUtil.AT_REST_PREFIX));
        assertNotEquals(fakeEnc1, stored1);
        assertNotEquals(fakeEnc2, stored2);
        assertEquals(fakeEnc1, SecretCryptoUtil.decryptAtRest(stored1, MASTER, "conv:1001"));
        assertEquals(fakeEnc2, SecretCryptoUtil.decryptAtRest(stored2, MASTER, "conv:1001"));
    }

    @Test
    void encryptAtRestShouldBindAadAndSupportLegacyEnc1Decryption() {
        String plain = "机密聊天消息";
        String stored = SecretCryptoUtil.encryptAtRest(plain, MASTER, "conv:1001");

        assertEquals(plain, SecretCryptoUtil.decryptAtRest(stored, MASTER, "conv:1001"));
        // 换用不同会话 AAD 解密时认证失败，不会解出原文
        assertNotEquals(plain, SecretCryptoUtil.decryptAtRest(stored, MASTER, "conv:2002"));

        // 兼容历史 ENC1 静态密文解密
        String legacyEnc1 = SecretCryptoUtil.LEGACY_AT_REST_PREFIX + SecretCryptoUtil.encrypt("legacy message", MASTER);
        assertEquals("legacy message", SecretCryptoUtil.decryptAtRest(legacyEnc1, MASTER, "conv:1001"));
    }

    @Test
    void byokKeyMustBeDomainSeparatedFromMessageAtRestKey() {
        String rawApiKey = "sk-live-secret-99887766";
        String encryptedByok = SecretCryptoUtil.encryptByok(rawApiKey, MASTER, 42L);

        assertTrue(encryptedByok.startsWith(SecretCryptoUtil.BYOK_PREFIX));
        assertEquals(rawApiKey, SecretCryptoUtil.decryptByok(encryptedByok, MASTER, 42L));
        // 换用其他 userId AAD 必须解密失败
        assertThrows(IllegalStateException.class, () -> SecretCryptoUtil.decryptByok(encryptedByok, MASTER, 99L));

        // 试图把 BYOK 密文伪装成消息静态密文喂给 decryptAtRest，因 HKDF 用途子密钥隔离绝不能解出明文
        String forgedAsAtRest = SecretCryptoUtil.AT_REST_PREFIX
                + encryptedByok.substring(SecretCryptoUtil.BYOK_PREFIX.length());
        assertNotEquals(rawApiKey, SecretCryptoUtil.decryptAtRest(forgedAsAtRest, MASTER, "byok:42"));
    }

    @Test
    void hmacAndConstantTimeHelpersShouldWork() {
        String sig = SecretCryptoUtil.hmacSha256Hex("payload", MASTER);
        assertEquals(64, sig.length());
        assertTrue(SecretCryptoUtil.constantTimeEquals(sig, SecretCryptoUtil.hmacSha256Hex("payload", MASTER)));
        assertFalse(SecretCryptoUtil.constantTimeEquals(sig, "tampered"));
        assertEquals("sk-1****7890", SecretCryptoUtil.maskApiKey("sk-1234567890"));
    }
}
