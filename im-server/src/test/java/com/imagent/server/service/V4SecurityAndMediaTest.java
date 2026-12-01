package com.imagent.server.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.model.BizException;
import com.imagent.common.protocol.payload.RtcSignalPayload;
import com.imagent.common.security.SecretCryptoUtil;
import com.imagent.server.config.ServerSecurityProperties;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class V4SecurityAndMediaTest {

    @Test
    void messageCryptoShouldEncryptStandardMessagesAndSkipE2ee() {
        ServerSecurityProperties props = new ServerSecurityProperties();
        props.setJwtSecret("pulseim-v4-test-master-secret-key-32bytes!");
        props.setMessageEncryptionEnabled(true);
        MessageCryptoService crypto = new MessageCryptoService(props);

        String plain = "明早 10 点评审 v4.0 架构";
        String stored = crypto.encryptForStorage("TEXT", plain);
        assertTrue(stored.startsWith(SecretCryptoUtil.AT_REST_PREFIX));
        assertNotEquals(plain, stored);
        assertEquals(plain, crypto.decryptFromStorage("TEXT", stored));

        // 历史明文向后兼容
        assertEquals("legacy plaintext", crypto.decryptFromStorage("TEXT", "legacy plaintext"));

        // E2EE_TEXT 端到端密文直接透传，绝不重复加密
        String e2eeEnvelope = "{\"v\":1,\"alg\":\"ECDH-P256-AES-GCM\",\"iv\":\"abc\",\"ct\":\"xyz\"}";
        assertEquals(e2eeEnvelope, crypto.encryptForStorage("E2EE_TEXT", e2eeEnvelope));
        assertEquals(e2eeEnvelope, crypto.decryptFromStorage("E2EE_TEXT", e2eeEnvelope));
    }

    @Test
    void fileSignServiceShouldSignVerifyAndRejectTamperedOrExpiredUrls() {
        ServerSecurityProperties props = new ServerSecurityProperties();
        props.setJwtSecret("pulseim-v4-file-sign-secret-key-32bytes!");
        props.setFileSignRequired(true);
        props.setFileSignTtlSeconds(3600L);
        FileSignService signService = new FileSignService(props);

        String signed = signService.signLocalUrl("/uploads/20261201/abc123.jpg");
        assertTrue(signed.startsWith("/uploads/20261201/abc123.jpg?exp="));
        assertTrue(signed.contains("&sig="));

        String query = signed.substring(signed.indexOf('?') + 1);
        long exp = Long.parseLong(query.split("&")[0].substring(4));
        String sig = query.split("&")[1].substring(4);

        // 合法签名校验通过
        signService.verifyLocalDownload("20261201", "abc123.jpg", exp, sig);

        // 篡改签名或文件名必须拒绝
        assertThrows(BizException.class, () -> signService.verifyLocalDownload("20261201", "abc123.jpg", exp, "0000deadbeef"));
        assertThrows(BizException.class, () -> signService.verifyLocalDownload("20261201", "other.jpg", exp, sig));

        // 过期链接必须拒绝
        long expired = Instant.now().getEpochSecond() - 10;
        assertThrows(BizException.class, () -> signService.verifyLocalDownload("20261201", "abc123.jpg", expired, sig));

        // 强制模式下无签名必须拒绝
        assertThrows(BizException.class, () -> signService.verifyLocalDownload("20261201", "abc123.jpg", null, null));
    }

    @Test
    void rtcSignalPayloadShouldSerializeSnowflakeIdsAsStrings() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        long convId = 2026120112345678901L;
        long fromUid = 1892345678901234567L;
        long toUid = 1892345678909876543L;

        RtcSignalPayload payload = RtcSignalPayload.builder()
                .callId("call-snowflake-test")
                .conversationId(convId)
                .fromUserId(fromUid)
                .toUserId(toUid)
                .signalType("OFFER")
                .mediaType("AUDIO")
                .sdp("v=0")
                .build();

        String json = mapper.writeValueAsString(payload);
        // 必须带双引号序列化为字符串，否则浏览器 JS JSON.parse 会截断超过 2^53-1 的 19 位雪花 ID
        assertTrue(json.contains("\"conversationId\":\"2026120112345678901\""), json);
        assertTrue(json.contains("\"fromUserId\":\"1892345678901234567\""), json);
        assertTrue(json.contains("\"toUserId\":\"1892345678909876543\""), json);

        RtcSignalPayload parsed = mapper.readValue(json, RtcSignalPayload.class);
        assertEquals(convId, parsed.getConversationId());
        assertEquals(fromUid, parsed.getFromUserId());
        assertEquals(toUid, parsed.getToUserId());
    }
}
