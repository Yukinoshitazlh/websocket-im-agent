package com.imagent.server;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.server.dto.ConversationVO;
import com.imagent.server.dto.InternalAgentReplyRequest;
import com.imagent.server.entity.ImConversation;
import com.imagent.server.entity.ImConversationMember;
import com.imagent.server.entity.ImFriendRequest;
import com.imagent.server.entity.ImFriendship;
import com.imagent.server.entity.ImGroupJoinRequest;
import com.imagent.server.entity.ImMessage;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImConversationMemberMapper;
import com.imagent.server.mapper.ImFriendRequestMapper;
import com.imagent.server.mapper.ImFriendshipMapper;
import com.imagent.server.mapper.ImGroupJoinRequestMapper;
import com.imagent.server.mapper.ImMessageMapper;
import com.imagent.server.mapper.ImUserMapper;
import com.imagent.server.service.AgentBridgeService;
import com.imagent.server.service.ConversationService;
import com.imagent.server.service.FileMediaValidator;
import com.imagent.server.service.FriendService;
import com.imagent.server.service.GroupGovernanceService;
import com.imagent.server.service.MessageAttachmentHelper;
import com.imagent.server.service.MessageCollabService;
import com.imagent.server.service.MessagePushHelper;
import com.imagent.server.service.MessageService;
import com.imagent.server.service.PresenceService;
import com.imagent.server.service.RateLimitService;
import com.imagent.server.service.SeqGeneratorService;
import com.imagent.server.service.UnreadService;
import com.imagent.server.service.UserService;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.redis.core.HashOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Stage 5 回归验证（im-server）：
 * 覆盖 BUG-3（原子已读水位 Lua + 撤回 CAS）、BUG-4（同意好友申请 CAS + 拉黑守卫）、
 * BUG-5（单聊并发重复键兜底 + 群审批 CAS + 并发拉人幂等）、BUG-6（空内容防 NPE）、
 * BUG-7（UTF-8 BOM/XML/注释 HTML 脚本检测 + 非法文件名零异常净化）。
 */
class ServerInvariantsProbeTest {

    @BeforeAll
    static void initMybatisLambdaCache() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, ImMessage.class);
        TableInfoHelper.initTableInfo(assistant, ImFriendRequest.class);
        TableInfoHelper.initTableInfo(assistant, ImFriendship.class);
        TableInfoHelper.initTableInfo(assistant, ImConversation.class);
        TableInfoHelper.initTableInfo(assistant, ImConversationMember.class);
        TableInfoHelper.initTableInfo(assistant, ImGroupJoinRequest.class);
    }

    @Test
    void regressionFix_bug3_concurrentMarkAsReadIsStrictlyMonotonicViaAtomicLua() throws Exception {
        String readKey = RedisKeys.conversationReadSeqHash(601L);
        String unreadKey = RedisKeys.userUnreadHash(100L);
        AtomicLong redisWatermark = new AtomicLong(3L);
        ConcurrentHashMap<String, String> unreadMap = new ConcurrentHashMap<>();
        AtomicBoolean legacyNonAtomicReadUsed = new AtomicBoolean(false);
        AtomicInteger luaCalls = new AtomicInteger(0);

        @SuppressWarnings("unchecked")
        HashOperations<String, Object, Object> hashOps = (HashOperations<String, Object, Object>)
                java.lang.reflect.Proxy.newProxyInstance(
                        HashOperations.class.getClassLoader(),
                        new Class<?>[]{HashOperations.class},
                        (proxy, method, args) -> {
                            String name = method.getName();
                            if ("get".equals(name) && readKey.equals(args[0])) {
                                legacyNonAtomicReadUsed.set(true);
                            }
                            if ("put".equals(name) && unreadKey.equals(args[0])) {
                                unreadMap.put(String.valueOf(args[1]), String.valueOf(args[2]));
                            }
                            if ("delete".equals(name) && unreadKey.equals(args[0])) {
                                unreadMap.remove(String.valueOf(args[1]));
                            }
                            return null;
                        }
                );

        // 模拟单线程 Redis Lua 原子语义执行 ADVANCE_READ_SEQ_SCRIPT
        StringRedisTemplate atomicRedis = new StringRedisTemplate() {
            @Override
            public <T> T execute(RedisScript<T> script, List<String> keys, Object... args) {
                luaCalls.incrementAndGet();
                long newSeq = Long.parseLong(String.valueOf(args[1]));
                synchronized (redisWatermark) {
                    long cur = redisWatermark.get();
                    if (newSeq > cur) {
                        redisWatermark.set(newSeq);
                        @SuppressWarnings("unchecked")
                        T res = (T) Long.valueOf(newSeq);
                        return res;
                    }
                    @SuppressWarnings("unchecked")
                    T res = (T) Long.valueOf(-(cur + 1L));
                    return res;
                }
            }

            @Override
            public <HK, HV> HashOperations<String, HK, HV> opsForHash() {
                @SuppressWarnings("unchecked")
                HashOperations<String, HK, HV> cast = (HashOperations<String, HK, HV>) hashOps;
                return cast;
            }

            @Override
            public Boolean expire(String key, java.time.Duration timeout) {
                return Boolean.TRUE;
            }
        };

        ImConversationMemberMapper memberMapper = mock(ImConversationMemberMapper.class);
        ImConversationMapper convMapper = mock(ImConversationMapper.class);
        ImConversation conv = new ImConversation();
        conv.setId(601L);
        conv.setCurrentSeq(20L);
        when(convMapper.selectById(601L)).thenReturn(conv);

        UnreadService svc = new UnreadService(atomicRedis, memberMapper, convMapper);

        for (int round = 0; round < 20; round++) {
            redisWatermark.set(3L);
            CountDownLatch start = new CountDownLatch(1);
            Thread tHigh = new Thread(() -> {
                try {
                    start.await();
                } catch (InterruptedException ignored) {
                }
                svc.markAsRead(100L, 601L, 10L);
            });
            Thread tLow = new Thread(() -> {
                try {
                    start.await();
                } catch (InterruptedException ignored) {
                }
                svc.markAsRead(100L, 601L, 5L);
            });
            tHigh.start();
            tLow.start();
            start.countDown();
            tHigh.join(3000);
            tLow.join(3000);

            assertEquals(10L, redisWatermark.get(), "并发 markAsRead(10,5) 后水位必须严格停留在 10，绝不倒退");
        }
        assertFalse(legacyNonAtomicReadUsed.get(), "生产路径必须走原子 Lua，不可退化为非原子 HGET");
        assertEquals(40, luaCalls.get());
        // 即使 seq=5 晚到达，基于 effectiveReadSeq=10 计算出的剩余未读仍应为 10，而非复活为 15
        svc.markAsRead(100L, 601L, 5L);
        assertEquals("10", unreadMap.get("601"));
    }

    @Test
    void regressionFix_bug3_recallMessageUsesCasAndSkipsDuplicateBroadcast() {
        ImMessageMapper messageMapper = mock(ImMessageMapper.class);
        ImConversationMapper convMapper = mock(ImConversationMapper.class);
        ConversationService convService = mock(ConversationService.class);
        MessagePushHelper pushHelper = mock(MessagePushHelper.class);
        MessageService service = new MessageService(
                messageMapper, convMapper, mock(ImUserMapper.class), mock(UserService.class),
                convService, mock(FriendService.class), mock(PresenceService.class),
                mock(SeqGeneratorService.class), mock(UnreadService.class), mock(AgentBridgeService.class),
                mock(RateLimitService.class), mock(MessageCollabService.class),
                mock(StringRedisTemplate.class), mock(RabbitTemplate.class),
                mock(TransactionTemplate.class), new ObjectMapper(), Runnable::run
        );
        service.setMessagePushHelper(pushHelper);

        ImMessage msg = new ImMessage();
        msg.setId(9001L);
        msg.setConversationId(701L);
        msg.setSenderId(1001L);
        msg.setMsgType("TEXT");
        msg.setStatus(1);
        msg.setCreatedAt(LocalDateTime.now());
        when(messageMapper.selectById(9001L)).thenReturn(msg);
        when(convService.isMember(701L, 1001L)).thenReturn(true);
        // 模拟并发竞争失败：另一请求已先一步将 status 更新为 2，本次 CAS 更新 0 行
        when(messageMapper.update(isNull(), any())).thenReturn(0);

        service.recallMessage(1001L, 9001L);

        verify(convMapper, never()).updatePreviewIfLastMessage(any(), any(), any());
        verify(pushHelper, never()).pushSyncAndCollectOffline(anyList(), any(), any());
    }

    @Test
    void regressionFix_bug4_acceptFriendRequestEnforcesCasAndBlockGuard() {
        ImFriendshipMapper friendshipMapper = mock(ImFriendshipMapper.class);
        ImFriendRequestMapper requestMapper = mock(ImFriendRequestMapper.class);
        ImUserMapper userMapper = mock(ImUserMapper.class);
        FriendService friendService = new FriendService(
                friendshipMapper, requestMapper, userMapper,
                mock(StringRedisTemplate.class), mock(MessagePushHelper.class), mock(PresenceService.class)
        );

        ImFriendRequest req = new ImFriendRequest();
        req.setId(88L);
        req.setFromUserId(2001L);
        req.setToUserId(2002L);
        req.setStatus("PENDING");

        // 场景 A：对方或己方存在拉黑关系 -> 拒绝同意，不改申请也不建好友边
        when(requestMapper.selectById(88L)).thenReturn(req);
        ImFriendship blockedEdge = new ImFriendship();
        blockedEdge.setStatus(FriendService.STATUS_BLOCKED);
        when(friendshipMapper.selectOne(any())).thenReturn(blockedEdge);
        BizException blockedEx = assertThrows(BizException.class, () -> friendService.acceptFriendRequest(2002L, 88L));
        assertEquals(ErrorCode.FORBIDDEN.getCode(), blockedEx.getCode());
        verify(requestMapper, never()).update(isNull(), any());

        // 场景 B：未拉黑但并发抢先处理（CAS 返回 0 行）-> 抛出已处理异常，不写入好友边
        when(friendshipMapper.selectOne(any())).thenReturn(null, null);
        when(requestMapper.update(isNull(), any())).thenReturn(0);
        BizException casEx = assertThrows(BizException.class, () -> friendService.acceptFriendRequest(2002L, 88L));
        assertEquals(ErrorCode.BAD_REQUEST.getCode(), casEx.getCode());
        verify(friendshipMapper, never()).insert(any(ImFriendship.class));
        verify(friendshipMapper, never()).updateById(any(ImFriendship.class));
    }

    @Test
    void regressionFix_bug5_concurrentDirectConvAndGroupReviewAreIdempotent() {
        ImConversationMapper convMapper = mock(ImConversationMapper.class);
        ImConversationMemberMapper memberMapper = mock(ImConversationMemberMapper.class);
        ImGroupJoinRequestMapper joinReqMapper = mock(ImGroupJoinRequestMapper.class);
        ImUserMapper userMapper = mock(ImUserMapper.class);
        UserService userService = mock(UserService.class);
        FriendService friendService = mock(FriendService.class);
        MessagePushHelper pushHelper = mock(MessagePushHelper.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);

        ConversationService convService = new ConversationService(
                convMapper, memberMapper, joinReqMapper, userMapper,
                userService, friendService, mock(PresenceService.class), mock(UnreadService.class),
                pushHelper, redis
        );

        // 1. 单聊并发建连命中唯一键冲突 -> 兜底复用已存在的单聊会话并取消隐藏
        ImUser target = new ImUser();
        target.setId(3002L);
        target.setNickname("Bob");
        ImConversation racedConv = new ImConversation();
        racedConv.setId(9901L);
        racedConv.setType(1);
        racedConv.setBizKey("direct:3001:3002");
        racedConv.setCurrentSeq(0L);
        when(userMapper.selectById(3002L)).thenReturn(target);
        when(convMapper.selectOne(any())).thenReturn(null, racedConv);
        when(convMapper.insert(any(ImConversation.class))).thenThrow(new DuplicateKeyException("uk_biz_key"));

        ConversationVO vo = convService.createOrGetDirectConversation(3001L, 3002L);
        assertEquals(9901L, vo.getId());
        assertEquals("Bob", vo.getTitle());

        // 2. 群入群申请并发审核 CAS 返回 0 -> 抛出已处理，绝不重复加人
        GroupGovernanceService governance = new GroupGovernanceService(
                convMapper, memberMapper, joinReqMapper, userMapper,
                userService, friendService, mock(UnreadService.class), pushHelper, redis,
                cid -> List.of(3001L)
        );
        ImConversation group = new ImConversation();
        group.setId(9902L);
        group.setType(2);
        group.setTitle("DevGroup");
        ImConversationMember admin = new ImConversationMember();
        admin.setConversationId(9902L);
        admin.setUserId(3001L);
        admin.setRole(3);
        ImGroupJoinRequest joinReq = new ImGroupJoinRequest();
        joinReq.setId(55L);
        joinReq.setConversationId(9902L);
        joinReq.setInviterId(3003L);
        joinReq.setInviteeId(3004L);
        joinReq.setStatus("PENDING");

        when(convMapper.selectById(9902L)).thenReturn(group);
        when(memberMapper.selectOne(any())).thenReturn(admin);
        when(joinReqMapper.selectById(55L)).thenReturn(joinReq);
        when(joinReqMapper.update(isNull(), any())).thenReturn(0);

        BizException reviewEx = assertThrows(BizException.class,
                () -> governance.reviewJoinRequest(3001L, 9902L, 55L, true));
        assertEquals(ErrorCode.BAD_REQUEST.getCode(), reviewEx.getCode());
        verify(memberMapper, never()).insert(any(ImConversationMember.class));

        // 3. 并发拉人命中唯一键冲突 -> 幂等返回 joinedCount=0 而非 500
        ImUser invitee = new ImUser();
        invitee.setId(3005L);
        invitee.setNickname("Charlie");
        when(userMapper.selectBatchIds(any())).thenReturn(List.of(invitee));
        when(userService.getNicknameCached(3001L)).thenReturn("Owner");
        when(memberMapper.insert(any(ImConversationMember.class))).thenThrow(new DuplicateKeyException("uk_conv_user"));

        GroupGovernanceService.InviteOutcome outcome = governance.inviteGroupMembers(3001L, 9902L, List.of(3005L));
        assertEquals(0, outcome.result().getJoinedCount());
        assertNull(outcome.systemNotice());
    }

    @Test
    void regressionFix_bug6_nullContentNeverThrowsNpeInPreviewOrPersistAgentReply() {
        MessageAttachmentHelper helper = new MessageAttachmentHelper(new ObjectMapper());
        assertEquals("", helper.buildPreview("TEXT", null));
        assertEquals("[文件] ", helper.buildPreview("FILE", null));
        assertEquals("[聊天记录] ", helper.buildPreview("FORWARD_BUNDLE", null));
        assertEquals("[通话] ", helper.buildPreview("CALL_RECORD", null));
        assertEquals("[图片]", helper.buildPreview("IMAGE", null));

        ImMessageMapper messageMapper = mock(ImMessageMapper.class);
        ImConversationMapper convMapper = mock(ImConversationMapper.class);
        ConversationService convService = mock(ConversationService.class);
        SeqGeneratorService seqGen = mock(SeqGeneratorService.class);
        TransactionTemplate txTemplate = new TransactionTemplate() {
            @Override
            public <T> T execute(TransactionCallback<T> action) {
                return action.doInTransaction(mock(TransactionStatus.class));
            }
        };
        when(seqGen.nextSeq(801L)).thenReturn(12L);
        when(convService.listMemberIds(801L)).thenReturn(List.of(1001L));
        doAnswer(inv -> {
            ImMessage m = inv.getArgument(0);
            m.setId(555L);
            return 1;
        }).when(messageMapper).insert(any(ImMessage.class));

        MessageService msgService = new MessageService(
                messageMapper, convMapper, mock(ImUserMapper.class), mock(UserService.class),
                convService, mock(FriendService.class), mock(PresenceService.class),
                seqGen, mock(UnreadService.class), mock(AgentBridgeService.class),
                mock(RateLimitService.class), mock(MessageCollabService.class),
                mock(StringRedisTemplate.class), mock(RabbitTemplate.class),
                txTemplate, new ObjectMapper(), Runnable::run
        );

        InternalAgentReplyRequest req = new InternalAgentReplyRequest();
        req.setTaskId(77L);
        req.setConversationId(801L);
        req.setContent(null);
        assertDoesNotThrow(() -> msgService.persistAgentReply(req));
    }

    @Test
    void regressionFix_bug7_textMagicBlocksBomXmlCommentHtmlAndSanitizeNeverCrashes() {
        // [FIX-BUG-7] UTF-8 BOM + XML 头 + HTML 注释混淆的脚本/SVG 必须全部拦截
        byte[] bomScript = "\uFEFF<script>alert(1)</script>".getBytes(StandardCharsets.UTF_8);
        byte[] xmlSvg = "<?xml version=\"1.0\"?><svg onload=alert(1)>".getBytes(StandardCharsets.UTF_8);
        byte[] commentHtml = "<!-- innocuous -->  <!DOCTYPE html><html></html>".getBytes(StandardCharsets.UTF_8);
        assertThrows(BizException.class, () -> FileMediaValidator.validateMagicBytes(".txt", bomScript));
        assertThrows(BizException.class, () -> FileMediaValidator.validateMagicBytes(".txt", xmlSvg));
        assertThrows(BizException.class, () -> FileMediaValidator.validateMagicBytes(".md", commentHtml));

        // 正常带注释的 Markdown / 纯文本必须放行
        byte[] benignMd = "<!-- header note -->\n# PulseIM 设计文档\nHello".getBytes(StandardCharsets.UTF_8);
        assertDoesNotThrow(() -> FileMediaValidator.validateMagicBytes(".md", benignMd));

        // Windows 非法文件名字符与路径穿越不可抛 InvalidPathException，extractExtension(null) 不可抛 NPE
        String sanitized = FileMediaValidator.sanitizeFileName("dir/evil<>:\"|?*\0name.txt");
        assertFalse(sanitized.contains("/") || sanitized.contains("\\") || sanitized.contains("<") || sanitized.contains("\0"));
        assertTrue(sanitized.endsWith(".txt"));
        assertEquals("passwd", FileMediaValidator.sanitizeFileName("../../etc/passwd"));
        assertTrue(FileMediaValidator.sanitizeFileName("..").startsWith("file_"));
        assertEquals("", FileMediaValidator.extractExtension(null));
    }
}
