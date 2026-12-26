package com.imagent.server.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.server.dto.ConversationVO;
import com.imagent.server.dto.GlobalSearchVO;
import com.imagent.server.dto.MessageVO;
import com.imagent.server.entity.ImMessage;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImMessageMapper;
import com.imagent.server.mapper.ImUserMapper;

import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.stream.Collectors;

/**
 * 会话内检索与跨会话全局搜索服务（从 MessageService 拆分的独立读查询领域）
 */
public class MessageSearchService {

    private final ImMessageMapper messageMapper;
    private final ImUserMapper userMapper;
    private final ConversationService conversationService;
    private final FriendService friendService;
    private final MessageAttachmentHelper attachmentHelper;
    private MessageCryptoService messageCryptoService;

    public MessageSearchService(ImMessageMapper messageMapper,
                                ImUserMapper userMapper,
                                ConversationService conversationService,
                                FriendService friendService,
                                MessageAttachmentHelper attachmentHelper) {
        this.messageMapper = messageMapper;
        this.userMapper = userMapper;
        this.conversationService = conversationService;
        this.friendService = friendService;
        this.attachmentHelper = attachmentHelper;
    }

    public void setMessageCryptoService(MessageCryptoService messageCryptoService) {
        this.messageCryptoService = messageCryptoService;
    }

    public List<MessageVO> searchMessages(Long userId,
                                          Long conversationId,
                                          String keyword,
                                          int limit,
                                          BiFunction<List<ImMessage>, Long, List<MessageVO>> voMapper) {
        if (!conversationService.isMember(conversationId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        if (keyword == null || keyword.isBlank()) {
            return Collections.emptyList();
        }
        long clearedBeforeSeq = conversationService.getClearedBeforeSeq(conversationId, userId);
        int safeLimit = Math.min(Math.max(limit, 1), 50);
        String kwLower = keyword.trim().toLowerCase();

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
            String plain = decrypt(m.getMsgType(), m.getContent(), m.getConversationId());
            if (plain.toLowerCase().contains(kwLower)) {
                matched.add(m);
                if (matched.size() >= safeLimit) {
                    break;
                }
            }
        }
        return matched.isEmpty() ? Collections.emptyList() : voMapper.apply(matched, userId);
    }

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

        var friends = friendService != null
                ? friendService.listFriends(userId, kw)
                : Collections.<com.imagent.server.dto.UserProfileVO>emptyList();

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
                String plain = decrypt(m.getMsgType(), m.getContent(), m.getConversationId());
                String extraStr = m.getExtra() == null ? "" : m.getExtra();
                boolean isMediaFile = isMediaMsgType(m.getMsgType());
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
                        .extra(attachmentHelper.resignExtraLocalUrls(m.getExtra()))
                        .createdAt(m.getCreatedAt().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli())
                        .build();

                if (isMediaMsgType(m.getMsgType())) {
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

    private static boolean isMediaMsgType(String msgType) {
        return "FILE".equals(msgType) || "IMAGE".equals(msgType)
                || "AUDIO".equals(msgType) || "VIDEO".equals(msgType);
    }

    private String decrypt(String msgType, String stored, Long convId) {
        return messageCryptoService == null ? stored : messageCryptoService.decryptFromStorage(msgType, stored, convId);
    }
}
