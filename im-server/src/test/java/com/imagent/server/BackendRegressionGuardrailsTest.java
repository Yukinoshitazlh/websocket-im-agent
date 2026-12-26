package com.imagent.server;

import com.imagent.common.constant.MqConstants;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.server.common.TxAfterCommit;
import com.imagent.server.config.StorageProperties;
import com.imagent.server.entity.ImConversation;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImConversationMemberMapper;
import com.imagent.server.mapper.ImFileObjectMapper;
import com.imagent.server.service.FileStorageService;
import com.imagent.server.service.MessagePushHelper;
import com.imagent.server.service.PresenceService;
import com.imagent.server.service.UnreadService;
import com.sun.management.ThreadMXBean;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.data.redis.core.HashOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.lang.management.ManagementFactory;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Stage 1 基线与防复发护栏（im-server）：
 * 覆盖历史修复回归点（已读水位钳制防投毒、文件魔数与路径遍历防线、TxAfterCommit 语义、Presence 隐身策略、跨网关推送路由聚合）
 * 并记录 im-server 关键热路径的延迟与内存分配基线。
 */
class BackendRegressionGuardrailsTest {

    @Test
    void regressionGuardrail_unreadClampsClientPoisonedReadSeq() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        HashOperations<String, Object, Object> hashOps = mock(HashOperations.class);
        when(redis.opsForHash()).thenReturn(hashOps);
        when(hashOps.get(anyString(), any())).thenReturn("5");

        ImConversationMemberMapper memberMapper = mock(ImConversationMemberMapper.class);
        ImConversationMapper convMapper = mock(ImConversationMapper.class);
        ImConversation conv = new ImConversation();
        conv.setId(501L);
        conv.setCurrentSeq(10L);
        when(convMapper.selectById(501L)).thenReturn(conv);

        UnreadService unreadService = new UnreadService(redis, memberMapper, convMapper);
        // 客户端恶意上报 readSeq = 999999，必须被钳制到 currentSeq = 10
        boolean advanced = unreadService.markAsRead(100L, 501L, 999_999L);

        assertTrue(advanced);
        verify(memberMapper).advanceLastReadSeq(501L, 100L, 10L);
        verify(hashOps).put(RedisKeys.conversationReadSeqHash(501L), "100", "10");
        verify(hashOps).delete(RedisKeys.userUnreadHash(100L), "501");
    }

    @Test
    void regressionGuardrail_fileStorageBlocksPathTraversalAndHtmlDisguisedAsText(@TempDir Path tempDir) throws Exception {
        ImFileObjectMapper mapper = mock(ImFileObjectMapper.class);
        StorageProperties props = new StorageProperties();
        props.setMode("LOCAL");
        props.setLocalDir(tempDir.toString());
        FileStorageService storage = new FileStorageService(mapper, props);

        // 路径穿越与非法后缀必须直接拒绝
        assertThrows(BizException.class, () -> storage.resolveLocalFile("20261226", "../secret.txt"));
        assertThrows(BizException.class, () -> storage.resolveLocalFile("../etc", "passwd"));
        assertThrows(BizException.class, () -> storage.resolveLocalFile("20261226", "evil.html"));
        assertThrows(BizException.class, () -> storage.resolveLocalFile("20261226", "evil.svg"));

        // 合法本地文件可解析
        Path dayDir = tempDir.resolve("20261226");
        Files.createDirectories(dayDir);
        Path safeFile = dayDir.resolve("safe_01.txt");
        Files.writeString(safeFile, "hello pulseim", StandardCharsets.UTF_8);
        assertEquals(safeFile.toAbsolutePath().normalize(), storage.resolveLocalFile("20261226", "safe_01.txt"));
    }

    @Test
    void regressionGuardrail_txAfterCommitExecutesImmediatelyOutsideTxAndDefersInsideTx() {
        AtomicBoolean ranOutside = new AtomicBoolean(false);
        TxAfterCommit.run(() -> ranOutside.set(true));
        assertTrue(ranOutside.get(), "无事务上下文时必须立即同步执行");

        TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            AtomicBoolean ranInside = new AtomicBoolean(false);
            TxAfterCommit.run(() -> ranInside.set(true));
            assertFalse(ranInside.get(), "事务未提交前绝不可提前执行缓存失效或推送");
            TransactionSynchronizationManager.getSynchronizations().forEach(s -> s.afterCommit());
            assertTrue(ranInside.get(), "事务提交后必须触发回调");
        } finally {
            TransactionSynchronizationManager.setActualTransactionActive(false);
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void regressionGuardrail_presencePolicyModesStrictSemantics() {
        PresenceService.UserPresencePolicy all = new PresenceService.UserPresencePolicy("ALL", Set.of(), Set.of());
        PresenceService.UserPresencePolicy none = new PresenceService.UserPresencePolicy("NONE", Set.of(), Set.of());
        PresenceService.UserPresencePolicy except = new PresenceService.UserPresencePolicy("EXCEPT", Set.of(20L), Set.of());
        PresenceService.UserPresencePolicy only = new PresenceService.UserPresencePolicy("ONLY", Set.of(), Set.of(30L));

        assertFalse(all.isStealthTo(10L, 20L));
        assertTrue(none.isStealthTo(10L, 20L));
        assertFalse(none.isStealthTo(10L, 10L), "自己对自己永不隐身");
        assertTrue(except.isStealthTo(10L, 20L));
        assertFalse(except.isStealthTo(10L, 30L));
        assertTrue(only.isStealthTo(10L, 20L));
        assertFalse(only.isStealthTo(10L, 30L));
        assertTrue(except.isStealthInMembers(10L, List.of(10L, 20L, 30L)));
        assertFalse(except.isStealthInMembers(10L, List.of(10L, 30L)));
    }

    @Test
    void benchmarkBaseline_imServerPushRoutingHotPath() {
        int memberCount = 100;
        List<Long> members = new ArrayList<>(memberCount);
        List<String> routes = new ArrayList<>(memberCount);
        for (int i = 0; i < memberCount; i++) {
            members.add(10_000L + i);
            routes.add(i % 5 == 0 ? null : (i % 3 == 0 ? "gateway-1,gateway-2" : "gateway-" + (1 + (i % 2))));
        }

        // 使用零 Mockito 录制开销的轻量测试桩，确保精确测量生产代码本身的耗时与堆分配
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> stubValueOps = (ValueOperations<String, String>) java.lang.reflect.Proxy.newProxyInstance(
                ValueOperations.class.getClassLoader(),
                new Class<?>[]{ValueOperations.class},
                (proxy, method, args) -> "multiGet".equals(method.getName()) ? routes : null
        );
        StringRedisTemplate stubRedis = new StringRedisTemplate() {
            @Override
            public ValueOperations<String, String> opsForValue() {
                return stubValueOps;
            }
        };
        int[] sendCount = new int[1];
        RabbitTemplate stubRabbit = new RabbitTemplate() {
            @Override
            public void convertAndSend(String exchange, String routingKey, Object object) {
                if (MqConstants.PUSH_EXCHANGE.equals(exchange)) {
                    sendCount[0]++;
                }
            }
        };

        MessagePushHelper pushHelper = new MessagePushHelper(stubRedis, stubRabbit, Runnable::run);
        WsPacket<Map<String, Object>> pkt = WsPacket.of(WsPacketType.TYPING, Map.of("typing", true));

        // Warmup
        for (int i = 0; i < 500; i++) {
            pushHelper.pushSync(members, pkt);
        }
        sendCount[0] = 0;

        ThreadMXBean tmxb = (ThreadMXBean) ManagementFactory.getThreadMXBean();
        long tid = Thread.currentThread().threadId();
        int iters = 5000;
        long[] times = new long[iters];
        long allocBefore = tmxb.getThreadAllocatedBytes(tid);
        for (int i = 0; i < iters; i++) {
            long s = System.nanoTime();
            pushHelper.pushSync(members, pkt);
            times[i] = System.nanoTime() - s;
        }
        long allocDelta = tmxb.getThreadAllocatedBytes(tid) - allocBefore;
        Arrays.sort(times);
        long sum = 0;
        for (long v : times) sum += v;
        System.out.printf("[BASELINE-BENCH] %-34s iters=%d avg=%.2f us p50=%.2f us p99=%.2f us alloc=%d B/op%n",
                "MessagePushHelper.pushSync(100u)", iters, (sum / (double) iters) / 1000.0,
                times[iters / 2] / 1000.0, times[(int) (iters * 0.99)] / 1000.0, allocDelta / iters);

        assertEquals(iters * 2, sendCount[0]);
    }
}
