package com.imagent.server.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.imagent.common.constant.MqConstants;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.mq.GatewayPushEvent;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.protocol.payload.ChatPushPayload;
import com.imagent.common.protocol.payload.ChatSendPayload;
import com.imagent.common.protocol.payload.MsgRecallPayload;
import com.imagent.common.protocol.payload.ReadReceiptPayload;
import com.imagent.common.protocol.payload.RtcSignalPayload;
import com.imagent.common.protocol.payload.ServerAckPayload;
import com.imagent.common.protocol.payload.TypingPayload;
import com.imagent.server.common.TxAfterCommit;
import com.imagent.server.dto.ConversationVO;
import com.imagent.server.dto.GlobalSearchVO;
import com.imagent.server.dto.InternalAgentReplyRequest;
import com.imagent.server.dto.MessageVO;
import com.imagent.server.dto.ReactionGroupVO;
import com.imagent.server.dto.UserProfileVO;
import com.imagent.server.entity.ImConversation;
import com.imagent.server.entity.ImGroupReminder;
import com.imagent.server.entity.ImMessage;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImMessageMapper;
import com.imagent.server.mapper.ImUserMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.stream.Collectors;

@Slf4j
@Service
public class MessageService {

    private static final Duration IDEMPOTENCY_TTL = Duration.ofMinutes(10);
    private static final long RECALL_WINDOW_SECONDS = 120L;
    private static final int MAX_CLIENT_CONTENT_LENGTH = 20000;
    private static final int MAX_CLIENT_EXTRA_LENGTH = 32768;
    private static final Set<String> ALLOWED_CLIENT_MSG_TYPES = Set.of(
            "TEXT", "IMAGE", "FILE", "AUDIO", "VIDEO", "FORWARD_BUNDLE", "E2EE_TEXT"
    );
    private static final DateTimeFormatter REMIND_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");

    private final ImMessageMapper messageMapper;
    private final ImConversationMapper conversationMapper;
    private final ImUserMapper userMapper;
    private final UserService userService;
    private final ConversationService conversationService;
    private final FriendService friendService;
    private final PresenceService presenceService;
    private final SeqGeneratorService seqGeneratorService;
    private final UnreadService unreadService;
    private final AgentBridgeService agentBridgeService;
    private final RateLimitService rateLimitService;
    private final MessageCollabService collabService;
    private final StringRedisTemplate redisTemplate;
    private final RabbitTemplate rabbitTemplate;
    private final TransactionTemplate transactionTemplate;
    private final ObjectMapper objectMapper;
    private final Executor pushDispatchExecutor;
    private MessageCryptoService messageCryptoService;
    private FileSignService fileSignService;
    private FileStorageService fileStorageService;
    private WebPushService webPushService;

    public MessageService(ImMessageMapper messageMapper,
                          ImConversationMapper conversationMapper,
                          ImUserMapper userMapper,
                          UserService userService,
                          ConversationService conversationService,
                          FriendService friendService,
                          PresenceService presenceService,
                          SeqGeneratorService seqGeneratorService,
                          UnreadService unreadService,
                          AgentBridgeService agentBridgeService,
                          RateLimitService rateLimitService,
                          MessageCollabService collabService,
                          StringRedisTemplate redisTemplate,
                          RabbitTemplate rabbitTemplate,
                          TransactionTemplate transactionTemplate,
                          ObjectMapper objectMapper,
                          @Qualifier("pushDispatchExecutor") Executor pushDispatchExecutor) {
        this.messageMapper = messageMapper;
        this.conversationMapper = conversationMapper;
        this.userMapper = userMapper;
        this.userService = userService;
        this.conversationService = conversationService;
        this.friendService = friendService;
        this.presenceService = presenceService;
        this.seqGeneratorService = seqGeneratorService;
        this.unreadService = unreadService;
        this.agentBridgeService = agentBridgeService;
        this.rateLimitService = rateLimitService;
        this.collabService = collabService;
        this.redisTemplate = redisTemplate;
        this.rabbitTemplate = rabbitTemplate;
        this.transactionTemplate = transactionTemplate;
        this.objectMapper = objectMapper;
        this.pushDispatchExecutor = pushDispatchExecutor;
    }

    @Autowired(required = false)
    public void setMessageCryptoService(MessageCryptoService messageCryptoService) {
        this.messageCryptoService = messageCryptoService;
    }

    @Autowired(required = false)
    public void setFileSignService(FileSignService fileSignService) {
        this.fileSignService = fileSignService;
    }

    @Autowired(required = false)
    public void setFileStorageService(FileStorageService fileStorageService) {
        this.fileStorageService = fileStorageService;
    }

    @Autowired(required = false)
    public void setWebPushService(WebPushService webPushService) {
        this.webPushService = webPushService;
    }

    /**
     * 游标分页拉取历史消息：基于 uk_conv_seq (conversation_id, seq) 走索引范围扫描，避免 OFFSET 深分页
     */
    public List<MessageVO> listHistory(Long userId, Long conversationId, Long beforeSeq, int limit) {
        if (!conversationService.isMember(conversationId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        long clearedBeforeSeq = conversationService.getClearedBeforeSeq(conversationId, userId);
        int safeLimit = Math.min(Math.max(limit, 1), 100);
        LambdaQueryWrapper<ImMessage> wrapper = new LambdaQueryWrapper<ImMessage>()
                .eq(ImMessage::getConversationId, conversationId)
                .gt(clearedBeforeSeq > 0, ImMessage::getSeq, clearedBeforeSeq)
                .lt(beforeSeq != null && beforeSeq > 0, ImMessage::getSeq, beforeSeq)
                .orderByDesc(ImMessage::getSeq)
                .last("LIMIT " + safeLimit);
        List<ImMessage> messages = messageMapper.selectList(wrapper);
        if (messages.isEmpty()) {
            return Collections.emptyList();
        }
        Collections.reverse(messages);
        return toMessageVOs(messages, userId);
    }

    /**
     * 会话内历史关键词搜索（兼容服务端静态加密落盘消息，跳过已撤回、已清空与 E2EE 私密密文）
     */
    public List<MessageVO> searchMessages(Long userId, Long conversationId, String keyword, int limit) {
        if (!conversationService.isMember(conversationId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        if (keyword == null || keyword.isBlank()) {
            return Collections.emptyList();
        }
        long clearedBeforeSeq = conversationService.getClearedBeforeSeq(conversationId, userId);
        int safeLimit = Math.min(Math.max(limit, 1), 50);
        String kwLower = keyword.trim().toLowerCase();

        // 拉取近期消息并在内存透明解密匹配，兼顾静态加密与大小写无关搜索
        List<ImMessage> candidates = messageMapper.selectList(
                new LambdaQueryWrapper<ImMessage>()
                        .eq(ImMessage::getConversationId, conversationId)
                        .gt(clearedBeforeSeq > 0, ImMessage::getSeq, clearedBeforeSeq)
                        .eq(ImMessage::getStatus, 1)
                        .orderByDesc(ImMessage::getSeq)
                        .last("LIMIT 400"));
        if (candidates.isEmpty()) {
            return Collections.emptyList();
        }
        List<ImMessage> matched = new ArrayList<>();
        for (ImMessage m : candidates) {
            if (MessageCryptoService.MSG_TYPE_E2EE.equals(m.getMsgType())) {
                continue;
            }
            String plain = decryptFromStorage(m.getMsgType(), m.getContent(), m.getConversationId());
            if (plain.toLowerCase().contains(kwLower)) {
                matched.add(m);
                if (matched.size() >= safeLimit) {
                    break;
                }
            }
        }
        return matched.isEmpty() ? Collections.emptyList() : toMessageVOs(matched, userId);
    }

    /**
     * 跨会话全局搜索：一次返回匹配的好友、群聊/会话、跨会话聊天记录以及文件/音视频名
     */
    public GlobalSearchVO globalSearch(Long userId, String keyword, int limit) {
        if (keyword == null || keyword.isBlank()) {
            return GlobalSearchVO.builder()
                    .friends(Collections.emptyList())
                    .conversations(Collections.emptyList())
                    .messages(Collections.emptyList())
                    .files(Collections.emptyList())
                    .build();
        }
        String kw = keyword.trim();
        String kwLower = kw.toLowerCase();
        int safeLimit = Math.min(Math.max(limit, 1), 30);

        List<UserProfileVO> friends = friendService != null
                ? friendService.listFriends(userId, kw)
                : Collections.emptyList();

        List<ConversationVO> allConvs = conversationService.listMyConversations(userId);
        Map<Long, ConversationVO> convMap = new HashMap<>();
        List<ConversationVO> matchedConvs = new ArrayList<>();
        for (ConversationVO c : allConvs) {
            convMap.put(c.getId(), c);
            String title = c.getTitle() == null ? "" : c.getTitle().toLowerCase();
            String remark = c.getGroupRemark() == null ? "" : c.getGroupRemark().toLowerCase();
            if (title.contains(kwLower) || remark.contains(kwLower)) {
                matchedConvs.add(c);
            }
        }

        List<GlobalSearchVO.GlobalMessageHit> msgHits = new ArrayList<>();
        List<GlobalSearchVO.GlobalMessageHit> fileHits = new ArrayList<>();

        if (!allConvs.isEmpty()) {
            List<Long> convIds = allConvs.stream().map(ConversationVO::getId).toList();
            List<ImMessage> recent = messageMapper.selectList(
                    new LambdaQueryWrapper<ImMessage>()
                            .in(ImMessage::getConversationId, convIds)
                            .eq(ImMessage::getStatus, 1)
                            .orderByDesc(ImMessage::getCreatedAt)
                            .last("LIMIT 600"));
            // 一次批量拉取当前用户在各会话的清空历史水位，消除 N+1 查询，并缓存解密明文避免命中后二次解密
            Map<Long, Long> clearedCache = conversationService.batchGetClearedBeforeSeq(userId, convIds);
            Map<Long, String> decryptedCache = new HashMap<>();
            Set<Long> senderIds = new HashSet<>();
            List<ImMessage> filtered = new ArrayList<>();
            for (ImMessage m : recent) {
                if (MessageCryptoService.MSG_TYPE_E2EE.equals(m.getMsgType())) {
                    continue;
                }
                long cleared = clearedCache.getOrDefault(m.getConversationId(), 0L);
                if (cleared > 0 && m.getSeq() <= cleared) {
                    continue;
                }
                String plain = decryptFromStorage(m.getMsgType(), m.getContent(), m.getConversationId());
                String extraStr = m.getExtra() == null ? "" : m.getExtra();
                boolean isMediaFile = "FILE".equals(m.getMsgType()) || "IMAGE".equals(m.getMsgType())
                        || "AUDIO".equals(m.getMsgType()) || "VIDEO".equals(m.getMsgType());
                if (plain.toLowerCase().contains(kwLower)
                        || (isMediaFile && extraStr.toLowerCase().contains(kwLower))) {
                    filtered.add(m);
                    decryptedCache.put(m.getId(), plain);
                    senderIds.add(m.getSenderId());
                }
            }

            Map<Long, ImUser> userMap = senderIds.isEmpty()
                    ? Collections.emptyMap()
                    : userMapper.selectBatchIds(senderIds).stream()
                    .collect(Collectors.toMap(ImUser::getId, u -> u, (a, b) -> a));

            for (ImMessage m : filtered) {
                ConversationVO conv = convMap.get(m.getConversationId());
                ImUser sender = userMap.get(m.getSenderId());
                String plain = decryptedCache.getOrDefault(m.getId(), "");
                GlobalSearchVO.GlobalMessageHit hit = GlobalSearchVO.GlobalMessageHit.builder()
                        .id(String.valueOf(m.getId()))
                        .conversationId(String.valueOf(m.getConversationId()))
                        .conversationTitle(conv != null ? conv.getTitle() : "会话")
                        .conversationType(conv != null ? conv.getType() : 1)
                        .seq(m.getSeq())
                        .senderNickname(sender != null ? sender.getNickname() : "用户" + m.getSenderId())
                        .msgType(m.getMsgType())
                        .content(plain)
                        .extra(resignExtraLocalUrls(m.getExtra()))
                        .createdAt(m.getCreatedAt().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli())
                        .build();

                boolean isFile = "FILE".equals(m.getMsgType()) || "IMAGE".equals(m.getMsgType())
                        || "AUDIO".equals(m.getMsgType()) || "VIDEO".equals(m.getMsgType());
                if (isFile) {
                    if (fileHits.size() < safeLimit) {
                        fileHits.add(hit);
                    }
                } else if (msgHits.size() < safeLimit) {
                    msgHits.add(hit);
                }
                if (msgHits.size() >= safeLimit && fileHits.size() >= safeLimit) {
                    break;
                }
            }
        }

        return GlobalSearchVO.builder()
                .friends(friends.stream().limit(safeLimit).toList())
                .conversations(matchedConvs.stream().limit(safeLimit).toList())
                .messages(msgHits)
                .files(fileHits)
                .build();
    }

    /**
     * WebRTC 1v1 音视频通话与屏幕共享信令中继（强绑定 fromUserId，校验会话成员与好友关系）
     */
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
                // 同时校验真实在线路由与隐身隐私策略（全员隐身 / 不给谁看 / 部分可见未在白名单均视作不可呼叫，防探测在线状态）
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
                        dispatchPushToMembers(List.of(fromUserId), WsPacket.of(WsPacketType.RTC_SIGNAL, offlineReject)));
                return;
            }
            saveRtcCallOfferSession(payload, fromUserId, toUserId);
        } else if ("ANSWER".equals(sig)) {
            markRtcCallAnsweredIfFirst(payload.getCallId(), fromUserId);
        }

        WsPacket<RtcSignalPayload> packet = WsPacket.of(WsPacketType.RTC_SIGNAL, payload);
        // 同步直推给对端，确保 OFFER / ANSWER / ICE 严格按到达顺序入队，避免线程池重排导致 ICE 抢跑
        dispatchPushToMembers(List.of(toUserId), packet);
        // 接听/拒接/挂断同时同步给自己的其他在线端，自动停止其他端振铃
        if ("ANSWER".equals(sig) || "REJECT".equals(sig) || "HANGUP".equals(sig)) {
            pushDispatchExecutor.execute(() -> {
                dispatchPushToMembers(List.of(fromUserId), packet);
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
            // 仅在被叫首次接听时记录接通时刻，后续屏幕共享 RENEGOTIATE 的 ANSWER 不覆盖接通时间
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
            // 同会话双向同时呼叫碰撞兜底：若对方同期也向本方发起了未应答 OFFER，则旧端回复的 BUSY 属于呼叫碰撞，不写入「忙线未接听」垃圾记录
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
            String storedContent = encryptForStorage("CALL_RECORD", plainContent, convId);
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
            dispatchPushToMembers(memberIds, WsPacket.of(WsPacketType.CHAT_PUSH, pushPayload));
        } catch (Exception e) {
            log.warn("落库通话记录消息失败: callId={}, err={}", callId, e.getMessage());
        } finally {
            redisTemplate.delete(sessionKey);
        }
    }

    private static String formatCallDuration(int totalSeconds) {
        int safe = Math.max(0, totalSeconds);
        int hours = safe / 3600;
        int minutes = (safe % 3600) / 60;
        int seconds = safe % 60;
        if (hours > 0) {
            return String.format("%d:%02d:%02d", hours, minutes, seconds);
        }
        return String.format("%02d:%02d", minutes, seconds);
    }

    /**
     * 推拉结合离线增量同步：基于 uk_conv_seq (conversation_id, seq) 联合索引范围扫描
     */
    public List<MessageVO> syncAfterSeq(Long userId, Long conversationId, Long afterSeq, int limit) {
        if (!conversationService.isMember(conversationId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        long clearedBeforeSeq = conversationService.getClearedBeforeSeq(conversationId, userId);
        long safeAfterSeq = Math.max((afterSeq == null || afterSeq < 0) ? 0L : afterSeq, clearedBeforeSeq);
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        List<ImMessage> messages = messageMapper.selectList(
                new LambdaQueryWrapper<ImMessage>()
                        .eq(ImMessage::getConversationId, conversationId)
                        .gt(ImMessage::getSeq, safeAfterSeq)
                        .orderByAsc(ImMessage::getSeq)
                        .last("LIMIT " + safeLimit));
        if (messages.isEmpty()) {
            return Collections.emptyList();
        }
        return toMessageVOs(messages, userId);
    }

    /**
     * 处理客户端自动已读回执（MSG_ACK 或 HTTP 已读上报）：
     * 若当前用户在对该会话隐身，则静默忽略自动已读上报，不推进已读水位、不广播 READ_RECEIPT；
     * 仅在用户主动触发“手动标为已读”（ackReadManual）时才上报。
     */
    public void ackRead(Long userId, Long conversationId, Long seq) {
        List<Long> memberIds = conversationService.listMemberIds(conversationId);
        if (!memberIds.contains(userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "无权操作该会话已读状态");
        }
        if (presenceService != null && presenceService.isStealthInConversation(userId, memberIds)) {
            log.debug("用户处于隐身状态，已拦截自动已读回执: userId={}, convId={}, seq={}", userId, conversationId, seq);
            return;
        }
        applyReadAck(userId, conversationId, seq, memberIds);
    }

    /**
     * 用户主动点击“手动标为已读”：即使当前处于隐身状态，也立即推进已读水位并向会话其他成员广播 READ_RECEIPT
     */
    public void ackReadManual(Long userId, Long conversationId) {
        List<Long> memberIds = conversationService.listMemberIds(conversationId);
        if (!memberIds.contains(userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "无权操作该会话已读状态");
        }
        ImConversation conv = conversationMapper.selectById(conversationId);
        long currentSeq = (conv != null && conv.getCurrentSeq() != null) ? conv.getCurrentSeq() : 0L;
        applyReadAck(userId, conversationId, currentSeq, memberIds);
    }

    private void applyReadAck(Long userId, Long conversationId, Long seq, List<Long> memberIds) {
        boolean advanced = unreadService.markAsRead(userId, conversationId, seq);
        if (advanced && seq != null && seq > 0) {
            List<Long> others = memberIds.stream().filter(id -> !id.equals(userId)).toList();
            if (!others.isEmpty()) {
                ReadReceiptPayload receipt = ReadReceiptPayload.builder()
                        .conversationId(conversationId)
                        .userId(userId)
                        .lastReadSeq(seq)
                        .build();
                pushDispatchExecutor.execute(() ->
                        dispatchPushToMembers(others, WsPacket.of(WsPacketType.READ_RECEIPT, receipt)));
            }
        }
    }

    /**
     * 消息撤回：校验发送者本人 + 2 分钟时间窗，更新 status=2 并全会话广播 MSG_RECALL 信令
     */
    public void recallMessage(Long userId, Long msgId) {
        ImMessage msg = messageMapper.selectById(msgId);
        if (msg == null) {
            throw new BizException(ErrorCode.NOT_FOUND, "消息不存在");
        }
        if (!userId.equals(msg.getSenderId())) {
            throw new BizException(ErrorCode.FORBIDDEN, "只能撤回自己发送的消息");
        }
        if (!conversationService.isMember(msg.getConversationId(), userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你已不在该会话中，无法撤回消息");
        }
        if ("CALL_RECORD".equals(msg.getMsgType())) {
            throw new BizException(ErrorCode.BAD_REQUEST, "通话记录消息不可撤回");
        }
        if (Integer.valueOf(2).equals(msg.getStatus())) {
            return;
        }
        if (msg.getCreatedAt() != null
                && Duration.between(msg.getCreatedAt(), LocalDateTime.now()).toSeconds() > RECALL_WINDOW_SECONDS) {
            throw new BizException(ErrorCode.BAD_REQUEST, "发送超过 2 分钟的消息不可撤回");
        }

        ImMessage update = new ImMessage();
        update.setId(msgId);
        update.setStatus(2);
        update.setContent("已撤回一条消息");
        messageMapper.updateById(update);

        String operatorNickname = userService.getNicknameCached(userId);
        // 若撤回的是会话最后一条消息，同步刷新会话列表预览；若该消息处于置顶状态，同步取消置顶
        conversationMapper.updatePreviewIfLastMessage(
                msg.getConversationId(), msgId, operatorNickname + " 撤回了一条消息");
        if (collabService != null) {
            collabService.removePinOnRecall(msg.getConversationId(), msgId, userId);
        }
        List<Long> memberIds = conversationService.listMemberIds(msg.getConversationId());
        MsgRecallPayload recallPayload = MsgRecallPayload.builder()
                .conversationId(msg.getConversationId())
                .msgId(msgId)
                .seq(msg.getSeq())
                .operatorId(userId)
                .operatorNickname(operatorNickname)
                .build();

        pushDispatchExecutor.execute(() ->
                dispatchPushToMembers(memberIds, WsPacket.of(WsPacketType.MSG_RECALL, recallPayload)));
    }

    /**
     * 正在输入瞬时信令（TYPING）：零 DB 写入、零 seq 分配、仅查 Redis 缓存并向会话其他在线成员内存推送
     */
    public void broadcastTyping(Long userId, Long conversationId, boolean typing) {
        List<Long> memberIds = conversationService.listMemberIds(conversationId);
        if (!memberIds.contains(userId)) {
            return;
        }
        List<Long> rawTargets = memberIds.stream().filter(id -> !id.equals(userId)).toList();
        List<Long> targets = presenceService != null
                ? presenceService.filterVisibleReceivers(userId, rawTargets)
                : rawTargets;
        if (targets.isEmpty()) {
            return;
        }
        String nickname = userService.getNicknameCached(userId);
        TypingPayload payload = TypingPayload.builder()
                .conversationId(conversationId)
                .userId(userId)
                .nickname(nickname)
                .typing(typing)
                .build();
        pushDispatchExecutor.execute(() ->
                dispatchPushToMembers(targets, WsPacket.of(WsPacketType.TYPING, payload)));
    }

    /**
     * 发布群系统灰条通知（拉人/踢人/改群名/退群）
     */
    public void publishSystemMessage(Long convId, Long operatorId, String content) {
        String clientMsgId = "sys-" + UUID.randomUUID().toString().substring(0, 12);
        ImMessage saved = transactionTemplate.execute(status -> {
            Long seq = seqGeneratorService.nextSeq(convId);
            ImMessage msg = new ImMessage();
            msg.setConversationId(convId);
            msg.setSenderId(operatorId);
            msg.setClientMsgId(clientMsgId);
            msg.setSeq(seq);
            msg.setMsgType("SYSTEM");
            msg.setContent(content);
            msg.setStatus(1);
            messageMapper.insert(msg);
            conversationMapper.updateLastMessage(convId, seq, msg.getId(), "[系统] " + content);
            return msg;
        });
        if (saved == null) {
            return;
        }
        List<Long> memberIds = conversationService.listMemberIds(convId);
        ChatPushPayload pushPayload = ChatPushPayload.builder()
                .msgId(saved.getId())
                .conversationId(convId)
                .senderId(operatorId)
                .senderNickname("系统通知")
                .clientMsgId(clientMsgId)
                .seq(saved.getSeq())
                .msgType("SYSTEM")
                .content(content)
                .status(1)
                .createdAt(System.currentTimeMillis())
                .build();
        pushDispatchExecutor.execute(() ->
                dispatchPushToMembers(memberIds, WsPacket.of(WsPacketType.CHAT_PUSH, pushPayload)));
    }

    /**
     * 可靠消息受理：
     * 1. Redis 幂等缓存拦截弱网重传；
     * 2. TransactionTemplate 事务内分配并发安全 seq 并落库（MySQL 唯一索引 uk_sender_client_msg 兜底并发重传）；
     * 3. 事务提交后卸载至平台线程池异步递增未读数、写入 @ 提醒并投递 RabbitMQ。
     */
    public ServerAckPayload processIncomingMessage(Long senderId, ChatSendPayload payload) {
        Long convId = payload.getConversationId();
        if (convId == null || payload.getContent() == null || payload.getContent().isBlank()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "会话ID和消息内容不能为空");
        }
        List<Long> memberIds = conversationService.listMemberIds(convId);
        if (!memberIds.contains(senderId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "无权向该会话发送消息");
        }
        // 单聊实时校验好友与拉黑状态（被拉黑或解除好友后立即拒收）
        if (memberIds.size() == 2 && friendService != null) {
            ImConversation conv = conversationMapper.selectById(convId);
            if (conv != null && Integer.valueOf(1).equals(conv.getType())) {
                Long peerId = memberIds.stream().filter(id -> !id.equals(senderId)).findFirst().orElse(null);
                friendService.assertCanDirectChat(senderId, peerId);
            }
        }

        String clientMsgId = (payload.getClientMsgId() == null || payload.getClientMsgId().isBlank())
                ? UUID.randomUUID().toString()
                : payload.getClientMsgId().trim();

        String idempKey = RedisKeys.msgIdempotency(senderId, clientMsgId);
        ServerAckPayload cachedAck = readCachedAck(idempKey);
        if (cachedAck != null) {
            log.info("命中 Redis 幂等缓存，跳过重复落库: senderId={}, clientMsgId={}, seq={}",
                    senderId, clientMsgId, cachedAck.getSeq());
            return cachedAck;
        }

        rateLimitService.checkChatSendAllowed(senderId);

        String msgType = (payload.getMsgType() == null || payload.getMsgType().isBlank())
                ? "TEXT" : payload.getMsgType().trim().toUpperCase();
        if (!ALLOWED_CLIENT_MSG_TYPES.contains(msgType)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "不支持的消息类型: " + msgType);
        }
        String plainContent = payload.getContent() == null ? "" : payload.getContent();
        if (plainContent.length() > MAX_CLIENT_CONTENT_LENGTH) {
            throw new BizException(ErrorCode.BAD_REQUEST, "消息内容超过最大长度限制");
        }
        if (payload.getExtra() != null && payload.getExtra().length() > MAX_CLIENT_EXTRA_LENGTH) {
            throw new BizException(ErrorCode.BAD_REQUEST, "消息扩展元数据超过最大长度限制");
        }
        validateClientExtraAttachments(senderId, payload.getExtra());

        boolean triggerAgent = "TEXT".equals(msgType)
                && agentBridgeService.shouldTriggerAgent(payload.getMentionAgent(), plainContent);
        if (triggerAgent) {
            boolean usingByok = agentBridgeService.isUserUsingByok(senderId);
            rateLimitService.checkAgentTriggerAllowed(senderId, usingByok);
        }

        String replyToSender = null;
        String replyToContent = null;
        String replyToMsgType = null;
        String replyToThumbnailUrl = null;
        Long verifiedReplyToMsgId = null;
        if (payload.getReplyToMsgId() != null) {
            ImMessage target = messageMapper.selectById(payload.getReplyToMsgId());
            if (target == null || !convId.equals(target.getConversationId())) {
                throw new BizException(ErrorCode.FORBIDDEN, "引用的消息不存在或不属于当前会话");
            }
            verifiedReplyToMsgId = target.getId();
            replyToSender = userService.getNicknameCached(target.getSenderId());
            String targetPlain = decryptFromStorage(target.getMsgType(), target.getContent(), convId);
            boolean targetRecalled = Integer.valueOf(2).equals(target.getStatus());
            replyToMsgType = targetRecalled ? null : target.getMsgType();
            replyToContent = targetRecalled
                    ? "已撤回一条消息"
                    : buildPreview(target.getMsgType(), targetPlain);
            replyToThumbnailUrl = extractReplyThumbnailUrl(target, targetPlain);
        }

        String storedContent = encryptForStorage(msgType, plainContent, convId);
        String mergedExtra = mergeAtUsersIntoExtra(payload.getExtra(), payload.getAtUserIds());
        String preview = buildPreview(msgType, plainContent);
        ImMessage savedMessage;
        try {
            Long finalReplyToMsgId = verifiedReplyToMsgId;
            savedMessage = transactionTemplate.execute(status -> {
                Long seq = seqGeneratorService.nextSeq(convId);
                ImMessage message = new ImMessage();
                message.setConversationId(convId);
                message.setSenderId(senderId);
                message.setClientMsgId(clientMsgId);
                message.setSeq(seq);
                message.setMsgType(msgType);
                message.setContent(storedContent);
                message.setReplyToMsgId(finalReplyToMsgId);
                message.setExtra(mergedExtra);
                message.setStatus(1);
                messageMapper.insert(message);

                conversationMapper.updateLastMessage(convId, seq, message.getId(), preview);
                return message;
            });
        } catch (DuplicateKeyException e) {
            log.warn("触发数据库唯一索引幂等兜底: senderId={}, clientMsgId={}", senderId, clientMsgId);
            ImMessage existing = messageMapper.selectOne(new LambdaQueryWrapper<ImMessage>()
                    .eq(ImMessage::getSenderId, senderId)
                    .eq(ImMessage::getClientMsgId, clientMsgId));
            if (existing == null) {
                throw e;
            }
            ServerAckPayload existingAck = ServerAckPayload.builder()
                    .clientMsgId(existing.getClientMsgId())
                    .msgId(existing.getId())
                    .conversationId(existing.getConversationId())
                    .seq(existing.getSeq())
                    .build();
            cacheAck(idempKey, existingAck);
            return existingAck;
        }

        if (savedMessage == null) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "消息落库失败");
        }

        ServerAckPayload ack = ServerAckPayload.builder()
                .clientMsgId(clientMsgId)
                .msgId(savedMessage.getId())
                .conversationId(convId)
                .seq(savedMessage.getSeq())
                .build();

        cacheAck(idempKey, ack);

        String senderNickname = userService.getNicknameCached(senderId);
        String senderAvatar = userService.getAvatarCached(senderId);
        String signedExtra = resignExtraLocalUrls(savedMessage.getExtra());
        ChatPushPayload pushPayload = ChatPushPayload.builder()
                .msgId(savedMessage.getId())
                .conversationId(convId)
                .senderId(senderId)
                .senderNickname(senderNickname)
                .senderAvatar(senderAvatar)
                .clientMsgId(clientMsgId)
                .seq(savedMessage.getSeq())
                .msgType(savedMessage.getMsgType())
                .content(plainContent)
                .replyToMsgId(savedMessage.getReplyToMsgId())
                .replyToSender(replyToSender)
                .replyToContent(replyToContent)
                .replyToMsgType(replyToMsgType)
                .replyToThumbnailUrl(replyToThumbnailUrl)
                .extra(signedExtra)
                .atUserIds(payload.getAtUserIds())
                .status(1)
                .createdAt(System.currentTimeMillis())
                .build();

        List<String> atUserIds = payload.getAtUserIds();
        pushDispatchExecutor.execute(() -> {
            try {
                unreadService.incrementUnreadForMembers(convId, senderId, memberIds);
                unreadService.markMentioned(convId, senderId, savedMessage.getSeq(), atUserIds, memberIds);
                unreadService.clearSenderUnreadFast(senderId, convId);
                dispatchPushToMembers(memberIds, WsPacket.of(WsPacketType.CHAT_PUSH, pushPayload), senderNickname, preview, convId, senderId);
                if (triggerAgent) {
                    agentBridgeService.enqueueAgentTask(convId, senderId, savedMessage.getId(), plainContent);
                }
            } catch (Exception e) {
                log.error("异步推送/后处理消息失败: msgId={}, convId={}", savedMessage.getId(), convId, e);
            }
        });
        return ack;
    }

    /**
     * 供 im-agent 在流式生成结束（或被打断截断）后统一分配 seq 并持久化最终回复
     */
    public ServerAckPayload persistAgentReply(InternalAgentReplyRequest req) {
        Long convId = req.getConversationId();
        String clientMsgId = "agent-task-" + req.getTaskId();
        String msgType = req.getMsgType() == null ? "AGENT_TEXT" : req.getMsgType();
        String storedContent = encryptForStorage(msgType, req.getContent(), convId);
        ImMessage saved;
        try {
            saved = transactionTemplate.execute(status -> {
                Long seq = seqGeneratorService.nextSeq(convId);
                ImMessage message = new ImMessage();
                message.setConversationId(convId);
                message.setSenderId(AgentBridgeService.AI_ASSISTANT_USER_ID);
                message.setClientMsgId(clientMsgId);
                message.setSeq(seq);
                message.setMsgType(msgType);
                message.setContent(storedContent);
                message.setReplyToMsgId(req.getReplyToMsgId());
                message.setStatus(1);
                messageMapper.insert(message);

                String preview = "[AI助手] " + (req.getContent().length() > 50
                        ? req.getContent().substring(0, 50) + "..."
                        : req.getContent());
                conversationMapper.updateLastMessage(convId, seq, message.getId(), preview);
                return message;
            });
        } catch (DuplicateKeyException e) {
            ImMessage existing = messageMapper.selectOne(new LambdaQueryWrapper<ImMessage>()
                    .eq(ImMessage::getSenderId, AgentBridgeService.AI_ASSISTANT_USER_ID)
                    .eq(ImMessage::getClientMsgId, clientMsgId));
            if (existing == null) {
                throw e;
            }
            return ServerAckPayload.builder()
                    .clientMsgId(clientMsgId)
                    .msgId(existing.getId())
                    .conversationId(convId)
                    .seq(existing.getSeq())
                    .build();
        }

        if (saved == null) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "Agent 回复落库失败");
        }
        List<Long> memberIds = conversationService.listMemberIds(convId);
        unreadService.incrementUnreadForMembers(convId, AgentBridgeService.AI_ASSISTANT_USER_ID, memberIds);

        return ServerAckPayload.builder()
                .clientMsgId(clientMsgId)
                .msgId(saved.getId())
                .conversationId(convId)
                .seq(saved.getSeq())
                .build();
    }

    /**
     * 供 Redis ZSet 延迟队列调度器调用：到期自动落库并向全会话实时推送日程提醒卡片
     */
    public void publishScheduledReminder(ImGroupReminder reminder) {
        Long convId = reminder.getConversationId();
        String clientMsgId = "reminder-fire-" + reminder.getId();
        String timeStr = reminder.getRemindAt() != null ? reminder.getRemindAt().format(REMIND_FMT) : "";
        String title = reminder.getTitle() != null && !reminder.getTitle().isBlank()
                ? reminder.getTitle().trim()
                : "群聊日程提醒";
        String detail = reminder.getContent() != null ? reminder.getContent().trim() : "";
        StringBuilder body = new StringBuilder(title);
        if (!detail.isEmpty() && !detail.equals(title) && !detail.contains(title)) {
            body.append("\n").append(detail);
        }
        if (!timeStr.isEmpty()) {
            body.append("\n提醒时间：").append(timeStr);
        }
        String content = body.toString();

        String storedContent = encryptForStorage("REMINDER", content, convId);
        ImMessage saved;
        try {
            saved = transactionTemplate.execute(status -> {
                Long seq = seqGeneratorService.nextSeq(convId);
                ImMessage message = new ImMessage();
                message.setConversationId(convId);
                message.setSenderId(AgentBridgeService.AI_ASSISTANT_USER_ID);
                message.setClientMsgId(clientMsgId);
                message.setSeq(seq);
                message.setMsgType("REMINDER");
                message.setContent(storedContent);
                message.setStatus(1);
                messageMapper.insert(message);

                conversationMapper.updateLastMessage(convId, seq, message.getId(), "[日程提醒] " + reminder.getTitle());
                return message;
            });
        } catch (DuplicateKeyException e) {
            log.info("日程提醒消息已推送过，跳过重复落库: reminderId={}", reminder.getId());
            return;
        }

        if (saved == null) {
            return;
        }

        List<Long> memberIds = conversationService.listMemberIds(convId);
        ChatPushPayload pushPayload = ChatPushPayload.builder()
                .msgId(saved.getId())
                .conversationId(convId)
                .senderId(AgentBridgeService.AI_ASSISTANT_USER_ID)
                .senderNickname("AI 助手")
                .clientMsgId(clientMsgId)
                .seq(saved.getSeq())
                .msgType("REMINDER")
                .content(content)
                .status(1)
                .createdAt(System.currentTimeMillis())
                .build();

        TxAfterCommit.run(() -> pushDispatchExecutor.execute(() -> {
            unreadService.incrementUnreadForMembers(convId, AgentBridgeService.AI_ASSISTANT_USER_ID, memberIds);
            dispatchPushToMembers(memberIds, WsPacket.of(WsPacketType.CHAT_PUSH, pushPayload),
                    "群日程提醒", reminder.getTitle(), convId, AgentBridgeService.AI_ASSISTANT_USER_ID);
        }));
    }

    private String buildPreview(String msgType, String content) {
        if ("E2EE_TEXT".equals(msgType)) {
            return "[私密加密消息]";
        }
        if ("IMAGE".equals(msgType)) {
            return "[图片]";
        }
        if ("AUDIO".equals(msgType)) {
            return "[语音]";
        }
        if ("VIDEO".equals(msgType)) {
            return "[视频]";
        }
        if ("FILE".equals(msgType)) {
            return "[文件] " + (content.length() > 40 ? content.substring(0, 40) : content);
        }
        if ("FORWARD_BUNDLE".equals(msgType)) {
            return "[聊天记录] " + (content.length() > 36 ? content.substring(0, 36) : content);
        }
        if ("CALL_RECORD".equals(msgType)) {
            return "[通话] " + (content == null ? "" : content);
        }
        return content.length() > 60 ? content.substring(0, 60) + "..." : content;
    }

    private String mergeAtUsersIntoExtra(String extra, List<String> atUserIds) {
        if (atUserIds == null || atUserIds.isEmpty()) {
            return extra;
        }
        try {
            ObjectNode root;
            if (extra != null && !extra.isBlank()) {
                JsonNode parsed = objectMapper.readTree(extra);
                root = parsed.isObject() ? (ObjectNode) parsed : objectMapper.createObjectNode();
            } else {
                root = objectMapper.createObjectNode();
            }
            ArrayNode arr = objectMapper.createArrayNode();
            atUserIds.forEach(arr::add);
            root.set("atUserIds", arr);
            return objectMapper.writeValueAsString(root);
        } catch (Exception e) {
            return extra;
        }
    }

    private List<String> extractAtUserIds(String extra) {
        if (extra == null || extra.isBlank()) {
            return Collections.emptyList();
        }
        try {
            JsonNode root = objectMapper.readTree(extra);
            JsonNode arr = root.get("atUserIds");
            if (arr != null && arr.isArray()) {
                List<String> list = new ArrayList<>(arr.size());
                arr.forEach(n -> list.add(n.asText()));
                return list;
            }
        } catch (Exception ignored) {
        }
        return Collections.emptyList();
    }

    private ServerAckPayload readCachedAck(String idempKey) {
        String json = redisTemplate.opsForValue().get(idempKey);
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            return objectMapper.readValue(json, ServerAckPayload.class);
        } catch (Exception e) {
            log.warn("反序列化幂等缓存失败: key={}", idempKey, e);
            return null;
        }
    }

    private void cacheAck(String idempKey, ServerAckPayload ack) {
        try {
            redisTemplate.opsForValue().set(idempKey, objectMapper.writeValueAsString(ack), IDEMPOTENCY_TTL);
        } catch (Exception e) {
            log.warn("写入幂等缓存失败: key={}", idempKey, e);
        }
    }

    private List<MessageVO> toMessageVOs(List<ImMessage> messages, Long currentUserId) {
        Set<Long> userIds = new HashSet<>();
        List<Long> replyIds = new ArrayList<>();
        List<Long> msgIds = new ArrayList<>(messages.size());
        for (ImMessage m : messages) {
            msgIds.add(m.getId());
            userIds.add(m.getSenderId());
            if (m.getReplyToMsgId() != null) {
                replyIds.add(m.getReplyToMsgId());
            }
        }

        Map<Long, ImMessage> replyMap = replyIds.isEmpty()
                ? Collections.emptyMap()
                : messageMapper.selectBatchIds(replyIds).stream()
                .collect(Collectors.toMap(ImMessage::getId, m -> m, (a, b) -> a));
        replyMap.values().forEach(r -> userIds.add(r.getSenderId()));

        Map<Long, ImUser> userMap = userIds.isEmpty()
                ? Collections.emptyMap()
                : userMapper.selectBatchIds(userIds).stream()
                .collect(Collectors.toMap(ImUser::getId, u -> u, (a, b) -> a));

        Map<Long, List<ReactionGroupVO>> reactionMap = collabService.loadReactionsMap(msgIds, currentUserId);

        return messages.stream().map(m -> {
            ImMessage rawReplied = m.getReplyToMsgId() != null ? replyMap.get(m.getReplyToMsgId()) : null;
            // 双重纵深防御：历史脏数据若存在跨会话 replyToMsgId，读取阶段严格屏蔽，绝不跨会话解密泄露
            ImMessage replied = (rawReplied != null && Objects.equals(m.getConversationId(), rawReplied.getConversationId()))
                    ? rawReplied : null;
            ImUser replyUser = replied != null ? userMap.get(replied.getSenderId()) : null;
            String replySender = replied != null
                    ? (replyUser != null ? replyUser.getNickname() : "用户" + replied.getSenderId())
                    : null;
            String replyPlain = replied != null ? decryptFromStorage(replied.getMsgType(), replied.getContent(), m.getConversationId()) : null;
            boolean repliedRecalled = replied != null && Integer.valueOf(2).equals(replied.getStatus());
            String replyMsgType = (replied != null && !repliedRecalled) ? replied.getMsgType() : null;
            String replyContent = replied != null
                    ? (repliedRecalled ? "已撤回一条消息" : buildPreview(replied.getMsgType(), replyPlain))
                    : null;
            String replyThumbnailUrl = extractReplyThumbnailUrl(replied, replyPlain);
            ImUser sender = userMap.get(m.getSenderId());
            String plainContent = Integer.valueOf(2).equals(m.getStatus())
                    ? "已撤回一条消息"
                    : decryptFromStorage(m.getMsgType(), m.getContent(), m.getConversationId());
            return MessageVO.builder()
                    .id(m.getId())
                    .conversationId(m.getConversationId())
                    .senderId(m.getSenderId())
                    .senderNickname(sender != null ? sender.getNickname() : "用户" + m.getSenderId())
                    .senderAvatar(sender != null ? sender.getAvatar() : "")
                    .clientMsgId(m.getClientMsgId())
                    .seq(m.getSeq())
                    .msgType(m.getMsgType())
                    .content(plainContent)
                    .replyToMsgId(replied != null ? m.getReplyToMsgId() : null)
                    .replyToSender(replySender)
                    .replyToContent(replyContent)
                    .replyToMsgType(replyMsgType)
                    .replyToThumbnailUrl(replyThumbnailUrl)
                    .extra(resignExtraLocalUrls(m.getExtra()))
                    .atUserIds(extractAtUserIds(m.getExtra()))
                    .reactions(reactionMap.getOrDefault(m.getId(), Collections.emptyList()))
                    .status(Objects.requireNonNullElse(m.getStatus(), 1))
                    .createdAt(m.getCreatedAt() == null ? 0L : m.getCreatedAt().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli())
                    .build();
        }).toList();
    }

    private void dispatchPushToMembers(List<Long> memberIds, WsPacket<?> packet) {
        dispatchPushToMembers(memberIds, packet, null, null, null, null);
    }

    private void dispatchPushToMembers(List<Long> memberIds,
                                       WsPacket<?> packet,
                                       String pushTitle,
                                       String pushBody,
                                       Long convId,
                                       Long excludePushUserId) {
        if (memberIds.isEmpty()) {
            return;
        }
        List<String> routeKeys = memberIds.stream().map(RedisKeys::userRoute).toList();
        List<String> nodeEntries = redisTemplate.opsForValue().multiGet(routeKeys);
        if (nodeEntries == null) {
            return;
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
                        nodeToUsers.computeIfAbsent(nodeId, k -> new java.util.LinkedHashSet<>()).add(uid);
                    }
                }
            } else if (excludePushUserId == null || !excludePushUserId.equals(uid)) {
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

        if (webPushService != null && pushTitle != null && !offlineUsers.isEmpty()) {
            webPushService.sendPushToOfflineUsersAsync(
                    offlineUsers, pushTitle, pushBody, convId == null ? "" : String.valueOf(convId));
        }
    }

    private String encryptForStorage(String msgType, String content, Long conversationId) {
        if (messageCryptoService == null) {
            return content;
        }
        return messageCryptoService.encryptForStorage(msgType, content, conversationId);
    }

    private String decryptFromStorage(String msgType, String stored, Long conversationId) {
        if (messageCryptoService == null) {
            return stored;
        }
        return messageCryptoService.decryptFromStorage(msgType, stored, conversationId);
    }

    private void validateClientExtraAttachments(Long senderId, String extra) {
        if (extra == null || extra.isBlank()) {
            return;
        }
        JsonNode node;
        try {
            node = objectMapper.readTree(extra);
        } catch (Exception e) {
            throw new BizException(ErrorCode.BAD_REQUEST, "消息扩展字段必须是合法 JSON");
        }
        if (fileStorageService == null || !node.isObject()) {
            return;
        }
        for (String field : List.of("url", "thumbnailUrl")) {
            if (node.hasNonNull(field) && node.get(field).isTextual()) {
                String u = node.get(field).asText().trim();
                if (u.startsWith("/uploads/") && !fileStorageService.isValidLocalUploadPathForSender(senderId, u)) {
                    throw new BizException(ErrorCode.FORBIDDEN, "附件路径不存在或无权引用该本地文件");
                }
            }
        }
    }

    private String extractReplyThumbnailUrl(ImMessage replied, String replyPlain) {
        if (replied == null || Integer.valueOf(2).equals(replied.getStatus()) || !"IMAGE".equals(replied.getMsgType())) {
            return null;
        }
        String candidate = null;
        String extra = replied.getExtra();
        if (extra != null && !extra.isBlank()) {
            try {
                JsonNode node = objectMapper.readTree(extra);
                if (node.isObject()) {
                    if (node.hasNonNull("thumbnailUrl") && node.get("thumbnailUrl").isTextual()) {
                        candidate = node.get("thumbnailUrl").asText().trim();
                    }
                    if ((candidate == null || candidate.isBlank()) && node.hasNonNull("url") && node.get("url").isTextual()) {
                        candidate = node.get("url").asText().trim();
                    }
                }
            } catch (Exception ignored) {
                // ignore malformed extra json
            }
        }
        if ((candidate == null || candidate.isBlank()) && replyPlain != null && !replyPlain.isBlank()) {
            candidate = replyPlain.trim();
        }
        return resignSingleMediaUrl(candidate);
    }

    private String resignSingleMediaUrl(String url) {
        if (url == null || url.isBlank()) {
            return null;
        }
        String u = url.trim();
        String cleanPath = u.contains("?") ? u.substring(0, u.indexOf('?')) : u;
        if (fileSignService != null && cleanPath.matches("^/uploads/\\d{8}/[A-Za-z0-9._-]+$")) {
            return fileSignService.signLocalUrl(cleanPath);
        }
        if (fileStorageService != null && (u.startsWith("http://") || u.startsWith("https://"))) {
            String resigned = fileStorageService.resignMinioUrlIfNeeded(u);
            if (resigned != null && !resigned.isBlank()) {
                return resigned;
            }
        }
        return u;
    }

    private String resignExtraLocalUrls(String extra) {
        if ((fileSignService == null && fileStorageService == null) || extra == null || extra.isBlank()) {
            return extra;
        }
        try {
            JsonNode node = objectMapper.readTree(extra);
            if (!node.isObject()) {
                return extra;
            }
            ObjectNode obj = (ObjectNode) node;
            boolean changed = false;
            for (String field : List.of("url", "thumbnailUrl")) {
                if (obj.hasNonNull(field) && obj.get(field).isTextual()) {
                    String u = obj.get(field).asText().trim();
                    String resigned = resignSingleMediaUrl(u);
                    if (resigned != null && !resigned.equals(u)) {
                        obj.put(field, resigned);
                        changed = true;
                    }
                }
            }
            return changed ? objectMapper.writeValueAsString(obj) : extra;
        } catch (Exception e) {
            return extra;
        }
    }
}
