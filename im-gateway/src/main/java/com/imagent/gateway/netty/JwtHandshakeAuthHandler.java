package com.imagent.gateway.netty;

import com.imagent.common.constant.RedisKeys;
import com.imagent.common.security.JwtTokenUtil;
import com.imagent.gateway.config.GatewayProperties;
import io.jsonwebtoken.Claims;
import io.netty.buffer.Unpooled;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandler;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.handler.codec.http.DefaultFullHttpResponse;
import io.netty.handler.codec.http.FullHttpRequest;
import io.netty.handler.codec.http.HttpHeaderNames;
import io.netty.handler.codec.http.HttpMethod;
import io.netty.handler.codec.http.HttpResponseStatus;
import io.netty.handler.codec.http.HttpVersion;
import io.netty.handler.codec.http.QueryStringDecoder;
import io.netty.util.ReferenceCountUtil;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;

/**
 * WebSocket 握手前鉴权处理器（v2.0 加固版）：
 * 1. 优先校验 30 秒一次性短期票据 ?ticket=...，使用 Redis GETDEL 原子消费，彻底杜绝长期 JWT 泄露进网关/Nginx 访问日志；
 * 2. 仅在 allowLegacyQueryToken=true（本地开发/压测）时向后兼容 ?token=...，并同步校验 Redis TokenVersion 缓存。
 */
@Slf4j
@Component
@ChannelHandler.Sharable
@RequiredArgsConstructor
public class JwtHandshakeAuthHandler extends ChannelInboundHandlerAdapter {

    private final JwtTokenUtil jwtTokenUtil;
    private final GatewayProperties properties;
    private final StringRedisTemplate redisTemplate;

    @Override
    public void channelRead(ChannelHandlerContext ctx, Object msg) {
        if (!(msg instanceof FullHttpRequest request)) {
            ctx.fireChannelRead(msg);
            return;
        }

        boolean handedOff = false;
        try {
            QueryStringDecoder decoder = new QueryStringDecoder(request.uri());
            if (!properties.getWsPath().equals(decoder.path())) {
                sendReject(ctx, request, HttpResponseStatus.UNAUTHORIZED, "Invalid WebSocket path");
                handedOff = true;
                return;
            }

            // 先校验 WebSocket Upgrade 请求形态，避免非升级探针提前消耗 30s 一次性票据
            String upgrade = request.headers().get(HttpHeaderNames.UPGRADE);
            if (!HttpMethod.GET.equals(request.method()) || upgrade == null || !"websocket".equalsIgnoreCase(upgrade.trim())) {
                sendReject(ctx, request, HttpResponseStatus.BAD_REQUEST, "WebSocket upgrade required");
                handedOff = true;
                return;
            }

            // 若配置了 Origin 白名单，校验跨站 WebSocket 劫持（CSWSH）
            List<String> allowedOrigins = properties.resolveAllowedOriginList();
            if (!allowedOrigins.isEmpty()) {
                String origin = request.headers().get(HttpHeaderNames.ORIGIN);
                if (origin != null && !origin.isBlank() && !isAllowedOrigin(origin.trim(), allowedOrigins)) {
                    log.warn("拒绝非法 Origin 的 WebSocket 握手: origin={}", origin);
                    sendReject(ctx, request, HttpResponseStatus.FORBIDDEN, "Origin not allowed");
                    handedOff = true;
                    return;
                }
            }

            TicketIdentity identity;
            List<String> tickets = decoder.parameters().get("ticket");
            if (tickets != null && !tickets.isEmpty() && !tickets.get(0).isBlank()) {
                identity = consumeWsTicket(tickets.get(0).trim());
                if (identity == null) {
                    log.warn("WebSocket 一次性票据无效、已过期或账号/设备已吊销");
                    sendReject(ctx, request, HttpResponseStatus.UNAUTHORIZED, "Invalid or expired ws ticket");
                    handedOff = true;
                    return;
                }
            } else if (properties.isAllowLegacyQueryToken()) {
                List<String> tokens = decoder.parameters().get("token");
                if (tokens == null || tokens.isEmpty() || tokens.get(0).isBlank()) {
                    sendReject(ctx, request, HttpResponseStatus.UNAUTHORIZED, "Missing ticket or token");
                    handedOff = true;
                    return;
                }
                identity = verifyLegacyJwt(tokens.get(0).trim());
                if (identity == null) {
                    sendReject(ctx, request, HttpResponseStatus.UNAUTHORIZED, "Invalid or expired token");
                    handedOff = true;
                    return;
                }
            } else {
                sendReject(ctx, request, HttpResponseStatus.UNAUTHORIZED, "Missing ws ticket");
                handedOff = true;
                return;
            }

            ctx.channel().attr(LocalChannelManager.ATTR_USER_ID).set(identity.userId());
            if (identity.deviceId() != null && !identity.deviceId().isBlank()) {
                ctx.channel().attr(LocalChannelManager.ATTR_DEVICE_ID).set(identity.deviceId());
            }
            if (identity.platform() != null && !identity.platform().isBlank()) {
                ctx.channel().attr(LocalChannelManager.ATTR_PLATFORM).set(identity.platform());
            }
            if (identity.deviceName() != null && !identity.deviceName().isBlank()) {
                ctx.channel().attr(LocalChannelManager.ATTR_DEVICE_NAME).set(identity.deviceName());
            }
            // 剥离 query 参数，确保后续 WebSocketServerProtocolHandler 精确匹配 /ws
            request.setUri(properties.getWsPath());
            handedOff = true;
            ctx.fireChannelRead(request);
            ctx.pipeline().remove(this);
        } finally {
            if (!handedOff) {
                ReferenceCountUtil.release(request);
            }
        }
    }

    private boolean isAllowedOrigin(String origin, List<String> allowedOrigins) {
        String norm = origin.toLowerCase(Locale.ROOT);
        for (String allowed : allowedOrigins) {
            if ("*".equals(allowed) || norm.equals(allowed.toLowerCase(Locale.ROOT))) {
                return true;
            }
        }
        return false;
    }

    private record TicketIdentity(Long userId, String deviceId, String platform, String deviceName) {
    }

    private TicketIdentity consumeWsTicket(String ticket) {
        try {
            String raw = redisTemplate.opsForValue().getAndDelete(RedisKeys.wsTicket(ticket));
            if (raw == null || raw.isBlank()) {
                return null;
            }
            String[] parts = raw.split("\\|", 4);
            Long userId = Long.valueOf(parts[0].trim());
            String deviceId = parts.length > 1 ? parts[1].trim() : null;
            String platform = parts.length > 2 ? parts[2].trim() : "WEB";
            String deviceName = parts.length > 3 ? parts[3].trim() : "";

            // 票据 30s 有效期内也二次核验账号封禁与单设备吊销状态
            if (isDeviceRevoked(userId, deviceId) || isAccountDisabledInCache(userId)) {
                return null;
            }
            return new TicketIdentity(userId, deviceId, platform, deviceName);
        } catch (Exception e) {
            log.warn("校验一次性 WS Ticket 失败: {}", e.getMessage());
            return null;
        }
    }

    private TicketIdentity verifyLegacyJwt(String token) {
        try {
            Claims claims = jwtTokenUtil.parseAndValidate(token);
            Long userId = Long.valueOf(claims.getSubject());
            int tokenVersion = jwtTokenUtil.extractTokenVersion(claims);
            String deviceId = jwtTokenUtil.extractDeviceId(claims);
            String platform = jwtTokenUtil.extractPlatform(claims);

            if (isDeviceRevoked(userId, deviceId)) {
                log.warn("拒绝已吊销设备的旧版 JWT WS 握手: userId={}, deviceId={}", userId, deviceId);
                return null;
            }

            // Fail-Closed：Redis token_version 缓存缺失或失效时直接拒绝旧版 query token，强制客户端换取一次性 ticket
            String cachedState = redisTemplate.opsForValue().get(RedisKeys.userTokenVersion(userId));
            if (cachedState == null || !cachedState.contains(":")) {
                log.warn("旧版 JWT WS 握手缺少 Redis token_version 缓存，按 Fail-Closed 拒绝: userId={}", userId);
                return null;
            }
            String[] parts = cachedState.split(":", 2);
            int currentVersion = Integer.parseInt(parts[0]);
            int status = Integer.parseInt(parts[1]);
            if (status != 1 || tokenVersion != currentVersion) {
                log.warn("拒绝已失效 Token 版本的 WS 握手: userId={}, tokenTv={}, currentTv={}, status={}",
                        userId, tokenVersion, currentVersion, status);
                return null;
            }
            return new TicketIdentity(userId, deviceId, platform == null ? "WEB" : platform, "");
        } catch (Exception e) {
            log.warn("WebSocket JWT 握手鉴权失败: {}", e.getMessage());
            return null;
        }
    }

    private boolean isDeviceRevoked(Long userId, String deviceId) {
        if (userId == null || deviceId == null || deviceId.isBlank()) {
            return false;
        }
        return Boolean.TRUE.equals(redisTemplate.hasKey(RedisKeys.revokedDevice(userId, deviceId)));
    }

    private boolean isAccountDisabledInCache(Long userId) {
        String cachedState = redisTemplate.opsForValue().get(RedisKeys.userTokenVersion(userId));
        if (cachedState != null && cachedState.contains(":")) {
            String[] parts = cachedState.split(":", 2);
            return Integer.parseInt(parts[1]) != 1;
        }
        return false;
    }

    private void sendReject(ChannelHandlerContext ctx, FullHttpRequest request, HttpResponseStatus status, String reason) {
        request.release();
        DefaultFullHttpResponse response = new DefaultFullHttpResponse(
                HttpVersion.HTTP_1_1,
                status,
                Unpooled.copiedBuffer(reason, StandardCharsets.UTF_8)
        );
        response.headers().set(HttpHeaderNames.CONTENT_TYPE, "text/plain; charset=UTF-8");
        response.headers().setInt(HttpHeaderNames.CONTENT_LENGTH, response.content().readableBytes());
        ctx.writeAndFlush(response).addListener(ChannelFutureListener.CLOSE);
    }
}
