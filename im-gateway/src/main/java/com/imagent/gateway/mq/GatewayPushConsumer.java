package com.imagent.gateway.mq;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.mq.GatewayPushEvent;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.gateway.netty.LocalChannelManager;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

/**
 * 消费本网关节点专属推送队列，将消息写入在线用户 Channel（支持 FORCE_LOGOUT 强制断连）
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class GatewayPushConsumer {

    private final LocalChannelManager channelManager;
    private final ObjectMapper objectMapper;

    /**
     * 单线程严格 FIFO 消费本网关节点推送队列，彻底避免多线程并发写同一 Netty Channel 导致 AI 流式分片乱序。
     * Netty writeAndFlush 为纯内存异步操作，单消费线程吞吐充足且天然保序。
     */
    @RabbitListener(queues = "#{gatewayPushQueue.name}", concurrency = "1")
    public void onPushEvent(GatewayPushEvent event) {
        if (event == null || event.getTargetUserIds() == null || event.getPacket() == null) {
            return;
        }
        String jsonFrame;
        try {
            jsonFrame = objectMapper.writeValueAsString(event.getPacket());
        } catch (Exception e) {
            log.error("序列化下行推送帧失败: type={}, targetCount={}, err={}",
                    event.getPacket().getType(), event.getTargetUserIds().size(), e.getMessage());
            return;
        }

        WsPacketType packetType = event.getPacket().getType();
        boolean forceLogout = packetType == WsPacketType.FORCE_LOGOUT;
        long packetTs = event.getPacket().getTimestamp() == null ? 0L : event.getPacket().getTimestamp();
        if (packetType == WsPacketType.TYPING && packetTs > 0L
                && System.currentTimeMillis() - packetTs > 15_000L) {
            return;
        }

        for (Long userId : event.getTargetUserIds()) {
            if (userId == null) {
                continue;
            }
            try {
                if (forceLogout) {
                    channelManager.forceDisconnect(userId, event.getTargetDeviceId(), jsonFrame, packetTs);
                } else {
                    channelManager.pushToUser(userId, jsonFrame, event.getTargetDeviceId(), event.getExcludeDeviceId(), packetType);
                }
            } catch (Exception e) {
                log.error("下行推送单用户失败: userId={}, type={}, err={}", userId, packetType, e.getMessage());
            }
        }
    }
}
