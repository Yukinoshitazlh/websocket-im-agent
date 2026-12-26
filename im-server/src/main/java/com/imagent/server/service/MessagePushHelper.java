package com.imagent.server.service;

import com.imagent.common.constant.MqConstants;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.mq.GatewayPushEvent;
import com.imagent.common.protocol.WsPacket;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;

/**
 * 统一跨网关多端在线推送器：
 * 1. 支持多端用户跨不同网关节点同时在线（im:route:user:{uid} 存逗号分隔节点列表）；
 * 2. 支持单设备精准定向推送/踢下线（pushToDeviceSync）；
 * 3. 卸载至专用平台线程池避免 JDK 21 虚拟线程在 amqp-client 同步锁上的载体固定（Carrier Pinning）。
 */
@Slf4j
@Component
public class MessagePushHelper {

    private final StringRedisTemplate redisTemplate;
    private final RabbitTemplate rabbitTemplate;
    private final Executor pushDispatchExecutor;

    public MessagePushHelper(StringRedisTemplate redisTemplate,
                             RabbitTemplate rabbitTemplate,
                             @Qualifier("pushDispatchExecutor") Executor pushDispatchExecutor) {
        this.redisTemplate = redisTemplate;
        this.rabbitTemplate = rabbitTemplate;
        this.pushDispatchExecutor = pushDispatchExecutor;
    }

    public void pushAsync(List<Long> memberIds, WsPacket<?> packet) {
        if (memberIds == null || memberIds.isEmpty()) {
            return;
        }
        pushDispatchExecutor.execute(() -> {
            try {
                pushSync(memberIds, packet);
            } catch (Exception e) {
                log.error("异步跨网关推送失败: packetType={}", packet.getType(), e);
            }
        });
    }

    public void pushSync(List<Long> memberIds, WsPacket<?> packet) {
        pushSyncAndCollectOffline(memberIds, packet, null);
    }

    /**
     * 同步将消息路由投递给所有在线成员所在网关节点，并返回离线成员列表（供 WebPush 离线推送复用，消除重复路由代码）
     */
    public List<Long> pushSyncAndCollectOffline(List<Long> memberIds, WsPacket<?> packet, Long excludeOfflineUserId) {
        if (memberIds == null || memberIds.isEmpty()) {
            return List.of();
        }
        List<String> routeKeys = memberIds.stream().map(RedisKeys::userRoute).toList();
        List<String> nodeEntries = redisTemplate.opsForValue().multiGet(routeKeys);
        if (nodeEntries == null) {
            return List.of();
        }

        Map<String, Set<Long>> nodeToUsers = new HashMap<>();
        List<Long> offlineUsers = new ArrayList<>();
        for (int i = 0; i < memberIds.size(); i++) {
            Long uid = memberIds.get(i);
            String rawNodes = i < nodeEntries.size() ? nodeEntries.get(i) : null;
            if (rawNodes != null && !rawNodes.isBlank()) {
                for (String part : rawNodes.split(",")) {
                    String nodeId = part.trim();
                    if (!nodeId.isEmpty()) {
                        nodeToUsers.computeIfAbsent(nodeId, k -> new LinkedHashSet<>()).add(uid);
                    }
                }
            } else if (excludeOfflineUserId == null || !excludeOfflineUserId.equals(uid)) {
                offlineUsers.add(uid);
            }
        }

        nodeToUsers.forEach((nodeId, userSet) -> {
            GatewayPushEvent event = GatewayPushEvent.builder()
                    .targetNodeId(nodeId)
                    .targetUserIds(new ArrayList<>(userSet))
                    .packet(packet)
                    .build();
            rabbitTemplate.convertAndSend(MqConstants.PUSH_EXCHANGE, nodeId, event);
        });
        return offlineUsers;
    }

    /**
     * 精准向用户的某一台指定设备投递信令（用于同端顶号或设备管理单独踢下线）
     */
    public void pushToDeviceSync(Long userId, String deviceId, WsPacket<?> packet) {
        if (userId == null || deviceId == null || deviceId.isBlank()) {
            return;
        }
        try {
            Object raw = redisTemplate.opsForHash().get(RedisKeys.userDeviceRoutes(userId), deviceId);
            if (raw != null) {
                String str = String.valueOf(raw);
                String nodeId = str.contains("|") ? str.substring(0, str.indexOf('|')).trim() : str.trim();
                if (!nodeId.isEmpty()) {
                    GatewayPushEvent event = GatewayPushEvent.builder()
                            .targetNodeId(nodeId)
                            .targetUserIds(List.of(userId))
                            .targetDeviceId(deviceId)
                            .packet(packet)
                            .build();
                    rabbitTemplate.convertAndSend(MqConstants.PUSH_EXCHANGE, nodeId, event);
                    return;
                }
            }
            // 兜底：若 Hash 中未命中，则向该用户当前全部活跃网关节点广播带 targetDeviceId 的事件
            String rawNodes = redisTemplate.opsForValue().get(RedisKeys.userRoute(userId));
            if (rawNodes != null && !rawNodes.isBlank()) {
                for (String part : rawNodes.split(",")) {
                    String nodeId = part.trim();
                    if (!nodeId.isEmpty()) {
                        GatewayPushEvent event = GatewayPushEvent.builder()
                                .targetNodeId(nodeId)
                                .targetUserIds(List.of(userId))
                                .targetDeviceId(deviceId)
                                .packet(packet)
                                .build();
                        rabbitTemplate.convertAndSend(MqConstants.PUSH_EXCHANGE, nodeId, event);
                    }
                }
            }
        } catch (Exception e) {
            log.warn("精准投递单设备信令失败: userId={}, deviceId={}, err={}", userId, deviceId, e.getMessage());
        }
    }
}
