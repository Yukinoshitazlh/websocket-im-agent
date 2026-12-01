package com.imagent.common.mq;

import com.imagent.common.protocol.WsPacket;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

/**
 * 跨节点推送事件：由 im-server 或 im-agent 发往 im.push.exchange，
 * 按 targetNodeId 精准路由到目标 im-gateway 节点推送给在线客户端。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GatewayPushEvent {
    private String targetNodeId;
    private List<Long> targetUserIds;
    /** 可选：精准投递或踢下线某一台指定设备；为空时向用户全部在线设备投递/踢下线 */
    private String targetDeviceId;
    /** 可选：多端同步时跳过源设备自身，避免重复推送 */
    private String excludeDeviceId;
    private WsPacket<?> packet;
}
