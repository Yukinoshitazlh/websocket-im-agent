package com.imagent.gateway;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.gateway.config.GatewayProperties;
import com.imagent.gateway.netty.LocalChannelManager;
import io.netty.channel.embedded.EmbeddedChannel;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;

import org.springframework.data.redis.core.script.RedisScript;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Stage 5 回归验证（im-gateway）：
 * 验证虚拟线程乱序执行 unbind / markClosed 先于 bind 时，已关闭连接绝不会泄漏到 userDevicesMap，
 * 也不会写入 Redis 路由或误踢健康同端连接（修复 BUG-1）。
 */
class GatewayInvariantsProbeTest {

    @Test
    @SuppressWarnings("unchecked")
    void regressionFix_bug1_closedOrMarkedChannelNeverLeaksOrKicksLiveSibling() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        GatewayProperties props = new GatewayProperties();
        props.setNodeId("gw-probe");
        LocalChannelManager manager = new LocalChannelManager(redis, props, new ObjectMapper());

        // 1. 已有健康活跃的同平台设备 web-live
        EmbeddedChannel live = new EmbeddedChannel();
        live.attr(LocalChannelManager.ATTR_USER_ID).set(5001L);
        live.attr(LocalChannelManager.ATTR_DEVICE_ID).set("web-live");
        live.attr(LocalChannelManager.ATTR_PLATFORM).set("WEB");
        manager.bind(5001L, live);
        assertEquals(1, manager.onlineCount());

        // 2. 新连接 web-ghost 握手后瞬间断开：unbind 抢先于 bind 执行
        EmbeddedChannel ghost = new EmbeddedChannel();
        ghost.attr(LocalChannelManager.ATTR_USER_ID).set(5001L);
        ghost.attr(LocalChannelManager.ATTR_DEVICE_ID).set("web-ghost");
        ghost.attr(LocalChannelManager.ATTR_PLATFORM).set("WEB");
        ghost.close();
        assertFalse(ghost.isActive());

        manager.unbind(ghost);
        manager.bind(5001L, ghost);

        // 3. 另一连接仅在 EventLoop 被 markClosed（尚未完成底层 close），迟到的 bind 亦必须放弃
        EmbeddedChannel closingGhost = new EmbeddedChannel();
        closingGhost.attr(LocalChannelManager.ATTR_USER_ID).set(5001L);
        closingGhost.attr(LocalChannelManager.ATTR_DEVICE_ID).set("web-closing");
        closingGhost.attr(LocalChannelManager.ATTR_PLATFORM).set("WEB");
        manager.markClosed(closingGhost);
        manager.bind(5001L, closingGhost);

        // [FIX-BUG-1] 健康同端连接完好无损，死连接零泄漏，且 Redis upsert 仅被 live 触发 1 次
        assertEquals(1, manager.onlineCount());
        assertTrue(live.isActive(), "健康同端设备绝不可被已关闭的迟到连接顶下线");
        verify(redis, times(1)).execute(any(RedisScript.class), anyList(), any(), any(), any(), any(), any());

        live.finishAndReleaseAll();
        closingGhost.finishAndReleaseAll();
    }
}
