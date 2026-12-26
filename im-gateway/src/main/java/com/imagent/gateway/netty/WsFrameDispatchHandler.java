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
        channelManager.markClosed(ch);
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

            if (deviceId != null && !deviceId.isBlank() && channelManager.shouldRenewRoute(ctx.channel())) {
                businessExecutor.execute(() -> channelManager.renewRoute(userId, deviceId));
            }

            switch (packet.getType()) {
                case PING -> writePacket(ctx.channel(), WsPacket.of(WsPacketType.PONG, requestId, Map.of()));
                case CHAT_SEND -> handleChatSendAsync(ctx.channel(), userId, requestId, parsePayload(packet, ChatSendPayload.class));
                case MSG_ACK -> handleMsgAckAsync(ctx.channel(), userId, parsePayload(packet, MsgAckPayload.class));
                case TYPING -> handleTypingAsync(ctx.channel(), userId, parsePayload(packet, TypingPayload.class));
                case AGENT_CANCEL -> handleAgentCancelAsync(ctx.channel(), userId, requestId, parsePayload(packet, AgentCancelPayload.class));
                case AGENT_APPROVAL -> handleAgentApprovalAsync(ctx.channel(), userId, requestId, parsePayload(packet, AgentApprovalDecisionPayload.class));
                case RTC_SIGNAL -> handleRtcSignalAsync(ctx.channel(), userId, requestId, parsePayload(packet, RtcSignalPayload.class));
                default -> writeError(ctx.channel(), requestId, ErrorCode.BAD_REQUEST.getCode(), "当前阶段暂不支持信令: " + packet.getType());
            }
        } catch (Exception e) {
            log.warn("解析上行 WebSocket 帧失败: userId={}, err={}", userId, e.getMessage());
            writeError(ctx.channel(), requestId, ErrorCode.BAD_REQUEST.getCode(), "消息格式不合法");
        }
    }

    private <T> T parsePayload(WsPacket<JsonNode> packet, Class<T> type) throws Exception {
        return packet.getData() == null ? null : objectMapper.treeToValue(packet.getData(), type);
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
                writeError(channel, requestId, ErrorCode.RATE_LIMITED.getCode(), "请求过于频繁，请稍后重试");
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
            writeError(channel, requestId, ErrorCode.BAD_REQUEST.getCode(), "消息载荷不完整");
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
                    writeError(channel, requestId,
                            resp != null ? resp.getCode() : ErrorCode.INTERNAL_ERROR.getCode(),
                            resp != null ? Objects.requireNonNullElse(resp.getMessage(), "消息服务异常") : "消息服务异常");
                }
            } catch (Exception e) {
                log.error("转发 CHAT_SEND 到 im-server 失败: senderId={}", senderId, e);
                writeError(channel, requestId, ErrorCode.INTERNAL_ERROR.getCode(), "消息投递失败，请稍后重试");
            }
        });
    }

    private void handleMsgAckAsync(Channel channel, Long userId, MsgAckPayload payload) {
        if (payload == null || payload.getConversationId() == null || payload.getSeq() == null) {
            return;
        }
        forwardFireAndForget(channel, "/internal/messages/ack",
                Map.of("userId", userId, "conversationId", payload.getConversationId(), "seq", payload.getSeq()),
                "MSG_ACK");
    }

    private void handleTypingAsync(Channel channel, Long userId, TypingPayload payload) {
        if (payload == null || payload.getConversationId() == null) {
            return;
        }
        forwardFireAndForget(channel, "/internal/messages/typing",
                Map.of("userId", userId, "conversationId", payload.getConversationId(), "typing", Boolean.TRUE.equals(payload.getTyping())),
                "TYPING");
    }

    private void handleAgentCancelAsync(Channel channel, Long userId, String requestId, AgentCancelPayload payload) {
        if (payload == null || payload.getTaskId() == null || payload.getConversationId() == null) {
            writeError(channel, requestId, ErrorCode.BAD_REQUEST.getCode(), "取消任务参数不完整");
            return;
        }
        forwardCheckedVoid(channel, requestId, "/internal/agent/cancel",
                Map.of("userId", userId, "taskId", payload.getTaskId(), "conversationId", payload.getConversationId()),
                "AGENT_CANCEL", "中止任务失败", "中止 AI 生成失败，请稍后重试");
    }

    private void handleAgentApprovalAsync(Channel channel, Long userId, String requestId, AgentApprovalDecisionPayload payload) {
        if (payload == null || payload.getTaskId() == null || payload.getApprovalId() == null || payload.getApproved() == null) {
            writeError(channel, requestId, ErrorCode.BAD_REQUEST.getCode(), "审批参数不完整");
            return;
        }
        forwardCheckedVoid(channel, requestId, "/internal/agent/approval",
                Map.of("userId", userId, "taskId", payload.getTaskId(), "approvalId", payload.getApprovalId(),
                        "approved", payload.getApproved(), "comment", payload.getComment() == null ? "" : payload.getComment()),
                "AGENT_APPROVAL", "审批操作失败", "审批提交失败，请重试");
    }

    private void handleRtcSignalAsync(Channel channel, Long userId, String requestId, RtcSignalPayload payload) {
        if (payload == null || payload.getToUserId() == null || payload.getSignalType() == null) {
            writeError(channel, requestId, ErrorCode.BAD_REQUEST.getCode(), "通话信令参数不完整");
            return;
        }
        forwardCheckedVoid(channel, requestId, "/internal/messages/rtc-signal",
                Map.of("fromUserId", userId, "payload", payload),
                "RTC_SIGNAL", "通话信令被拒绝", "音视频信令转发失败，请检查网络连接后重试");
    }

    private void forwardFireAndForget(Channel channel, String uri, Map<String, Object> body, String label) {
        trySubmitPerChannel(channel, null, false, () -> {
            try {
                imServerRestClient.post().uri(uri).contentType(MediaType.APPLICATION_JSON).body(body).retrieve().toBodilessEntity();
            } catch (Exception e) {
                log.debug("转发 {} 到 im-server 失败: {}", label, e.getMessage());
            }
        });
    }

    private void forwardCheckedVoid(Channel channel, String requestId, String uri, Map<String, Object> body,
                                    String label, String fallbackBizErr, String fallbackIoErr) {
        trySubmitPerChannel(channel, requestId, true, () -> {
            try {
                Result<Void> resp = imServerRestClient.post()
                        .uri(uri)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(body)
                        .retrieve()
                        .body(new ParameterizedTypeReference<>() {});
                if (resp != null && resp.getCode() != 200) {
                    writeError(channel, requestId, resp.getCode(), Objects.requireNonNullElse(resp.getMessage(), fallbackBizErr));
                }
            } catch (Exception e) {
                log.warn("转发 {} 失败: err={}", label, e.getMessage());
                writeError(channel, requestId, ErrorCode.INTERNAL_ERROR.getCode(), fallbackIoErr);
            }
        });
    }

    private void writeError(Channel channel, String requestId, int code, String message) {
        writePacket(channel, WsPacket.of(WsPacketType.ERROR, requestId, Map.of("code", code, "message", message)));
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
