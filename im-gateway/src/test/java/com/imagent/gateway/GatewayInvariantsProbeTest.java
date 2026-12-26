package com.imagent.gateway;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.gateway.config.GatewayProperties;
import com.imagent.gateway.netty.LocalChannelManager;
import io.netty.channel.embedded.EmbeddedChannel;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Stage 2 隐含不变量探测与最小反例复现（im-gateway）：
 * 探测虚拟线程乱序执行 unbind 先于 bind 时，已关闭连接被永久写入 userDevicesMap 并误踢同端活连接的竞态缺陷。
 */
class GatewayInvariantsProbeTest {

    @Test
    void counterexampleProbe_closedChannelBoundAfterUnbindOvertakeLeaksAndKicksLiveSibling() {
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

        // 2. 新连接 web-ghost 握手后瞬间断开：channelInactive 派发的 unbind 抢先执行完毕，随后延迟的 bind 到达
        EmbeddedChannel ghost = new EmbeddedChannel();
        ghost.attr(LocalChannelManager.ATTR_USER_ID).set(5001L);
        ghost.attr(LocalChannelManager.ATTR_DEVICE_ID).set("web-ghost");
        ghost.attr(LocalChannelManager.ATTR_PLATFORM).set("WEB");
        ghost.close(); // 已彻底关闭
        assertFalse(ghost.isActive());

        manager.unbind(ghost); // 抢先执行（此时未绑定，no-op）
        manager.bind(5001L, ghost); // 迟到的 bind 在已关闭 channel 上执行

        // [PROBE-BUG-1] 最小反例确认：死连接不仅永久泄漏留在 onlineCount=1 中，还把活着的 web-live 顶下线了！
        System.out.printf("[STAGE2-PROBE] BUG-1 ghostLeakedOnlineCount=%d liveStillActive=%s%n",
                manager.onlineCount(), live.isActive());
        assertEquals(1, manager.onlineCount(), "Stage 2 探测确认：当前 bind 未校验 channel.isActive()，死连接永久泄漏");
        assertFalse(live.isActive(), "Stage 2 探测确认：死连接反而把健康同端连接踢下线");
    }
}
