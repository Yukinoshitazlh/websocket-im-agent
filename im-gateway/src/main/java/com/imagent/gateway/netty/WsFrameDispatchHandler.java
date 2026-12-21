package com.imagent.gateway.netty;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.model.Result;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.protocol.payload.AgentApprovalDecisionPayload;
import com.imagent.common.protocol.payload.AgentCancelPayload;
import com.imagent.common.protocol.payload.ChatSendPayload;
import com.imagent.common.protocol.payload.MsgAckPayload;
import com.imagent.common.protocol.payload.RtcSignalPayload;
import com.imagent.common.protocol.payload.ServerAckPayload;
import com.imagent.common.protocol.payload.TypingPayload;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.SimpleChannelInboundHandler;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolHandler;
import io.netty.handler.timeout.IdleState;
import io.netty.handler.timeout.IdleStateEvent;
import io.netty.util.AttributeKey;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.io.IOException;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * WebSocket 文本帧业务分发处理器（EventLoop 零阻塞 + 单连接在途并发保护）
 */
@Slf4j
@Component
@ChannelHandler.Sharable
@RequiredArgsConstructor
public class WsFrameDispatchHandler extends SimpleChannelInboundHandler<TextWebSocketFrame> {

    private static final AttributeKey<AtomicInteger> ATTR_INFLIGHT = AttributeKey.valueOf("im.inflight");
    private static final int MAX_INFLIGHT_PER_CHANNEL = 24;

    private final LocalChannelManager channelManager;
    private final ObjectMapper objectMapper;
    private final RestClient imServerRestClient;

    private final ExecutorService businessExecutor = Executors.newVirtualThreadPerTaskExecutor();

    @Override
    public void userEventTriggered(ChannelHandlerContext ctx, Object evt) throws Exception {
        if (evt instanceof WebSocketServerProtocolHandler.HandshakeComplete) {
            Long userId = ctx.channel().attr(LocalChannelManager.ATTR_USER_ID).get();
            if (userId != null) {
                ctx.channel().attr(ATTR_INFLIGHT).set(new AtomicInteger(0));
                businessExecutor.execute(() -> channelManager.bind(userId, ctx.channel()));
            } else {
                ctx.close();
            }
            return;
        }
        if (evt instanceof IdleStateEvent idleEvent && idleEvent.state() == IdleState.READER_IDLE) {
            Long userId = ctx.channel().attr(LocalChannelManager.ATTR_USER_ID).get();
            log.info("客户端读空闲超时，主动断开连接: userId={}, channel={}", userId, ctx.channel().id().asShortText());
            ctx.close();
            return;
        }
        super.userEventTriggered(ctx, evt);
    }

    @Override
    public void channelInactive(ChannelHandlerContext ctx) throws Exception {
        Channel ch = ctx.channel();
        businessExecutor.execute(() -> channelManager.unbind(ch));
        super.channelInactive(ctx);
    }

    @Override
    public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
        Long userId = ctx.channel().attr(LocalChannelManager.ATTR_USER_ID).get();
        if (cause instanceof IOException) {
            log.debug("WebSocket 连接传输异常关闭: userId={}, err={}", userId, cause.getMessage());
        } else {
            log.warn("WebSocket 协议/处理异常，主动关闭连接: userId={}, err={}", userId, cause.getMessage());
        }
        ctx.close();
    }

    @Override
    protected void channelRead0(ChannelHandlerContext ctx, TextWebSocketFrame frame) {
        Long userId = ctx.channel().attr(LocalChannelManager.ATTR_USER_ID).get();
        if (userId == null) {
            ctx.close();
            return;
        }

        // 任意已认证上行帧均可触发节流续期，避免非 PING 活跃连接因 90s 路由过期变僵尸在线
        String deviceId = ctx.channel().attr(LocalChannelManager.ATTR_DEVICE_ID).get();
        String requestId = null;
        try {
            WsPacket<JsonNode> packet = objectMapper.readValue(frame.text(), new TypeReference<>() {});
            requestId = packet.getRequestId();
            if (packet.getType() == null) {
                writePacket(ctx.channel(), WsPacket.of(WsPacketType.ERROR, requestId,
                        Map.of("code", ErrorCode.BAD_REQUEST.getCode(), "message", "缺少信令 type")));
                return;
            }

            if (deviceId != null && !deviceId.isBlank()) {
                businessExecutor.execute(() -> channelManager.renewRoute(userId, deviceId));
            }

            switch (packet.getType()) {
                case PING -> writePacket(ctx.channel(), WsPacket.of(WsPacketType.PONG, requestId, Map.of()));
                case CHAT_SEND -> {
                    ChatSendPayload payload = packet.getData() == null ? null
                            : objectMapper.treeToValue(packet.getData(), ChatSendPayload.class);
                    handleChatSendAsync(ctx.channel(), userId, requestId, payload);
                }
                case MSG_ACK -> {
                    MsgAckPayload payload = packet.getData() == null ? null
                            : objectMapper.treeToValue(packet.getData(), MsgAckPayload.class);
                    handleMsgAckAsync(ctx.channel(), userId, payload);
                }
                case TYPING -> {
                    TypingPayload payload = packet.getData() == null ? null
                            : objectMapper.treeToValue(packet.getData(), TypingPayload.class);
                    handleTypingAsync(ctx.channel(), userId, payload);
                }
                case AGENT_CANCEL -> {
                    AgentCancelPayload payload = packet.getData() == null ? null
                            : objectMapper.treeToValue(packet.getData(), AgentCancelPayload.class);
                    handleAgentCancelAsync(ctx.channel(), userId, requestId, payload);
                }
                case AGENT_APPROVAL -> {
                    AgentApprovalDecisionPayload payload = packet.getData() == null ? null
                            : objectMapper.treeToValue(packet.getData(), AgentApprovalDecisionPayload.class);
                    handleAgentApprovalAsync(ctx.channel(), userId, requestId, payload);
                }
                case RTC_SIGNAL -> {
                    RtcSignalPayload payload = packet.getData() == null ? null
                            : objectMapper.treeToValue(packet.getData(), RtcSignalPayload.class);
                    handleRtcSignalAsync(ctx.channel(), userId, requestId, payload);
                }
                default -> writePacket(ctx.channel(), WsPacket.of(WsPacketType.ERROR, requestId,
                        Map.of("code", ErrorCode.BAD_REQUEST.getCode(), "message", "当前阶段暂不支持信令: " + packet.getType())));
            }
        } catch (Exception e) {
            log.warn("解析上行 WebSocket 帧失败: userId={}, err={}", userId, e.getMessage());
            writePacket(ctx.channel(), WsPacket.of(WsPacketType.ERROR, requestId,
                    Map.of("code", ErrorCode.BAD_REQUEST.getCode(), "message", "消息格式不合法")));
        }
    }

    private boolean trySubmitPerChannel(Channel channel, String requestId, boolean notifyOnReject, Runnable task) {
        AtomicInteger counter = channel.attr(ATTR_INFLIGHT).get();
        if (counter == null) {
            counter = new AtomicInteger(0);
            channel.attr(ATTR_INFLIGHT).set(counter);
        }
        if (counter.incrementAndGet() > MAX_INFLIGHT_PER_CHANNEL) {
            counter.decrementAndGet();
            if (notifyOnReject) {
                writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                        Map.of("code", ErrorCode.RATE_LIMITED.getCode(), "message", "请求过于频繁，请稍后重试")));
            }
            return false;
        }
        final AtomicInteger ref = counter;
        businessExecutor.execute(() -> {
            try {
                task.run();
            } finally {
                ref.decrementAndGet();
            }
        });
        return true;
    }

    private void handleChatSendAsync(Channel channel, Long senderId, String requestId, ChatSendPayload payload) {
        if (payload == null || payload.getConversationId() == null) {
            writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                    Map.of("code", ErrorCode.BAD_REQUEST.getCode(), "message", "消息载荷不完整")));
            return;
        }
        trySubmitPerChannel(channel, requestId, true, () -> {
            try {
                Result<ServerAckPayload> resp = imServerRestClient.post()
                        .uri("/internal/messages/send")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of("senderId", senderId, "payload", payload))
                        .retrieve()
                        .body(new ParameterizedTypeReference<>() {});

                if (resp != null && resp.getCode() == 200 && resp.getData() != null) {
                    writePacket(channel, WsPacket.of(WsPacketType.SERVER_ACK, requestId, resp.getData()));
                } else {
                    String errMsg = resp != null ? Objects.requireNonNullElse(resp.getMessage(), "消息服务异常") : "消息服务异常";
                    int errCode = resp != null ? resp.getCode() : ErrorCode.INTERNAL_ERROR.getCode();
                    writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                            Map.of("code", errCode, "message", errMsg)));
                }
            } catch (Exception e) {
                log.error("转发 CHAT_SEND 到 im-server 失败: senderId={}", senderId, e);
                writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                        Map.of("code", ErrorCode.INTERNAL_ERROR.getCode(), "message", "消息投递失败，请稍后重试")));
            }
        });
    }

    private void handleMsgAckAsync(Channel channel, Long userId, MsgAckPayload payload) {
        if (payload == null || payload.getConversationId() == null || payload.getSeq() == null) {
            return;
        }
        trySubmitPerChannel(channel, null, false, () -> {
            try {
                imServerRestClient.post()
                        .uri("/internal/messages/ack")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of(
                                "userId", userId,
                                "conversationId", payload.getConversationId(),
                                "seq", payload.getSeq()
                        ))
                        .retrieve()
                        .toBodilessEntity();
            } catch (Exception e) {
                log.warn("转发 MSG_ACK 到 im-server 失败: userId={}, convId={}, err={}",
                        userId, payload.getConversationId(), e.getMessage());
            }
        });
    }

    private void handleTypingAsync(Channel channel, Long userId, TypingPayload payload) {
        if (payload == null || payload.getConversationId() == null) {
            return;
        }
        trySubmitPerChannel(channel, null, false, () -> {
            try {
                imServerRestClient.post()
                        .uri("/internal/messages/typing")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of(
                                "userId", userId,
                                "conversationId", payload.getConversationId(),
                                "typing", Boolean.TRUE.equals(payload.getTyping())
                        ))
                        .retrieve()
                        .toBodilessEntity();
            } catch (Exception e) {
                log.debug("转发 TYPING 瞬时信令失败: {}", e.getMessage());
            }
        });
    }

    private void handleAgentCancelAsync(Channel channel, Long userId, String requestId, AgentCancelPayload payload) {
        if (payload == null || payload.getTaskId() == null || payload.getConversationId() == null) {
            writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                    Map.of("code", ErrorCode.BAD_REQUEST.getCode(), "message", "取消任务参数不完整")));
            return;
        }
        trySubmitPerChannel(channel, requestId, true, () -> {
            try {
                Result<Void> resp = imServerRestClient.post()
                        .uri("/internal/agent/cancel")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of(
                                "userId", userId,
                                "taskId", payload.getTaskId(),
                                "conversationId", payload.getConversationId()
                        ))
                        .retrieve()
                        .body(new ParameterizedTypeReference<>() {});
                if (resp != null && resp.getCode() != 200) {
                    writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                            Map.of("code", resp.getCode(), "message", Objects.requireNonNullElse(resp.getMessage(), "中止任务失败"))));
                }
            } catch (Exception e) {
                log.error("转发 AGENT_CANCEL 失败: userId={}, taskId={}", userId, payload.getTaskId(), e);
                writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                        Map.of("code", ErrorCode.INTERNAL_ERROR.getCode(), "message", "中止 AI 生成失败，请稍后重试")));
            }
        });
    }

    private void handleAgentApprovalAsync(Channel channel, Long userId, String requestId, AgentApprovalDecisionPayload payload) {
        if (payload == null || payload.getTaskId() == null || payload.getApprovalId() == null || payload.getApproved() == null) {
            writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                    Map.of("code", ErrorCode.BAD_REQUEST.getCode(), "message", "审批参数不完整")));
            return;
        }
        trySubmitPerChannel(channel, requestId, true, () -> {
            try {
                Result<Void> resp = imServerRestClient.post()
                        .uri("/internal/agent/approval")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of(
                                "userId", userId,
                                "taskId", payload.getTaskId(),
                                "approvalId", payload.getApprovalId(),
                                "approved", payload.getApproved(),
                                "comment", payload.getComment() == null ? "" : payload.getComment()
                        ))
                        .retrieve()
                        .body(new ParameterizedTypeReference<>() {});
                if (resp != null && resp.getCode() != 200) {
                    writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                            Map.of("code", resp.getCode(), "message", Objects.requireNonNullElse(resp.getMessage(), "审批操作失败"))));
                }
            } catch (Exception e) {
                log.error("转发 AGENT_APPROVAL 失败: userId={}, approvalId={}", userId, payload.getApprovalId(), e);
                writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                        Map.of("code", ErrorCode.INTERNAL_ERROR.getCode(), "message", "审批提交失败，请重试")));
            }
        });
    }

    private void handleRtcSignalAsync(Channel channel, Long userId, String requestId, RtcSignalPayload payload) {
        if (payload == null || payload.getToUserId() == null || payload.getSignalType() == null) {
            writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                    Map.of("code", ErrorCode.BAD_REQUEST.getCode(), "message", "通话信令参数不完整")));
            return;
        }
        trySubmitPerChannel(channel, requestId, true, () -> {
            try {
                Result<Void> resp = imServerRestClient.post()
                        .uri("/internal/messages/rtc-signal")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of("fromUserId", userId, "payload", payload))
                        .retrieve()
                        .body(new ParameterizedTypeReference<>() {});
                if (resp != null && resp.getCode() != 200) {
                    writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                            Map.of("code", resp.getCode(), "message", Objects.requireNonNullElse(resp.getMessage(), "通话信令被拒绝"))));
                }
            } catch (Exception e) {
                log.warn("转发 RTC_SIGNAL 失败: fromUserId={}, toUserId={}, err={}",
                        userId, payload.getToUserId(), e.getMessage());
                writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId,
                        Map.of("code", ErrorCode.INTERNAL_ERROR.getCode(), "message", "音视频信令转发失败，请检查网络连接后重试")));
            }
        });
    }

    private void writePacket(Channel channel, WsPacket<?> packet) {
        if (!channel.isActive() || !channel.isWritable()) {
            return;
        }
        try {
            String json = objectMapper.writeValueAsString(packet);
            channel.writeAndFlush(new TextWebSocketFrame(json));
        } catch (Exception e) {
            log.error("序列化下行 WebSocket 帧失败", e);
        }
    }

    @PreDestroy
    public void shutdown() {
        businessExecutor.shutdown();
        try {
            if (!businessExecutor.awaitTermination(5, TimeUnit.SECONDS)) {
                businessExecutor.shutdownNow();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            businessExecutor.shutdownNow();
        }
    }
}
