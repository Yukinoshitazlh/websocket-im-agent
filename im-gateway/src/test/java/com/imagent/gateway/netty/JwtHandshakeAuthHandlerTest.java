package com.imagent.gateway.netty;

import com.imagent.common.constant.RedisKeys;
import com.imagent.common.security.JwtTokenUtil;
import com.imagent.gateway.config.GatewayProperties;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.DefaultFullHttpRequest;
import io.netty.handler.codec.http.FullHttpRequest;
import io.netty.handler.codec.http.FullHttpResponse;
import io.netty.handler.codec.http.HttpHeaderNames;
import io.netty.handler.codec.http.HttpMethod;
import io.netty.handler.codec.http.HttpResponseStatus;
import io.netty.handler.codec.http.HttpVersion;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class JwtHandshakeAuthHandlerTest {

    @Mock
    private StringRedisTemplate redisTemplate;
    @Mock
    private ValueOperations<String, String> valueOps;

    private GatewayProperties properties;
    private JwtHandshakeAuthHandler handler;

    @BeforeEach
    void setUp() {
        properties = new GatewayProperties();
        properties.setWsPath("/ws");
        properties.setAllowLegacyQueryToken(false);
        properties.setAllowedOrigins("https://chat.example.com,http://tauri.localhost");
        JwtTokenUtil jwtTokenUtil = new JwtTokenUtil("unit-test-jwt-secret-key-at-least-32-bytes!", 3600);
        handler = new JwtHandshakeAuthHandler(jwtTokenUtil, properties, redisTemplate);
    }

    @Test
    void shouldRejectNonUpgradeRequestBeforeConsumingTicket() {
        EmbeddedChannel channel = new EmbeddedChannel(handler);
        FullHttpRequest req = new DefaultFullHttpRequest(HttpVersion.HTTP_1_1, HttpMethod.GET, "/ws?ticket=abc");

        channel.writeInbound(req);
        FullHttpResponse resp = channel.readOutbound();

        assertNotNull(resp);
        assertEquals(HttpResponseStatus.BAD_REQUEST, resp.status());
        verify(redisTemplate, never()).opsForValue();
        resp.release();
    }

    @Test
    void shouldRejectDisallowedOriginToPreventCswsh() {
        EmbeddedChannel channel = new EmbeddedChannel(handler);
        FullHttpRequest req = new DefaultFullHttpRequest(HttpVersion.HTTP_1_1, HttpMethod.GET, "/ws?ticket=abc");
        req.headers().set(HttpHeaderNames.UPGRADE, "websocket");
        req.headers().set(HttpHeaderNames.ORIGIN, "https://evil.attacker.com");

        channel.writeInbound(req);
        FullHttpResponse resp = channel.readOutbound();

        assertNotNull(resp);
        assertEquals(HttpResponseStatus.FORBIDDEN, resp.status());
        verify(redisTemplate, never()).opsForValue();
        resp.release();
    }

    @Test
    void shouldRejectRevokedDeviceEvenWhenTicketExists() {
        when(redisTemplate.opsForValue()).thenReturn(valueOps);
        when(valueOps.getAndDelete(RedisKeys.wsTicket("tk-revoked")))
                .thenReturn("2001|dev-1|WEB|Chrome");
        when(redisTemplate.hasKey(RedisKeys.revokedDevice(2001L, "dev-1"))).thenReturn(true);

        EmbeddedChannel channel = new EmbeddedChannel(handler);
        FullHttpRequest req = new DefaultFullHttpRequest(HttpVersion.HTTP_1_1, HttpMethod.GET, "/ws?ticket=tk-revoked");
        req.headers().set(HttpHeaderNames.UPGRADE, "websocket");
        req.headers().set(HttpHeaderNames.ORIGIN, "https://chat.example.com");

        channel.writeInbound(req);
        FullHttpResponse resp = channel.readOutbound();

        assertNotNull(resp);
        assertEquals(HttpResponseStatus.UNAUTHORIZED, resp.status());
        resp.release();
    }

    @Test
    void shouldAcceptValidTicketStripQueryAndPopulateChannelAttrs() {
        when(redisTemplate.opsForValue()).thenReturn(valueOps);
        when(valueOps.getAndDelete(RedisKeys.wsTicket("tk-ok")))
                .thenReturn("2001|dev-desk|DESKTOP|PulseIM");
        when(redisTemplate.hasKey(RedisKeys.revokedDevice(2001L, "dev-desk"))).thenReturn(false);
        when(valueOps.get(RedisKeys.userTokenVersion(2001L))).thenReturn("1:1");

        EmbeddedChannel channel = new EmbeddedChannel(handler);
        FullHttpRequest req = new DefaultFullHttpRequest(HttpVersion.HTTP_1_1, HttpMethod.GET, "/ws?ticket=tk-ok");
        req.headers().set(HttpHeaderNames.UPGRADE, "websocket");
        req.headers().set(HttpHeaderNames.ORIGIN, "http://tauri.localhost");

        channel.writeInbound(req);
        FullHttpRequest forwarded = channel.readInbound();

        assertNotNull(forwarded);
        assertEquals("/ws", forwarded.uri());
        assertEquals(2001L, channel.attr(LocalChannelManager.ATTR_USER_ID).get());
        assertEquals("dev-desk", channel.attr(LocalChannelManager.ATTR_DEVICE_ID).get());
        assertEquals("DESKTOP", channel.attr(LocalChannelManager.ATTR_PLATFORM).get());
        assertNull(channel.pipeline().get(JwtHandshakeAuthHandler.class));
        forwarded.release();
    }

    @Test
    void shouldRejectLegacyTokenWhenDisabled() {
        EmbeddedChannel channel = new EmbeddedChannel(handler);
        FullHttpRequest req = new DefaultFullHttpRequest(HttpVersion.HTTP_1_1, HttpMethod.GET, "/ws?token=legacy-jwt");
        req.headers().set(HttpHeaderNames.UPGRADE, "websocket");

        channel.writeInbound(req);
        FullHttpResponse resp = channel.readOutbound();

        assertNotNull(resp);
        assertEquals(HttpResponseStatus.UNAUTHORIZED, resp.status());
        verify(valueOps, never()).get(anyString());
        resp.release();
    }
}
