package com.imagent.server.service;

import com.imagent.common.mq.AgentTaskEvent;
import com.imagent.server.config.ServerSecurityProperties;
import com.imagent.server.dto.AgentSummarizeRequest;
import com.imagent.server.entity.ImMessage;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImAgentApprovalMapper;
import com.imagent.server.mapper.ImAgentTaskMapper;
import com.imagent.server.mapper.ImGroupReminderMapper;
import com.imagent.server.mapper.ImMessageMapper;
import com.imagent.server.mapper.ImUserMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class AgentBridgeServiceSummaryTest {

    @Mock private ImAgentTaskMapper agentTaskMapper;
    @Mock private ImAgentApprovalMapper agentApprovalMapper;
    @Mock private ImGroupReminderMapper groupReminderMapper;
    @Mock private ImMessageMapper messageMapper;
    @Mock private ImUserMapper userMapper;
    @Mock private ConversationService conversationService;
    @Mock private RateLimitService rateLimitService;
    @Mock private UserLlmConfigService userLlmConfigService;
    @Mock private StringRedisTemplate redisTemplate;
    @Mock private RabbitTemplate rabbitTemplate;

    @Test
    void shouldDecryptEncryptedMessagesAndMaskE2eeForSummary() {
        ServerSecurityProperties secProps = new ServerSecurityProperties();
        secProps.setJwtSecret("unit-test-secret-key-at-least-32-bytes-long!");
        secProps.setMessageEncryptionEnabled(true);
        MessageCryptoService cryptoService = new MessageCryptoService(secProps);

        AgentBridgeService bridgeService = new AgentBridgeService(
                agentTaskMapper, agentApprovalMapper, groupReminderMapper, messageMapper, userMapper,
                conversationService, rateLimitService, userLlmConfigService, redisTemplate, rabbitTemplate
        );
        bridgeService.setMessageCryptoService(cryptoService);

        ImMessage textMsg = new ImMessage();
        textMsg.setId(9001L);
        textMsg.setConversationId(1001L);
        textMsg.setSenderId(2001L);
        textMsg.setSeq(67L);
        textMsg.setMsgType("TEXT");
        textMsg.setContent(cryptoService.encryptForStorage("TEXT", "今晚十点准时发版"));
        textMsg.setStatus(1);

        ImMessage e2eeMsg = new ImMessage();
        e2eeMsg.setId(9002L);
        e2eeMsg.setConversationId(1001L);
        e2eeMsg.setSenderId(2001L);
        e2eeMsg.setSeq(68L);
        e2eeMsg.setMsgType("E2EE_TEXT");
        e2eeMsg.setContent("E2EE_CIPHERTEXT_BLOB");
        e2eeMsg.setStatus(1);

        ImUser user = new ImUser();
        user.setId(2001L);
        user.setNickname("罗铭博");

        when(conversationService.isMember(1001L, 2002L)).thenReturn(true);
        when(userLlmConfigService.hasActiveByok(2002L)).thenReturn(false);
        when(messageMapper.selectList(any())).thenReturn(List.of(textMsg, e2eeMsg));
        when(userMapper.selectBatchIds(any())).thenReturn(List.of(user));

        AgentSummarizeRequest req = new AgentSummarizeRequest();
        req.setConversationId(1001L);
        req.setMode("UNREAD");
        req.setAfterSeq(66L);

        bridgeService.enqueueSummaryTask(2002L, req);

        ArgumentCaptor<AgentTaskEvent> eventCaptor = ArgumentCaptor.forClass(AgentTaskEvent.class);
        verify(rabbitTemplate).convertAndSend(anyString(), anyString(), eventCaptor.capture());

        String prompt = eventCaptor.getValue().getUserPrompt();
        assertTrue(prompt.contains("今晚十点准时发版"), "Summary prompt should contain decrypted plaintext");
        assertFalse(prompt.contains("ENC1:"), "Summary prompt must not leak ENC1 ciphertext");
        assertFalse(prompt.contains("ENC2:"), "Summary prompt must not leak ENC2 ciphertext");
        assertTrue(prompt.contains("[端到端加密消息，AI 不可见]"), "Summary prompt should mask E2EE messages");
        assertFalse(prompt.contains("E2EE_CIPHERTEXT_BLOB"), "Summary prompt must not leak raw E2EE ciphertext");
    }
}
