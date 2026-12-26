package com.imagent.gateway.netty;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.gateway.config.GatewayProperties;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

@ExtendWith(MockitoExtension.class)
class LocalChannelManagerTest {

    @Mock
    private StringRedisTemplate redisTemplate;

    private LocalChannelManager manager;

    @BeforeEach
    void setUp() {
        GatewayProperties props = new GatewayProperties();
        props.setNodeId("gateway-test-1");
        manager = new LocalChannelManager(redisTemplate, props, new ObjectMapper());
    }

    private EmbeddedChannel createChannel(Long userId, String deviceId, String platform) {
        EmbeddedChannel ch = new EmbeddedChannel();
        ch.attr(LocalChannelManager.ATTR_USER_ID).set(userId);
        ch.attr(LocalChannelManager.ATTR_DEVICE_ID).set(deviceId);
        ch.attr(LocalChannelManager.ATTR_PLATFORM).set(platform);
        ch.attr(LocalChannelManager.ATTR_DEVICE_NAME).set(platform + "-Client");
        return ch;
    }

    @Test
    void shouldAllowCrossPlatformCoexistenceAndKickSamePlatform() {
        EmbeddedChannel desktop = createChannel(1001L, "desk-1", "DESKTOP");
        EmbeddedChannel webOld = createChannel(1001L, "web-1", "WEB");
        EmbeddedChannel webNew = createChannel(1001L, "web-2", "WEB");

        manager.bind(1001L, desktop);
        manager.bind(1001L, webOld);
        assertEquals(2, manager.onlineCount());

        // 同平台新 WEB 建连应踢掉旧 WEB，但不影响 DESKTOP
        manager.bind(1001L, webNew);
        assertEquals(2, manager.onlineCount());
        assertTrue(desktop.isActive());
        assertFalse(webOld.isActive());
        assertTrue(webNew.isActive());

        Object kickFrame = webOld.readOutbound();
        assertNotNull(kickFrame);
        if (kickFrame instanceof TextWebSocketFrame tf) {
            assertTrue(tf.text().contains("FORCE_LOGOUT"));
            tf.release();
        }
        desktop.finishAndReleaseAll();
        webNew.finishAndReleaseAll();
    }

    @Test
    void shouldIgnoreStaleForceLogoutOlderThanChannelConnectionTime() {
        EmbeddedChannel ch = createChannel(2002L, "web-fresh", "WEB");
        manager.bind(2002L, ch);
        long connectedAt = ch.attr(LocalChannelManager.ATTR_CONNECTED_AT).get();

        // 早于建连时间的陈旧 FORCE_LOGOUT 不应误踢新连接
        manager.forceDisconnect(2002L, "web-fresh", "{\"type\":\"FORCE_LOGOUT\"}", connectedAt - 5000L);
        assertTrue(ch.isActive());
        assertEquals(1, manager.onlineCount());

        // 晚于建连时间的合法 FORCE_LOGOUT 应立即踢下线
        manager.forceDisconnect(2002L, "web-fresh", "{\"type\":\"FORCE_LOGOUT\"}", connectedAt + 100L);
        assertFalse(ch.isActive());
        assertEquals(0, manager.onlineCount());
    }

    @Test
    @SuppressWarnings("unchecked")
    void shouldThrottleRouteRenewalWithinFifteenSeconds() {
        EmbeddedChannel ch = createChannel(3003L, "dev-throttle", "WEB");
        manager.bind(3003L, ch);
        // bind 触发 1 次 upsertDeviceRoute，紧接着 15 秒内 shouldRenewRoute 应返回 false 且 renewRoute 被节流跳过
        assertFalse(manager.shouldRenewRoute(ch));
        manager.renewRoute(3003L, "dev-throttle");
        manager.renewRoute(3003L, "dev-throttle");
        // 超过 15 秒节流窗后 shouldRenewRoute 返回 true
        ch.attr(LocalChannelManager.ATTR_LAST_RENEW_MS).set(System.currentTimeMillis() - 16_000L);
        assertTrue(manager.shouldRenewRoute(ch));

        verify(redisTemplate, times(1)).execute(
                any(RedisScript.class), anyList(),
                any(), any(), any(), any(), any());
        ch.finishAndReleaseAll();
    }
}
