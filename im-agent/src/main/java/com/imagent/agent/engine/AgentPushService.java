package com.imagent.agent.engine;

import com.imagent.agent.mapper.ConversationReadMapper;
import com.imagent.common.constant.MqConstants;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.mq.GatewayPushEvent;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.protocol.payload.AgentApprovalCardPayload;
import com.imagent.common.protocol.payload.AgentStreamPayload;
import lombok.RequiredArgsConstructor;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Agent 下行推送服务：按 Redis 在线路由表将流式帧/审批卡片精准路由回各网关节点
 */
@Service
@RequiredArgsConstructor
public class AgentPushService {

    private static final long MEMBER_CACHE_TTL_MS = 5_000L;

    private record CachedMembers(List<Long> memberIds, long expireAtMs) {}

    private final ConversationReadMapper conversationReadMapper;
    private final StringRedisTemplate redisTemplate;
    private final RabbitTemplate rabbitTemplate;
    private final ConcurrentHashMap<Long, CachedMembers> memberCache = new ConcurrentHashMap<>();

    public void pushStream(Long conversationId, AgentStreamPayload payload) {
        pushPacketToConversation(conversationId, WsPacket.of(WsPacketType.AGENT_STREAM, payload));
    }

    public void pushApprovalCard(Long conversationId, AgentApprovalCardPayload payload) {
        pushPacketToConversation(conversationId, WsPacket.of(WsPacketType.AGENT_APPROVAL_CARD, payload));
    }

    private List<Long> loadConversationMembers(Long conversationId) {
        long now = System.currentTimeMillis();
        CachedMembers cached = memberCache.get(conversationId);
        if (cached != null && cached.expireAtMs() > now) {
            return cached.memberIds();
        }
        List<Long> fresh = conversationReadMapper.selectMemberIds(conversationId);
        List<Long> immutable = fresh == null ? List.of() : List.copyOf(fresh);
        memberCache.put(conversationId, new CachedMembers(immutable, now + MEMBER_CACHE_TTL_MS));
        return immutable;
    }

    private void pushPacketToConversation(Long conversationId, WsPacket<?> packet) {
        List<Long> memberIds = loadConversationMembers(conversationId);
        if (memberIds.isEmpty()) {
            return;
        }
        List<String> routeKeys = memberIds.stream().map(RedisKeys::userRoute).toList();
        List<String> nodeIds = redisTemplate.opsForValue().multiGet(routeKeys);
        if (nodeIds == null) {
            return;
        }

        Map<String, java.util.Set<Long>> nodeToUsers = new HashMap<>();
        for (int i = 0; i < memberIds.size(); i++) {
            String rawNodes = nodeIds.get(i);
            if (rawNodes == null || rawNodes.isBlank()) {
                continue;
            }
            for (String part : rawNodes.split(",")) {
                String nodeId = part.trim();
                if (!nodeId.isEmpty()) {
                    nodeToUsers.computeIfAbsent(nodeId, k -> new java.util.LinkedHashSet<>()).add(memberIds.get(i));
                }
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
    }
}
