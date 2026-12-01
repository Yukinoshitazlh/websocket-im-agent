package com.imagent.server.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.constant.MqConstants;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.mq.GatewayPushEvent;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.protocol.payload.RtcSignalPayload;
import com.imagent.common.security.SecretCryptoUtil;
import com.imagent.server.config.ServerSecurityProperties;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImMessageMapper;
import com.imagent.server.mapper.ImUserMapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.List;
import java.util.concurrent.Executor;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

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

    @Test
    @SuppressWarnings("unchecked")
    void relayRtcSignalShouldRejectOfferWhenPeerIsStealthToCaller() {
        long callerId = 1001L;
        long stealthPeerId = 1002L;
        long convId = 9001L;

        UserService userService = mock(UserService.class);
        ConversationService conversationService = mock(ConversationService.class);
        FriendService friendService = mock(FriendService.class);
        PresenceService presenceService = mock(PresenceService.class);
        StringRedisTemplate redisTemplate = mock(StringRedisTemplate.class);
        ValueOperations<String, String> valueOps = mock(ValueOperations.class);
        RabbitTemplate rabbitTemplate = mock(RabbitTemplate.class);

        when(conversationService.listMemberIds(convId)).thenReturn(List.of(callerId, stealthPeerId));
        when(userService.getNicknameCached(callerId)).thenReturn("Alice");
        when(userService.getAvatarCached(callerId)).thenReturn("");
        // 关键：对方其实在线，但对 caller 隐身，因此 isOnlineVisibleTo 返回 false
        when(presenceService.isOnlineVisibleTo(stealthPeerId, callerId)).thenReturn(false);
        when(redisTemplate.opsForValue()).thenReturn(valueOps);
        when(valueOps.multiGet(List.of(RedisKeys.userRoute(callerId)))).thenReturn(List.of("gateway-1"));

        Executor directExecutor = Runnable::run;
        MessageService messageService = new MessageService(
                mock(ImMessageMapper.class),
                mock(ImConversationMapper.class),
                mock(ImUserMapper.class),
                userService,
                conversationService,
                friendService,
                presenceService,
                mock(SeqGeneratorService.class),
                mock(UnreadService.class),
                mock(AgentBridgeService.class),
                mock(RateLimitService.class),
                mock(MessageCollabService.class),
                redisTemplate,
                rabbitTemplate,
                mock(TransactionTemplate.class),
                new ObjectMapper(),
                directExecutor
        );

        RtcSignalPayload offer = RtcSignalPayload.builder()
                .callId("call-stealth-1")
                .conversationId(convId)
                .toUserId(stealthPeerId)
                .signalType("OFFER")
                .mediaType("AUDIO")
                .sdp("v=0")
                .build();

        messageService.relayRtcSignal(callerId, offer);

        ArgumentCaptor<GatewayPushEvent> captor = ArgumentCaptor.forClass(GatewayPushEvent.class);
        verify(rabbitTemplate).convertAndSend(eq(MqConstants.PUSH_EXCHANGE), eq("gateway-1"), captor.capture());

        GatewayPushEvent pushed = captor.getValue();
        // 绝不能推送给隐身的被叫方，而是向主叫方回推统一的离线拒接信令
        assertEquals(List.of(callerId), pushed.getTargetUserIds());
        assertEquals(WsPacketType.RTC_SIGNAL, pushed.getPacket().getType());
        RtcSignalPayload rejectPayload = (RtcSignalPayload) pushed.getPacket().getData();
        assertEquals("REJECT", rejectPayload.getSignalType());
        assertEquals("对方当前不在线，暂时无法发起通话", rejectPayload.getReason());
    }
}
