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
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.Executor;

/**
 * 统一跨网关多端在线推送器：
 * 1. 支持多端用户跨不同网关节点同时在线（im:route:user:{uid} 存逗号分隔节点列表）；
 * 2. 支持单设备精准定向推送/踢下线（pushToDeviceSync）；
 * 3. 卸载至专用平台线程池避免 JDK 21 虚拟线程在 amqp-client 同步锁上的载体固定（Carrier Pinning）；
 * 4. 热路径零 Stream / 零正则 split / 零 HashMap 与 substring 重复分配，用平铺小数组 + regionMatches 实现极速分组。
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
    @SuppressWarnings("unchecked")
    public List<Long> pushSyncAndCollectOffline(List<Long> memberIds, WsPacket<?> packet, Long excludeOfflineUserId) {
        if (memberIds == null || memberIds.isEmpty()) {
            return List.of();
        }
        int memberCount = memberIds.size();
        List<String> routeKeys = new ArrayList<>(memberCount);
        for (int i = 0; i < memberCount; i++) {
            routeKeys.add(RedisKeys.userRoute(memberIds.get(i)));
        }
        List<String> nodeEntries = redisTemplate.opsForValue().multiGet(routeKeys);
        if (nodeEntries == null) {
            return List.of();
        }

        int entriesSize = nodeEntries.size();
        int initialListCap = Math.min(memberCount, 128);
        // 典型网关集群节点数 <= 8：使用平铺小数组 + regionMatches，消除 HashMap Node 与重复 substring 分配
        String[] nodeNames = new String[4];
        List<Long>[] nodeUsers = new List[4];
        int nodeCount = 0;
        List<Long> offlineUsers = null;

        for (int i = 0; i < memberCount; i++) {
            Long uid = memberIds.get(i);
            String rawNodes = i < entriesSize ? nodeEntries.get(i) : null;
            if (rawNodes != null && !rawNodes.isEmpty()) {
                int len = rawNodes.length();
                int pos = 0;
                boolean routed = false;
                while (pos <= len) {
                    int comma = rawNodes.indexOf(',', pos);
                    int end = comma < 0 ? len : comma;
                    int s = pos;
                    int e = end;
                    while (s < e && rawNodes.charAt(s) <= ' ') s++;
                    while (e > s && rawNodes.charAt(e - 1) <= ' ') e--;
                    int sliceLen = e - s;
                    if (sliceLen > 0) {
                        int idx = -1;
                        for (int k = 0; k < nodeCount; k++) {
                            String existing = nodeNames[k];
                            if (existing.length() == sliceLen && existing.regionMatches(0, rawNodes, s, sliceLen)) {
                                idx = k;
                                break;
                            }
                        }
                        if (idx >= 0) {
                            List<Long> list = nodeUsers[idx];
                            if (!uid.equals(list.get(list.size() - 1))) {
                                list.add(uid);
                            }
                        } else {
                            if (nodeCount == nodeNames.length) {
                                int newCap = nodeNames.length * 2;
                                nodeNames = Arrays.copyOf(nodeNames, newCap);
                                nodeUsers = Arrays.copyOf(nodeUsers, newCap);
                            }
                            nodeNames[nodeCount] = (s == 0 && e == len) ? rawNodes : rawNodes.substring(s, e);
                            List<Long> list = new ArrayList<>(initialListCap);
                            list.add(uid);
                            nodeUsers[nodeCount] = list;
                            nodeCount++;
                        }
                        routed = true;
                    }
                    if (comma < 0) {
                        break;
                    }
                    pos = comma + 1;
                }
                if (!routed && (excludeOfflineUserId == null || !excludeOfflineUserId.equals(uid))) {
                    if (offlineUsers == null) {
                        offlineUsers = new ArrayList<>();
                    }
                    offlineUsers.add(uid);
                }
            } else if (excludeOfflineUserId == null || !excludeOfflineUserId.equals(uid)) {
                if (offlineUsers == null) {
                    offlineUsers = new ArrayList<>();
                }
                offlineUsers.add(uid);
            }
        }

        for (int k = 0; k < nodeCount; k++) {
            String nodeId = nodeNames[k];
            GatewayPushEvent event = new GatewayPushEvent(nodeId, nodeUsers[k], null, null, packet);
            rabbitTemplate.convertAndSend(MqConstants.PUSH_EXCHANGE, nodeId, event);
        }
        return offlineUsers == null ? List.of() : offlineUsers;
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
                int pipe = str.indexOf('|');
                String nodeId = (pipe >= 0 ? str.substring(0, pipe) : str).trim();
                if (!nodeId.isEmpty()) {
                    GatewayPushEvent event = new GatewayPushEvent(nodeId, List.of(userId), deviceId, null, packet);
                    rabbitTemplate.convertAndSend(MqConstants.PUSH_EXCHANGE, nodeId, event);
                    return;
                }
            }
            // 兜底：若 Hash 中未命中，则向该用户当前全部活跃网关节点广播带 targetDeviceId 的事件
            String rawNodes = redisTemplate.opsForValue().get(RedisKeys.userRoute(userId));
            if (rawNodes != null && !rawNodes.isBlank()) {
                int len = rawNodes.length();
                int pos = 0;
                List<Long> singleUser = List.of(userId);
                while (pos <= len) {
                    int comma = rawNodes.indexOf(',', pos);
                    int end = comma < 0 ? len : comma;
                    int s = pos;
                    int e = end;
                    while (s < e && rawNodes.charAt(s) <= ' ') s++;
                    while (e > s && rawNodes.charAt(e - 1) <= ' ') e--;
                    if (e > s) {
                        String nodeId = rawNodes.substring(s, e);
                        GatewayPushEvent event = new GatewayPushEvent(nodeId, singleUser, deviceId, null, packet);
                        rabbitTemplate.convertAndSend(MqConstants.PUSH_EXCHANGE, nodeId, event);
                    }
                    if (comma < 0) {
                        break;
                    }
                    pos = comma + 1;
                }
            }
        } catch (Exception e) {
            log.warn("精准投递单设备信令失败: userId={}, deviceId={}, err={}", userId, deviceId, e.getMessage());
        }
    }
}
