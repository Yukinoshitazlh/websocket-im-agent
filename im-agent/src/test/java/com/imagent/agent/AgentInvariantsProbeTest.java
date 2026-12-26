package com.imagent.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.agent.config.AgentProperties;
import com.imagent.agent.engine.ActiveTaskRegistry;
import com.imagent.agent.engine.LlmStreamClient;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.web.reactive.function.client.WebClient;

import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Stage 2 隐含不变量探测与最小反例复现（im-agent）：
 * 验证有界队列满时非阻塞 offer(END_MARKER) 丢弃终止信号的数学反例（对应 LlmStreamClient.callOpenAiCompatibleStream）。
 */
class AgentInvariantsProbeTest {

    @Test
    void counterexampleProbe_boundedQueueOfferDropsEndMarkerWhenSaturated() {
        // [PROBE-BUG-8] 与 LlmStreamClient 完全一致的有界容量 2048 队列模型
        BlockingQueue<String> queue = new LinkedBlockingQueue<>(2048);
        for (int i = 0; i < 2048; i++) {
            assertTrue(queue.offer("chunk-" + i));
        }
        // 当队列恰好饱和时，doFinally / onComplete / cancelHandle 调用 offer(SSE_END_MARKER) 会静默返回 false！
        boolean markerEnqueued = queue.offer("\0__PULSEIM_SSE_END__");
        System.out.println("[STAGE2-PROBE] BUG-8 endMarkerEnqueuedWhenFull=" + markerEnqueued);
        assertFalse(markerEnqueued,
                "Stage 2 探测确认：有界队列饱和时 offer(SSE_END_MARKER) 丢弃终止哨兵，导致消费线程空等至超时");

        // 同时验证本地仿真模式在无 API Key 时的基础属性（不可空结果）
        AgentProperties props = new AgentProperties();
        props.setLlmApiKey("");
        ActiveTaskRegistry registry = new ActiveTaskRegistry(mock(StringRedisTemplate.class));
        LlmStreamClient client = new LlmStreamClient(WebClient.builder().build(), props, registry, new ObjectMapper());
        assertNotNull(client);
    }
}
