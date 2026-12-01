package com.imagent.gateway.netty;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.gateway.config.GatewayProperties;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFutureListener;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.util.AttributeKey;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

/**
 * 多端本地长连接与 Redis 分布式路由表管理器（v4.0 多端共存升级）：
 * 1. 支持同账号多端同时在线（DESKTOP + WEB + MOBILE 共存），同时保持“同平台互斥”（新 PC 顶旧 PC）；
 * 2. Redis Hash im:route:devices:{userId} 精细记录每台设备所在网关节点，并聚合活跃节点至 im:route:user:{userId} 保持全链路兼容；
 * 3. 支持按 targetDeviceId 精准踢下线某台设备，也支持改密/封号全端强制断连及优雅停机排空。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class LocalChannelManager {

    public static final AttributeKey<Long> ATTR_USER_ID = AttributeKey.valueOf("im.userId");
    public static final AttributeKey<String> ATTR_DEVICE_ID = AttributeKey.valueOf("im.deviceId");
    public static final AttributeKey<String> ATTR_PLATFORM = AttributeKey.valueOf("im.platform");
    public static final AttributeKey<String> ATTR_DEVICE_NAME = AttributeKey.valueOf("im.deviceName");
    public static final int WS_CLOSE_KICKED = 4001;
    private static final long ROUTE_TTL_SECONDS = 90L;

    /** userId -> (deviceId -> Channel) */
    private final ConcurrentHashMap<Long, ConcurrentHashMap<String, Channel>> userDevicesMap = new ConcurrentHashMap<>();
    private final StringRedisTemplate redisTemplate;
    private final GatewayProperties properties;
    private final ObjectMapper objectMapper;

    public void bind(Long userId, Channel channel) {
        String deviceId = channel.attr(ATTR_DEVICE_ID).get();
        if (deviceId == null || deviceId.isBlank()) {
            deviceId = "dev-" + channel.id().asShortText();
            channel.attr(ATTR_DEVICE_ID).set(deviceId);
        }
        String platform = channel.attr(ATTR_PLATFORM).get();
        if (platform == null || platform.isBlank()) {
            platform = "WEB";
            channel.attr(ATTR_PLATFORM).set(platform);
        }
        String deviceName = channel.attr(ATTR_DEVICE_NAME).get();
        if (deviceName == null) {
            deviceName = "";
        }

        ConcurrentHashMap<String, Channel> devices = userDevicesMap.computeIfAbsent(userId, k -> new ConcurrentHashMap<>());

        // 1. 同一 deviceId 重复建连：替换旧 Channel
        Channel sameDevPrev = devices.put(deviceId, channel);
        if (sameDevPrev != null && sameDevPrev != channel && sameDevPrev.isActive()) {
            log.info("同设备重复建连，关闭旧连接: userId={}, deviceId={}, oldCh={}",
                    userId, deviceId, sameDevPrev.id().asShortText());
            sendKickAndClose(sameDevPrev, buildDuplicateKickFrame("当前设备建立了新的连接"));
        }

        // 2. 同端互斥（例如 PC 顶 PC、Web 顶 Web），保留跨平台设备继续在线（DESKTOP + WEB + MOBILE 共存）
        for (Map.Entry<String, Channel> entry : new ArrayList<>(devices.entrySet())) {
            String existingDevId = entry.getKey();
            Channel existingCh = entry.getValue();
            if (existingDevId.equals(deviceId) || existingCh == channel) {
                continue;
            }
            String existingPlatform = existingCh.attr(ATTR_PLATFORM).get();
            if (platform.equalsIgnoreCase(existingPlatform)) {
                if (devices.remove(existingDevId, existingCh)) {
                    log.info("同平台设备顶号下线: userId={}, platform={}, oldDevice={}, newDevice={}",
                            userId, platform, existingDevId, deviceId);
                    removeDeviceRoute(userId, existingDevId);
                    if (existingCh.isActive()) {
                        sendKickAndClose(existingCh, buildDuplicateKickFrame("你的账号已在另一台同类型设备登录，当前连接已下线"));
                    }
                }
            }
        }

        upsertDeviceRoute(userId, deviceId, platform, deviceName);
        log.info("用户设备上线绑定成功: userId={}, deviceId={}, platform={}, nodeId={}, activeDevices={}",
                userId, deviceId, platform, properties.getNodeId(), devices.size());
    }

    public void renewRoute(Long userId) {
        renewRoute(userId, null);
    }

    public void renewRoute(Long userId, String deviceId) {
        if (userId == null) {
            return;
        }
        try {
            String devicesKey = RedisKeys.userDeviceRoutes(userId);
            if (deviceId != null && !deviceId.isBlank()) {
                ConcurrentHashMap<String, Channel> devices = userDevicesMap.get(userId);
                Channel ch = devices == null ? null : devices.get(deviceId);
                if (ch != null && ch.isActive()) {
                    String pf = ch.attr(ATTR_PLATFORM).get();
                    String name = ch.attr(ATTR_DEVICE_NAME).get();
                    String val = properties.getNodeId() + "|" + (pf == null ? "WEB" : pf)
                            + "|" + (name == null ? "" : name) + "|" + System.currentTimeMillis();
                    redisTemplate.opsForHash().put(devicesKey, deviceId, val);
                }
            }
            redisTemplate.expire(devicesKey, ROUTE_TTL_SECONDS, TimeUnit.SECONDS);
            syncAggregatedUserRoute(userId);
        } catch (Exception e) {
            log.warn("续期多端路由失败: userId={}, err={}", userId, e.getMessage());
        }
    }

    public void unbind(Channel channel) {
        Long userId = channel.attr(ATTR_USER_ID).get();
        String deviceId = channel.attr(ATTR_DEVICE_ID).get();
        if (userId == null || deviceId == null) {
            return;
        }
        ConcurrentHashMap<String, Channel> devices = userDevicesMap.get(userId);
        if (devices == null) {
            return;
        }
        boolean removed = devices.remove(deviceId, channel);
        if (removed) {
            if (devices.isEmpty()) {
                userDevicesMap.remove(userId, devices);
            }
            removeDeviceRoute(userId, deviceId);
            log.info("用户设备下线解绑: userId={}, deviceId={}, channel={}", userId, deviceId, channel.id().asShortText());
        }
    }

    public void pushToUser(Long userId, String jsonFrame) {
        pushToUser(userId, jsonFrame, null, null);
    }

    public void pushToUser(Long userId, String jsonFrame, String targetDeviceId, String excludeDeviceId) {
        ConcurrentHashMap<String, Channel> devices = userDevicesMap.get(userId);
        if (devices == null || devices.isEmpty()) {
            return;
        }
        if (targetDeviceId != null && !targetDeviceId.isBlank()) {
            Channel ch = devices.get(targetDeviceId);
            if (ch != null && ch.isActive()) {
                ch.writeAndFlush(new TextWebSocketFrame(jsonFrame));
            }
            return;
        }
        for (Map.Entry<String, Channel> entry : devices.entrySet()) {
            if (excludeDeviceId != null && excludeDeviceId.equals(entry.getKey())) {
                continue;
            }
            Channel ch = entry.getValue();
            if (ch != null && ch.isActive()) {
                ch.writeAndFlush(new TextWebSocketFrame(jsonFrame));
            }
        }
    }

    /**
     * 强制下线：targetDeviceId 为空时踢出该用户全部设备；非空时精准踢出指定设备
     */
    public void forceDisconnect(Long userId, String jsonFrame) {
        forceDisconnect(userId, null, jsonFrame);
    }

    public void forceDisconnect(Long userId, String targetDeviceId, String jsonFrame) {
        ConcurrentHashMap<String, Channel> devices = userDevicesMap.get(userId);
        if (targetDeviceId != null && !targetDeviceId.isBlank()) {
            Channel ch = devices == null ? null : devices.remove(targetDeviceId);
            if (devices != null && devices.isEmpty()) {
                userDevicesMap.remove(userId, devices);
            }
            removeDeviceRoute(userId, targetDeviceId);
            if (ch != null && ch.isActive()) {
                log.info("精准踢下线指定设备: userId={}, deviceId={}", userId, targetDeviceId);
                sendKickAndClose(ch, jsonFrame);
            }
            return;
        }

        ConcurrentHashMap<String, Channel> removedAll = userDevicesMap.remove(userId);
        if (removedAll != null) {
            for (Map.Entry<String, Channel> entry : removedAll.entrySet()) {
                removeDeviceRoute(userId, entry.getKey());
                Channel ch = entry.getValue();
                if (ch != null && ch.isActive()) {
                    log.info("全端强制踢下线: userId={}, deviceId={}", userId, entry.getKey());
                    sendKickAndClose(ch, jsonFrame);
                }
            }
        }
    }

    /**
     * 优雅停机排空：关闭本节点所有活跃连接并精确移除本节点对应的设备路由
     */
    public void drainAllConnections() {
        List<Map.Entry<Long, ConcurrentHashMap<String, Channel>>> snapshot = new ArrayList<>(userDevicesMap.entrySet());
        if (snapshot.isEmpty()) {
            return;
        }
        log.info("开始优雅排空本网关节点活跃多端连接: nodeId={}, userCount={}", properties.getNodeId(), snapshot.size());
        for (Map.Entry<Long, ConcurrentHashMap<String, Channel>> userEntry : snapshot) {
            Long userId = userEntry.getKey();
            ConcurrentHashMap<String, Channel> devices = userEntry.getValue();
            for (Map.Entry<String, Channel> devEntry : new ArrayList<>(devices.entrySet())) {
                String deviceId = devEntry.getKey();
                Channel ch = devEntry.getValue();
                devices.remove(deviceId, ch);
                removeDeviceRoute(userId, deviceId);
                if (ch != null && ch.isActive()) {
                    ch.writeAndFlush(new CloseWebSocketFrame(1001, "Gateway node restarting"))
                            .addListener(ChannelFutureListener.CLOSE);
                }
            }
            if (devices.isEmpty()) {
                userDevicesMap.remove(userId, devices);
            }
        }
    }

    private void upsertDeviceRoute(Long userId, String deviceId, String platform, String deviceName) {
        try {
            String devicesKey = RedisKeys.userDeviceRoutes(userId);
            String value = properties.getNodeId() + "|" + platform + "|" + deviceName + "|" + System.currentTimeMillis();
            redisTemplate.opsForHash().put(devicesKey, deviceId, value);
            redisTemplate.expire(devicesKey, ROUTE_TTL_SECONDS, TimeUnit.SECONDS);
            syncAggregatedUserRoute(userId);
        } catch (Exception e) {
            log.warn("写入多端设备路由失败: userId={}, deviceId={}, err={}", userId, deviceId, e.getMessage());
        }
    }

    private void removeDeviceRoute(Long userId, String deviceId) {
        try {
            String devicesKey = RedisKeys.userDeviceRoutes(userId);
            Object current = redisTemplate.opsForHash().get(devicesKey, deviceId);
            if (current != null) {
                String str = String.valueOf(current);
                String ownerNode = str.contains("|") ? str.substring(0, str.indexOf('|')) : str;
                if (properties.getNodeId().equals(ownerNode)) {
                    redisTemplate.opsForHash().delete(devicesKey, deviceId);
                }
            }
            syncAggregatedUserRoute(userId);
        } catch (Exception e) {
            log.warn("清理设备路由失败: userId={}, deviceId={}, err={}", userId, deviceId, e.getMessage());
        }
    }

    private void syncAggregatedUserRoute(Long userId) {
        String devicesKey = RedisKeys.userDeviceRoutes(userId);
        String routeKey = RedisKeys.userRoute(userId);
        Map<Object, Object> entries = redisTemplate.opsForHash().entries(devicesKey);
        if (entries == null || entries.isEmpty()) {
            redisTemplate.delete(routeKey);
            return;
        }
        Set<String> nodes = new LinkedHashSet<>();
        for (Object val : entries.values()) {
            String s = String.valueOf(val);
            String node = s.contains("|") ? s.substring(0, s.indexOf('|')).trim() : s.trim();
            if (!node.isEmpty()) {
                nodes.add(node);
            }
        }
        if (nodes.isEmpty()) {
            redisTemplate.delete(routeKey);
        } else {
            redisTemplate.opsForValue().set(routeKey, String.join(",", nodes), ROUTE_TTL_SECONDS, TimeUnit.SECONDS);
        }
    }

    private void sendKickAndClose(Channel channel, String jsonFrame) {
        if (jsonFrame != null) {
            channel.write(new TextWebSocketFrame(jsonFrame));
        }
        channel.writeAndFlush(new CloseWebSocketFrame(WS_CLOSE_KICKED, "Kicked by newer login"))
                .addListener(ChannelFutureListener.CLOSE);
    }

    private String buildDuplicateKickFrame(String message) {
        try {
            WsPacket<Map<String, Object>> pkt = WsPacket.of(
                    WsPacketType.FORCE_LOGOUT,
                    Map.of("reason", "LOGIN_ELSEWHERE", "message", message)
            );
            return objectMapper.writeValueAsString(pkt);
        } catch (Exception e) {
            return null;
        }
    }
}
