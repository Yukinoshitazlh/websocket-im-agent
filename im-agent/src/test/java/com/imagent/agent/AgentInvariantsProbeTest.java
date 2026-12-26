package com.imagent.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.agent.config.AgentProperties;
import com.imagent.agent.engine.ActiveTaskRegistry;
import com.imagent.agent.engine.LlmStreamClient;
import com.imagent.agent.engine.LlmTurnResult;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Stage 5 回归验证（im-agent）：
 * 验证上游 SSE 在极短时间内发射 2,500 个分片打满 2048 有界队列后正常结束，
 * LlmStreamClient 绝不会丢失终止信号而假性超时（修复 BUG-8）。
 */
class AgentInvariantsProbeTest {

    @Test
    void regressionFix_bug8_llmStreamTerminatesCleanlyWhenBoundedQueueSaturates() {
        // 构造一次发射 2,500 条 SSE 分片 + [DONE] 的内存流，超过 LlmStreamClient 2048 队列上限
        int totalEvents = 2500;
        StringBuilder ssePayload = new StringBuilder(totalEvents * 64);
        for (int i = 0; i < totalEvents; i++) {
            ssePayload.append("data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\n");
        }
        ssePayload.append("data: [DONE]\n\n");
        String bodyStr = ssePayload.toString();

        WebClient fakeWebClient = WebClient.builder()
                .exchangeFunction(req -> Mono.just(
                        ClientResponse.create(HttpStatus.OK)
                                .header(HttpHeaders.CONTENT_TYPE, MediaType.TEXT_EVENT_STREAM_VALUE)
                                .body(bodyStr)
                                .build()
                ))
                .build();

        AgentProperties props = new AgentProperties();
        props.setLlmBaseUrl("https://api.example.com/v1");
        props.setLlmApiKey("sk-test-saturated-queue-key");
        props.setLlmModel("test-model");
        props.setStepTimeoutSeconds(10);

        ActiveTaskRegistry registry = new ActiveTaskRegistry(mock(StringRedisTemplate.class));
        registry.register(90001L);
        LlmStreamClient client = new LlmStreamClient(fakeWebClient, props, registry, new ObjectMapper());

        AtomicInteger deltaCount = new AtomicInteger(0);
        // 修复前：队列满时 offer(SSE_END_MARKER) 返回 false 丢弃终止信号，此处必挂死 10 秒后抛超时异常
        // 修复后：依靠 streamEnded + 有界轮询切片在毫秒级无损排空并正常结束
        LlmTurnResult result = assertTimeoutPreemptively(Duration.ofSeconds(5), () ->
                client.streamTurn(
                        90001L,
                        List.of(Map.of("role", "user", "content", "hello")),
                        List.of(),
                        delta -> deltaCount.incrementAndGet()
                )
        );
        registry.unregister(90001L);

        assertFalse(result.isAborted());
        assertTrue(deltaCount.get() > 0, "必须正常消费到上游流式分片");
        assertEquals(deltaCount.get(), result.getText().length());
    }
}
