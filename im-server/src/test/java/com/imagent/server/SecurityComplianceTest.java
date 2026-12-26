package com.imagent.server;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.protocol.payload.ChatSendPayload;
import com.imagent.common.security.JwtTokenUtil;
import com.imagent.server.config.ServerSecurityProperties;
import com.imagent.server.config.StorageProperties;
import com.imagent.server.dto.UpdateProfileRequest;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImFileObjectMapper;
import com.imagent.server.mapper.ImMessageMapper;
import com.imagent.server.mapper.ImUserMapper;
import com.imagent.server.service.AgentBridgeService;
import com.imagent.server.service.AuthSecurityService;
import com.imagent.server.service.ConversationService;
import com.imagent.server.service.FileMediaValidator;
import com.imagent.server.service.FileStorageService;
import com.imagent.server.service.FriendService;
import com.imagent.server.service.MessageAttachmentHelper;
import com.imagent.server.service.MessageCollabService;
import com.imagent.server.service.MessagePushHelper;
import com.imagent.server.service.MessageService;
import com.imagent.server.service.PresenceService;
import com.imagent.server.service.RateLimitService;
import com.imagent.server.service.SeqGeneratorService;
import com.imagent.server.service.TokenVersionService;
import com.imagent.server.service.UnreadService;
import com.imagent.server.service.UserService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.amqp.rabbit.core.RabbitTemplate;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 后端安全规范与纵深防御合规测试套件：
 * 1. 防附件签名预言机（拦截 IMAGE content 与 MinIO URL 跨用户越权引用）；
 * 2. 邮箱/重置/换绑验证码原子防并发重放与常量时间校验；
 * 3. 用户头像 URL 协议与路径穿越校验；
 * 4. 多态 HTML/SVG/BOM 伪装文本上传拦截；
 * 5. Agent BYOK 出网禁止 HTTP 重定向与生产配置强安全约束。
 */
class SecurityComplianceTest {

    @Test
    @SuppressWarnings("unchecked")
    void imageContentAndMinioExtraMustRejectUnownedManagedMediaToBlockSigningOracle() {
        long attackerId = 7001L;
        long convId = 8801L;

        ImFileObjectMapper fileMapper = mock(ImFileObjectMapper.class);
        when(fileMapper.selectCount(any())).thenReturn(0L);

        StorageProperties storageProps = new StorageProperties();
        storageProps.setMode("LOCAL");
        storageProps.setMinioBucket("im-files");
        FileStorageService storageService = new FileStorageService(fileMapper, storageProps);

        // 1. 直接校验 FileStorageService：本地 /uploads/ 与 MinIO 托管桶 URL 均受归属校验，非托管外链放行
        assertFalse(storageService.isValidManagedMediaReferenceForSender(attackerId, "/uploads/20261226/victim.jpg"));
        assertFalse(storageService.isValidManagedMediaReferenceForSender(
                attackerId, "http://127.0.0.1:9100/im-files/20261226/victim.pdf"));
        assertFalse(storageService.isValidManagedMediaReferenceForSender(
                attackerId, "https://cdn.example.com/im-files/20261226/victim.png?X-Amz-Signature=old"));
        assertTrue(storageService.isValidManagedMediaReferenceForSender(
                attackerId, "https://public.example.com/docs/guide.png"));

        // 2. MessageAttachmentHelper 拒绝跨用户 MinIO URL 写入 extra
        MessageAttachmentHelper helper = new MessageAttachmentHelper(new ObjectMapper());
        helper.setFileStorageService(storageService);
        BizException minioEx = assertThrows(BizException.class, () ->
                helper.validateClientExtraAttachments(attackerId,
                        "{\"url\":\"http://127.0.0.1:9100/im-files/20261226/victim.pdf\"}"));
        assertEquals(ErrorCode.FORBIDDEN.getCode(), minioEx.getCode());

        // 3. MessageService 拒绝 IMAGE 消息借 content="/uploads/..." 且 extra=null 绕过校验构造回复签名预言机
        ConversationService convService = mock(ConversationService.class);
        when(convService.listMemberIds(convId)).thenReturn(List.of(attackerId, 7002L));
        StringRedisTemplate redisTemplate = mock(StringRedisTemplate.class);
        ValueOperations<String, String> valueOps = mock(ValueOperations.class);
        when(redisTemplate.opsForValue()).thenReturn(valueOps);

        MessageService msgService = new MessageService(
                mock(ImMessageMapper.class),
                mock(ImConversationMapper.class),
                mock(ImUserMapper.class),
                mock(UserService.class),
                convService,
                null,
                mock(PresenceService.class),
                mock(SeqGeneratorService.class),
                mock(UnreadService.class),
                mock(AgentBridgeService.class),
                mock(RateLimitService.class),
                mock(MessageCollabService.class),
                redisTemplate,
                mock(RabbitTemplate.class),
                mock(TransactionTemplate.class),
                new ObjectMapper(),
                Runnable::run
        );
        msgService.setFileStorageService(storageService);

        ChatSendPayload forgedImage = ChatSendPayload.builder()
                .conversationId(convId)
                .clientMsgId("forged-img-1")
                .msgType("IMAGE")
                .content("/uploads/20261226/victim_secret.jpg")
                .extra(null)
                .build();

        BizException imgEx = assertThrows(BizException.class,
                () -> msgService.processIncomingMessage(attackerId, forgedImage));
        assertEquals(ErrorCode.FORBIDDEN.getCode(), imgEx.getCode());
    }

    @Test
    @SuppressWarnings("unchecked")
    void emailVerificationCodeMustConsumeAtomicallyAndRejectConcurrentReplay() {
        StringRedisTemplate redisTemplate = mock(StringRedisTemplate.class);
        ValueOperations<String, String> valueOps = mock(ValueOperations.class);
        ObjectProvider<JavaMailSender> mailProvider = mock(ObjectProvider.class);
        when(redisTemplate.opsForValue()).thenReturn(valueOps);

        ServerSecurityProperties props = new ServerSecurityProperties();
        AuthSecurityService authService = new AuthSecurityService(redisTemplate, props, mailProvider);

        String codeKey = RedisKeys.emailCode("alice@example.com");
        // 模拟两个并发请求同时读到同一验证码，但 Redis DEL 仅向首个胜出者返回 true，第二个返回 false
        when(valueOps.get(codeKey)).thenReturn("123456", "123456");
        when(redisTemplate.delete(codeKey)).thenReturn(true, false);

        authService.verifyEmailCode("alice@example.com", "123456");
        BizException replayEx = assertThrows(BizException.class,
                () -> authService.verifyEmailCode("alice@example.com", "123456"));
        assertEquals(ErrorCode.BAD_REQUEST.getCode(), replayEx.getCode());
    }

    @Test
    void profileAvatarUpdateMustBlockXssAndTraversalSchemes() {
        ImUserMapper userMapper = mock(ImUserMapper.class);
        StringRedisTemplate redisTemplate = mock(StringRedisTemplate.class);
        ImUser existing = new ImUser();
        existing.setId(9001L);
        existing.setUsername("bob");
        existing.setNickname("Bob");
        existing.setAvatar("");
        existing.setUserType(1);
        when(userMapper.selectById(9001L)).thenReturn(existing);

        UserService userService = new UserService(
                userMapper,
                new BCryptPasswordEncoder(),
                new JwtTokenUtil("test-jwt-secret-key-at-least-32-bytes-long!", 3600L),
                redisTemplate,
                mock(AuthSecurityService.class),
                mock(TokenVersionService.class),
                mock(MessagePushHelper.class),
                new ServerSecurityProperties()
        );

        List<String> dangerousAvatars = List.of(
                "javascript:alert(1)",
                "JaVaScRiPt:alert(1)",
                "vbscript:msgbox(1)",
                "data:text/html,<script>alert(1)</script>",
                "//evil.example.com/a.png",
                "/\\evil.example.com/a.png",
                "/uploads/../etc/passwd",
                "https://evil.com/a\nb.png"
        );
        for (String bad : dangerousAvatars) {
            UpdateProfileRequest req = new UpdateProfileRequest();
            req.setAvatar(bad);
            BizException ex = assertThrows(BizException.class, () -> userService.updateProfile(9001L, req),
                    "Dangerous avatar URL must be rejected: " + bad);
            assertEquals(ErrorCode.BAD_REQUEST.getCode(), ex.getCode());
        }
    }

    @Test
    void fileMediaValidatorMustBlockPolyglotHtmlAndBomCommentEvasion() {
        List<String> payloads = List.of(
                "\uFEFF<!-- comment --><script>alert(1)</script>",
                "<?xml version=\"1.0\"?><svg onload=alert(1)>",
                "   \r\n<!DOCTYPE html><html><body>xss</body></html>",
                "<!-- a --><!-- b --><iframe src=//evil.com></iframe>"
        );
        for (String payload : payloads) {
            assertThrows(BizException.class,
                    () -> FileMediaValidator.validateMagicBytes(".txt", payload.getBytes(StandardCharsets.UTF_8)),
                    "Polyglot text payload must be blocked: " + payload);
        }
        // 合法纯文本允许通过
        FileMediaValidator.validateMagicBytes(".md", "# Safe Markdown\nHello PulseIM".getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void productionConfigAndAgentTransportMustMeetSecurityStandards() throws Exception {
        Path repoRoot = Path.of("..").toAbsolutePath().normalize();
        Path serverProd = repoRoot.resolve("im-server/src/main/resources/application-prod.yml");
        Path gatewayProd = repoRoot.resolve("im-gateway/src/main/resources/application-prod.yml");
        Path agentInfra = repoRoot.resolve("im-agent/src/main/java/com/imagent/agent/config/AgentInfraConfig.java");

        if (Files.exists(serverProd)) {
            String sProd = Files.readString(serverProd);
            assertTrue(sProd.contains("file-sign-required: ${IM_FILE_SIGN_REQUIRED:true}"));
            assertTrue(sProd.contains("dev-expose-email-code: false"));
            assertTrue(sProd.contains("allow-demo-quick-login: false"));
            assertTrue(sProd.contains("show-demo-mode: false"));
            assertTrue(sProd.contains("jwt-secret: ${JWT_SECRET}"));
            assertTrue(sProd.contains("internal-token: ${IM_INTERNAL_TOKEN}"));
        }
        if (Files.exists(gatewayProd)) {
            String gProd = Files.readString(gatewayProd);
            assertTrue(gProd.contains("allow-legacy-query-token: false"));
            assertTrue(gProd.contains("jwt-secret: ${JWT_SECRET}"));
        }
        if (Files.exists(agentInfra)) {
            String agentCode = Files.readString(agentInfra);
            assertTrue(agentCode.contains(".followRedirect(false)"),
                    "Agent BYOK llmWebClient must explicitly disable HTTP redirects against SSRF");
        }
    }
}
