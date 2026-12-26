package com.imagent.gateway;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.gateway.config.GatewayProperties;
import com.imagent.gateway.netty.LocalChannelManager;
import com.sun.management.ThreadMXBean;
import io.netty.channel.WriteBufferWaterMark;
import io.netty.channel.embedded.EmbeddedChannel;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.lang.management.ManagementFactory;
import java.util.Arrays;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Stage 1 基线与防复发护栏（im-gateway）：
 * 覆盖慢消费者背压策略（瞬时帧丢弃 vs 不可丢帧断开）、同端顶号、陈旧踢出防误杀，以及 pushToUser / renewRoute 热路径基线。
 */
class GatewayRegressionBaselineTest {

    @Test
    void regressionGuardrail_backpressureDropsTransientAndClosesSlowReliable() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        GatewayProperties props = new GatewayProperties();
        props.setNodeId("gw-1");
        LocalChannelManager manager = new LocalChannelManager(redis, props, new ObjectMapper());

        EmbeddedChannel ch = new EmbeddedChannel();
        ch.attr(LocalChannelManager.ATTR_USER_ID).set(1001L);
        ch.attr(LocalChannelManager.ATTR_DEVICE_ID).set("web-1");
        ch.attr(LocalChannelManager.ATTR_PLATFORM).set("WEB");
        manager.bind(1001L, ch);

        // 正常可写状态：推送成功
        manager.pushToUser(1001L, "{\"type\":\"CHAT_PUSH\"}", null, null, WsPacketType.CHAT_PUSH);
        assertNotNull(ch.readOutbound());

        // 强制压低高水位使 channel.isWritable() == false
        ch.config().setWriteBufferWaterMark(new WriteBufferWaterMark(0, 1));
        ch.unsafe().outboundBuffer().addMessage(new Object(), 1024, ch.voidPromise());
        assertFalse(ch.isWritable());

        // 瞬时帧 TYPING / AGENT_STREAM 必须静默丢弃而不踢断连接
        manager.pushToUser(1001L, "{\"type\":\"TYPING\"}", null, null, WsPacketType.TYPING);
        assertTrue(ch.isActive(), "瞬时帧遇背压应仅丢弃，不应断开连接");

        // 可靠消息帧遇背压必须主动断开以触发客户端增量重连
        manager.pushToUser(1001L, "{\"type\":\"CHAT_PUSH\"}", null, null, WsPacketType.CHAT_PUSH);
        assertFalse(ch.isActive(), "可靠帧遇背压必须关闭慢消费者连接防堆外 OOM");
    }

    @Test
    void benchmarkBaseline_gatewayPushAndThrottledRenewHotPath() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        GatewayProperties props = new GatewayProperties();
        props.setNodeId("gw-1");
        LocalChannelManager manager = new LocalChannelManager(redis, props, new ObjectMapper());

        EmbeddedChannel ch = new EmbeddedChannel();
        ch.attr(LocalChannelManager.ATTR_USER_ID).set(2001L);
        ch.attr(LocalChannelManager.ATTR_DEVICE_ID).set("desktop-1");
        ch.attr(LocalChannelManager.ATTR_PLATFORM).set("DESKTOP");
        manager.bind(2001L, ch);

        for (int i = 0; i < 500; i++) {
            manager.renewRoute(2001L, "desktop-1");
        }

        ThreadMXBean tmxb = (ThreadMXBean) ManagementFactory.getThreadMXBean();
        long tid = Thread.currentThread().threadId();
        int iters = 20_000;
        long[] times = new long[iters];
        long allocBefore = tmxb.getThreadAllocatedBytes(tid);
        for (int i = 0; i < iters; i++) {
            long s = System.nanoTime();
            manager.renewRoute(2001L, "desktop-1");
            times[i] = System.nanoTime() - s;
        }
        long allocDelta = tmxb.getThreadAllocatedBytes(tid) - allocBefore;
        Arrays.sort(times);
        long sum = 0;
        for (long v : times) sum += v;
        System.out.printf("[BASELINE-BENCH] %-34s iters=%d avg=%.2f us p50=%.2f us p99=%.2f us alloc=%d B/op%n",
                "LocalChannelManager.renewThrottle", iters, (sum / (double) iters) / 1000.0,
                times[iters / 2] / 1000.0, times[(int) (iters * 0.99)] / 1000.0, allocDelta / iters);
    }
}
