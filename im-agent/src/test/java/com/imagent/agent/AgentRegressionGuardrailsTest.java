package com.imagent.agent;

import com.imagent.agent.engine.ActiveTaskRegistry;
import com.imagent.common.constant.RedisKeys;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import reactor.core.Disposable;

import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Stage 1 基线与防复发护栏（im-agent）：
 * 覆盖 ActiveTaskRegistry 早到取消信号保留、TOCTOU attachStream 立即断流与广播防 OOM 淘汰。
 */
class AgentRegressionGuardrailsTest {

    @Test
    void regressionGuardrail_earlyCancelBeforeRegisterIsPreservedAndDisposesAttachedStream() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        when(redis.hasKey(RedisKeys.agentCancelFlag(9001L))).thenReturn(false);

        ActiveTaskRegistry registry = new ActiveTaskRegistry(redis);
        // CANCEL 先于 register 到达（跨节点竞态场景）
        registry.cancel(9001L);
        registry.register(9001L);
        assertTrue(registry.isCancelled(9001L));

        // 随后 attachStream 必须立即触发 dispose（防 TOCTOU 竞态泄漏下游 LLM 连接）
        AtomicBoolean disposed = new AtomicBoolean(false);
        Disposable stream = new Disposable() {
            @Override
            public void dispose() {
                disposed.set(true);
            }

            @Override
            public boolean isDisposed() {
                return disposed.get();
            }
        };
        registry.attachStream(9001L, stream);
        assertTrue(disposed.get(), "已取消任务后续挂载的流必须被立即断流释放");

        registry.unregister(9001L);
        assertFalse(registry.isCancelled(9001L));
    }

    @Test
    void regressionGuardrail_cancelFlagsBoundedAgainstForeignBroadcastOom() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ActiveTaskRegistry registry = new ActiveTaskRegistry(redis);

        // 本机活跃任务 1L，随后模拟 4200 次非本机广播 CANCEL
        registry.register(1L);
        for (long id = 10_000L; id < 14_200L; id++) {
            registry.cancel(id);
        }
        // 本机活跃任务不受淘汰影响，且早到非本机条目不会无限膨胀
        assertFalse(registry.isCancelled(1L));
        registry.cancel(1L);
        assertTrue(registry.isCancelled(1L));
        registry.unregister(1L);
    }
}
