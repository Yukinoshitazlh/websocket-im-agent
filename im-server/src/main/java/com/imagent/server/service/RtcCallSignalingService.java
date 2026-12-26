package com.imagent.server.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.protocol.payload.ChatPushPayload;
import com.imagent.common.protocol.payload.RtcSignalPayload;
import com.imagent.server.entity.ImMessage;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImMessageMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Duration;
import java.util.List;
import java.util.concurrent.Executor;

/**
 * WebRTC 1v1 音视频通话与屏幕共享信令中继及通话记录记账服务（从 MessageService 拆分的独立职责领域）：
 * - 严格按顺序同步直推对端，防止 ICE 抢跑；
 * - 校验隐身策略防止探测对方在线状态；
 * - 双向同时呼叫碰撞检测，避免误写忙线记录；
 * - 通话结束幂等落库 CALL_RECORD 消息。
 */
@Slf4j
public class RtcCallSignalingService {

    private final ImMessageMapper messageMapper;
    private final ImConversationMapper conversationMapper;
    private final UserService userService;
    private final ConversationService conversationService;
    private final FriendService friendService;
    private final PresenceService presenceService;
    private final SeqGeneratorService seqGeneratorService;
    private final UnreadService unreadService;
    private MessagePushHelper messagePushHelper;
    private final StringRedisTemplate redisTemplate;
    private final TransactionTemplate transactionTemplate;
    private final ObjectMapper objectMapper;
    private final Executor pushDispatchExecutor;
    private MessageCryptoService messageCryptoService;

    public RtcCallSignalingService(ImMessageMapper messageMapper,
                                   ImConversationMapper conversationMapper,
                                   UserService userService,
                                   ConversationService conversationService,
                                   FriendService friendService,
                                   PresenceService presenceService,
                                   SeqGeneratorService seqGeneratorService,
                                   UnreadService unreadService,
                                   MessagePushHelper messagePushHelper,
                                   StringRedisTemplate redisTemplate,
                                   TransactionTemplate transactionTemplate,
                                   ObjectMapper objectMapper,
                                   Executor pushDispatchExecutor) {
        this.messageMapper = messageMapper;
        this.conversationMapper = conversationMapper;
        this.userService = userService;
        this.conversationService = conversationService;
        this.friendService = friendService;
        this.presenceService = presenceService;
        this.seqGeneratorService = seqGeneratorService;
        this.unreadService = unreadService;
        this.messagePushHelper = messagePushHelper;
        this.redisTemplate = redisTemplate;
        this.transactionTemplate = transactionTemplate;
        this.objectMapper = objectMapper;
        this.pushDispatchExecutor = pushDispatchExecutor;
    }

    public void setMessageCryptoService(MessageCryptoService messageCryptoService) {
        this.messageCryptoService = messageCryptoService;
    }

    public void setMessagePushHelper(MessagePushHelper messagePushHelper) {
        if (messagePushHelper != null) {
            this.messagePushHelper = messagePushHelper;
        }
    }

    public void relayRtcSignal(Long fromUserId, RtcSignalPayload payload) {
        if (payload == null || payload.getToUserId() == null || payload.getSignalType() == null
                || payload.getConversationId() == null) {
            throw new BizException(ErrorCode.BAD_REQUEST, "RTC 信令参数不完整");
        }
        Long toUserId = payload.getToUserId();
        if (fromUserId.equals(toUserId)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "不能给自己发起通话");
        }
        List<Long> members = conversationService.listMemberIds(payload.getConversationId());
        if (!members.contains(fromUserId) || !members.contains(toUserId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "无权在该会话发起音视频通话");
        }
        if (friendService != null && ("OFFER".equalsIgnoreCase(payload.getSignalType())
                || "RENEGOTIATE".equalsIgnoreCase(payload.getSignalType()))) {
            friendService.assertCanDirectChat(fromUserId, toUserId);
        }

        payload.setFromUserId(fromUserId);
        payload.setFromNickname(userService.getNicknameCached(fromUserId));
        payload.setFromAvatar(userService.getAvatarCached(fromUserId));

        String sig = payload.getSignalType().toUpperCase();
        if ("OFFER".equals(sig)) {
            boolean peerReachable;
            if (presenceService != null) {
                peerReachable = presenceService.isOnlineVisibleTo(toUserId, fromUserId);
            } else {
                String peerRoute = redisTemplate.opsForValue().get(RedisKeys.userRoute(toUserId));
                peerReachable = peerRoute != null && !peerRoute.isBlank();
            }
            if (!peerReachable) {
                RtcSignalPayload offlineReject = RtcSignalPayload.builder()
                        .callId(payload.getCallId())
                        .conversationId(payload.getConversationId())
                        .fromUserId(toUserId)
                        .toUserId(fromUserId)
                        .signalType("REJECT")
                        .mediaType(payload.getMediaType())
                        .reason("对方当前不在线，暂时无法发起通话")
                        .build();
                pushDispatchExecutor.execute(() ->
                        messagePushHelper.pushSync(List.of(fromUserId), WsPacket.of(WsPacketType.RTC_SIGNAL, offlineReject)));
                return;
            }
            saveRtcCallOfferSession(payload, fromUserId, toUserId);
        } else if ("ANSWER".equals(sig)) {
            markRtcCallAnsweredIfFirst(payload.getCallId(), fromUserId);
        }

        WsPacket<RtcSignalPayload> packet = WsPacket.of(WsPacketType.RTC_SIGNAL, payload);
        messagePushHelper.pushSync(List.of(toUserId), packet);
        if ("ANSWER".equals(sig) || "REJECT".equals(sig) || "HANGUP".equals(sig)) {
            pushDispatchExecutor.execute(() -> {
                messagePushHelper.pushSync(List.of(fromUserId), packet);
                if ("REJECT".equals(sig) || "HANGUP".equals(sig)) {
                    recordRtcCallEndedIfNeeded(payload, sig);
                }
            });
        } else if ("BUSY".equals(sig)) {
            pushDispatchExecutor.execute(() -> recordRtcCallEndedIfNeeded(payload, sig));
        }
    }

    private void saveRtcCallOfferSession(RtcSignalPayload payload, Long callerId, Long calleeId) {
        if (payload.getCallId() == null || payload.getCallId().isBlank() || payload.getConversationId() == null) {
            return;
        }
        try {
            ObjectNode meta = objectMapper.createObjectNode();
            meta.put("callId", payload.getCallId());
            meta.put("callerId", callerId);
            meta.put("calleeId", calleeId);
            meta.put("conversationId", payload.getConversationId());
            meta.put("mediaType", "VIDEO".equalsIgnoreCase(payload.getMediaType()) ? "VIDEO" : "AUDIO");
            meta.put("createdAt", System.currentTimeMillis());
            meta.put("answeredAt", 0L);
            redisTemplate.opsForValue().setIfAbsent(
                    RedisKeys.rtcCallSession(payload.getCallId()),
                    objectMapper.writeValueAsString(meta),
                    Duration.ofHours(4));
            redisTemplate.opsForValue().set(
                    RedisKeys.rtcPendingOffer(payload.getConversationId(), callerId),
                    payload.getCallId(),
                    Duration.ofSeconds(60));
        } catch (Exception e) {
            log.debug("记录 RTC 通话会话元数据失败: callId={}, err={}", payload.getCallId(), e.getMessage());
        }
    }

    private void markRtcCallAnsweredIfFirst(String callId, Long answerUserId) {
        if (callId == null || callId.isBlank()) {
            return;
        }
        String key = RedisKeys.rtcCallSession(callId);
        try {
            String raw = redisTemplate.opsForValue().get(key);
            if (raw == null || raw.isBlank()) {
                return;
            }
            ObjectNode meta = (ObjectNode) objectMapper.readTree(raw);
            long answeredAt = meta.path("answeredAt").asLong(0L);
            long callerId = meta.path("callerId").asLong(0L);
            long calleeId = meta.path("calleeId").asLong(0L);
            long convId = meta.path("conversationId").asLong(0L);
            if (answeredAt == 0L && calleeId == answerUserId) {
                meta.put("answeredAt", System.currentTimeMillis());
                redisTemplate.opsForValue().set(key, objectMapper.writeValueAsString(meta), Duration.ofHours(4));
                if (convId > 0L) {
                    redisTemplate.delete(RedisKeys.rtcPendingOffer(convId, callerId));
                    redisTemplate.delete(RedisKeys.rtcPendingOffer(convId, calleeId));
                }
            }
        } catch (Exception e) {
            log.debug("更新 RTC 通话接通时间失败: callId={}, err={}", callId, e.getMessage());
        }
    }

    private void recordRtcCallEndedIfNeeded(RtcSignalPayload payload, String endSignal) {
        String callId = payload.getCallId();
        if (callId == null || callId.isBlank()) {
            return;
        }
        String sessionKey = RedisKeys.rtcCallSession(callId);
        String raw = redisTemplate.opsForValue().get(sessionKey);
        if (raw == null || raw.isBlank()) {
            return;
        }
        try {
            JsonNode meta = objectMapper.readTree(raw);
            Long convId = meta.path("conversationId").asLong(0L);
            Long callerId = meta.path("callerId").asLong(0L);
            Long calleeId = meta.path("calleeId").asLong(0L);
            Long actorId = payload.getFromUserId();
            if (actorId == null || (!actorId.equals(callerId) && !actorId.equals(calleeId))) {
                log.warn("拦截非通话参与者的结束信令记账请求: callId={}, actorId={}", callId, actorId);
                return;
            }
            Boolean acquired = redisTemplate.opsForValue().setIfAbsent(
                    RedisKeys.rtcCallRecordLock(callId), "1", Duration.ofHours(24));
            if (Boolean.FALSE.equals(acquired)) {
                return;
            }
            String mediaType = "VIDEO".equalsIgnoreCase(meta.path("mediaType").asText("AUDIO")) ? "VIDEO" : "AUDIO";
            long answeredAt = meta.path("answeredAt").asLong(0L);
            if (convId <= 0L || callerId <= 0L || calleeId <= 0L) {
                return;
            }
            String callerPendingKey = RedisKeys.rtcPendingOffer(convId, callerId);
            String callerPendingCallId = redisTemplate.opsForValue().get(callerPendingKey);
            if (callId.equals(callerPendingCallId)) {
                redisTemplate.delete(callerPendingKey);
            }
            if ("BUSY".equals(endSignal) && answeredAt == 0L) {
                String reversePendingCallId = redisTemplate.opsForValue().get(RedisKeys.rtcPendingOffer(convId, calleeId));
                if (reversePendingCallId != null && !reversePendingCallId.isBlank() && !reversePendingCallId.equals(callId)) {
                    log.info("检测到同会话双向同时呼叫碰撞，跳过忙线落库: convId={}, callId={}, reverseCallId={}",
                            convId, callId, reversePendingCallId);
                    return;
                }
            }

            String callStatus;
            int durationSec = 0;
            String plainContent;
            if (answeredAt > 0L) {
                callStatus = "COMPLETED";
                durationSec = Math.max(1, (int) Math.round((System.currentTimeMillis() - answeredAt) / 1000.0));
                plainContent = "通话时长 " + formatCallDuration(durationSec);
            } else if ("REJECT".equals(endSignal)) {
                callStatus = "REJECTED";
                plainContent = "已拒绝";
            } else if ("BUSY".equals(endSignal)) {
                callStatus = "BUSY";
                plainContent = "对方忙线中";
            } else if ("呼叫超时".equals(payload.getReason())) {
                callStatus = "MISSED";
                plainContent = "对方无应答";
            } else {
                callStatus = "CANCELLED";
                plainContent = "已取消";
            }

            ObjectNode extraNode = objectMapper.createObjectNode();
            extraNode.put("callId", callId);
            extraNode.put("mediaType", mediaType);
            extraNode.put("callStatus", callStatus);
            extraNode.put("durationSec", durationSec);
            extraNode.put("callerId", String.valueOf(callerId));
            extraNode.put("calleeId", String.valueOf(calleeId));
            String extraJson = objectMapper.writeValueAsString(extraNode);

            String clientMsgId = "call-rec-" + callId;
            String storedContent = messageCryptoService == null
                    ? plainContent
                    : messageCryptoService.encryptForStorage("CALL_RECORD", plainContent, convId);
            String convPreview = "VIDEO".equals(mediaType) ? "[视频通话]" : "[语音通话]";

            ImMessage saved;
            try {
                saved = transactionTemplate.execute(status -> {
                    Long seq = seqGeneratorService.nextSeq(convId);
                    ImMessage msg = new ImMessage();
                    msg.setConversationId(convId);
                    msg.setSenderId(callerId);
                    msg.setClientMsgId(clientMsgId);
                    msg.setSeq(seq);
                    msg.setMsgType("CALL_RECORD");
                    msg.setContent(storedContent);
                    msg.setExtra(extraJson);
                    msg.setStatus(1);
                    messageMapper.insert(msg);

                    conversationMapper.updateLastMessage(convId, seq, msg.getId(), convPreview);
                    return msg;
                });
            } catch (DuplicateKeyException e) {
                log.debug("通话记录已存在，跳过重复落库: callId={}", callId);
                return;
            }
            if (saved == null) {
                return;
            }

            String callerNickname = userService.getNicknameCached(callerId);
            String callerAvatar = userService.getAvatarCached(callerId);
            List<Long> memberIds = List.of(callerId, calleeId);
            ChatPushPayload pushPayload = ChatPushPayload.builder()
                    .msgId(saved.getId())
                    .conversationId(convId)
                    .senderId(callerId)
                    .senderNickname(callerNickname)
                    .senderAvatar(callerAvatar)
                    .clientMsgId(clientMsgId)
                    .seq(saved.getSeq())
                    .msgType("CALL_RECORD")
                    .content(plainContent)
                    .extra(extraJson)
                    .status(1)
                    .createdAt(System.currentTimeMillis())
                    .build();

            unreadService.incrementUnreadForMembers(convId, callerId, memberIds);
            unreadService.clearSenderUnreadFast(callerId, convId);
            messagePushHelper.pushSync(memberIds, WsPacket.of(WsPacketType.CHAT_PUSH, pushPayload));
        } catch (Exception e) {
            log.warn("落库通话记录消息失败: callId={}, err={}", callId, e.getMessage());
        } finally {
            redisTemplate.delete(sessionKey);
        }
    }

    static String formatCallDuration(int totalSeconds) {
        int safe = Math.max(0, totalSeconds);
        int hours = safe / 3600;
        int minutes = (safe % 3600) / 60;
        int seconds = safe % 60;
        if (hours > 0) {
            return String.format("%d:%02d:%02d", hours, minutes, seconds);
        }
        return String.format("%02d:%02d", minutes, seconds);
    }
}
