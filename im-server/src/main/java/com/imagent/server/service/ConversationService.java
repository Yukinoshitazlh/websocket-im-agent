package com.imagent.server.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.protocol.payload.ConvUpdatePayload;
import com.imagent.server.common.TxAfterCommit;
import com.imagent.server.dto.ConversationMemberVO;
import com.imagent.server.dto.ConversationVO;
import com.imagent.server.dto.CreateGroupConvRequest;
import com.imagent.server.dto.GroupJoinRequestVO;
import com.imagent.server.dto.InviteMembersResultVO;
import com.imagent.server.dto.UpdateConvPrefsRequest;
import com.imagent.server.entity.ImConversation;
import com.imagent.server.entity.ImConversationMember;
import com.imagent.server.entity.ImGroupJoinRequest;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImConversationMemberMapper;
import com.imagent.server.mapper.ImGroupJoinRequestMapper;
import com.imagent.server.mapper.ImUserMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class ConversationService {

    private static final Duration MEMBERS_CACHE_TTL = Duration.ofMinutes(10);

    private final ImConversationMapper conversationMapper;
    private final ImConversationMemberMapper memberMapper;
    private final ImGroupJoinRequestMapper joinRequestMapper;
    private final ImUserMapper userMapper;
    private final UserService userService;
    private final FriendService friendService;
    private final PresenceService presenceService;
    private final UnreadService unreadService;
    private final MessagePushHelper pushHelper;
    private final StringRedisTemplate redisTemplate;

    private volatile GroupGovernanceService groupGovernance;

    private GroupGovernanceService governance() {
        GroupGovernanceService g = groupGovernance;
        if (g == null) {
            g = new GroupGovernanceService(
                    conversationMapper, memberMapper, joinRequestMapper, userMapper,
                    userService, friendService, unreadService, pushHelper, redisTemplate,
                    this::listMemberIds);
            groupGovernance = g;
        }
        return g;
    }

    public record InviteGroupOutcome(InviteMembersResultVO result, String systemNotice) {
    }

    @Transactional(rollbackFor = Exception.class)
    public ConversationVO createOrGetDirectConversation(Long currentUserId, Long targetUserId) {
        if (currentUserId.equals(targetUserId)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "不能和自己创建单聊");
        }
        ImUser targetUser = userMapper.selectById(targetUserId);
        if (targetUser == null) {
            throw new BizException(ErrorCode.NOT_FOUND, "目标用户不存在");
        }
        friendService.assertCanDirectChat(currentUserId, targetUserId);

        long minUid = Math.min(currentUserId, targetUserId);
        long maxUid = Math.max(currentUserId, targetUserId);
        String bizKey = "direct:" + minUid + ":" + maxUid;

        ImConversation existing = conversationMapper.selectOne(new LambdaQueryWrapper<ImConversation>()
                .eq(ImConversation::getBizKey, bizKey));
        if (existing != null) {
            memberMapper.update(null, new LambdaUpdateWrapper<ImConversationMember>()
                    .eq(ImConversationMember::getConversationId, existing.getId())
                    .eq(ImConversationMember::getUserId, currentUserId)
                    .set(ImConversationMember::getHidden, 0));
            return toVO(existing, targetUser.getNickname());
        }

        ImConversation conv = new ImConversation();
        conv.setType(1);
        conv.setBizKey(bizKey);
        conv.setTitle("");
        conv.setJoinApprovalRequired(0);
        conv.setCurrentSeq(0L);
        conv.setLastMsgPreview("");
        try {
            conversationMapper.insert(conv);
        } catch (DuplicateKeyException e) {
            ImConversation raced = conversationMapper.selectOne(new LambdaQueryWrapper<ImConversation>()
                    .eq(ImConversation::getBizKey, bizKey));
            if (raced == null) {
                throw e;
            }
            memberMapper.update(null, new LambdaUpdateWrapper<ImConversationMember>()
                    .eq(ImConversationMember::getConversationId, raced.getId())
                    .eq(ImConversationMember::getUserId, currentUserId)
                    .set(ImConversationMember::getHidden, 0));
            return toVO(raced, targetUser.getNickname());
        }

        addMember(conv.getId(), currentUserId, 1);
        addMember(conv.getId(), targetUserId, 1);
        Long createdConvId = conv.getId();
        TxAfterCommit.run(() -> redisTemplate.delete(RedisKeys.conversationMembers(createdConvId)));
        return toVO(conv, targetUser.getNickname());
    }

    @Transactional(rollbackFor = Exception.class)
    public ConversationVO createGroupConversation(Long ownerId, CreateGroupConvRequest req) {
        Set<Long> uniqueMembers = new LinkedHashSet<>(req.getMemberIds());
        uniqueMembers.remove(ownerId);
        if (uniqueMembers.isEmpty()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "请至少选择一名其他成员建群");
        }
        List<ImUser> existingUsers = userMapper.selectBatchIds(uniqueMembers);
        if (existingUsers.size() != uniqueMembers.size()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "部分群成员用户不存在");
        }
        friendService.assertAllFriends(ownerId, uniqueMembers);

        ImConversation conv = new ImConversation();
        conv.setType(2);
        conv.setTitle(req.getTitle().trim());
        conv.setJoinApprovalRequired(0);
        conv.setOwnerId(ownerId);
        conv.setCurrentSeq(0L);
        conv.setLastMsgPreview("");
        conversationMapper.insert(conv);

        addMember(conv.getId(), ownerId, 3);
        for (Long memberId : uniqueMembers) {
            addMember(conv.getId(), memberId, 1);
        }
        Long createdGroupId = conv.getId();
        TxAfterCommit.run(() -> redisTemplate.delete(RedisKeys.conversationMembers(createdGroupId)));
        return toVO(conv, conv.getTitle());
    }

    public List<ConversationVO> listMyConversations(Long userId) {
        List<ImConversationMember> memberships = memberMapper.selectList(
                new LambdaQueryWrapper<ImConversationMember>()
                        .eq(ImConversationMember::getUserId, userId)
                        .ne(ImConversationMember::getHidden, 1));
        if (memberships.isEmpty()) {
            return Collections.emptyList();
        }

        List<Long> convIds = memberships.stream().map(ImConversationMember::getConversationId).toList();
        List<ImConversation> conversations = conversationMapper.selectList(
                new LambdaQueryWrapper<ImConversation>()
                        .in(ImConversation::getId, convIds));

        List<Long> directConvIds = conversations.stream()
                .filter(c -> Integer.valueOf(1).equals(c.getType()))
                .map(ImConversation::getId)
                .toList();

        Map<Long, ImUser> directPeerMap = resolveDirectPeers(directConvIds, userId);
        List<Long> peerIds = directPeerMap.values().stream().map(ImUser::getId).distinct().toList();
        Map<Long, Boolean> peerOnlineMap = presenceService != null
                ? presenceService.resolveVisibleOnlineMap(userId, peerIds)
                : PresenceService.resolveRawOnlineFlags(redisTemplate, peerIds);

        Map<Long, ImConversationMember> memberMap = memberships.stream()
                .collect(Collectors.toMap(ImConversationMember::getConversationId, m -> m, (a, b) -> a));

        PresenceService.UserPresencePolicy myPresencePolicy = presenceService != null
                ? presenceService.loadPolicy(userId)
                : null;
        boolean needPerConvMembers = myPresencePolicy != null
                && (PresenceService.MODE_EXCEPT.equals(myPresencePolicy.mode())
                || PresenceService.MODE_ONLY.equals(myPresencePolicy.mode()));

        // 按需查询：ALL/NONE 隐身模式下仅走 SQL GROUP BY 计数，避免拉取全部群成员行造成内存放大
        Map<Long, Integer> countMap = new HashMap<>();
        Map<Long, List<Long>> convMembersMap = new HashMap<>();
        if (needPerConvMembers) {
            List<ImConversationMember> allConvMembers = memberMapper.selectList(
                    new LambdaQueryWrapper<ImConversationMember>()
                            .in(ImConversationMember::getConversationId, convIds)
                            .select(ImConversationMember::getConversationId, ImConversationMember::getUserId));
            for (ImConversationMember m : allConvMembers) {
                countMap.merge(m.getConversationId(), 1, Integer::sum);
                if (m.getUserId() != null) {
                    convMembersMap.computeIfAbsent(m.getConversationId(), k -> new ArrayList<>()).add(m.getUserId());
                }
            }
        } else {
            List<Map<String, Object>> groupedCounts = memberMapper.countMembersByConvIds(convIds);
            if (groupedCounts != null) {
                for (Map<String, Object> row : groupedCounts) {
                    Object cidObj = row.get("conversationId");
                    Object cntObj = row.get("cnt");
                    if (cidObj instanceof Number cidNum && cntObj instanceof Number cntNum) {
                        countMap.put(cidNum.longValue(), cntNum.intValue());
                    }
                }
            }
        }

        // 批量解析群公告发布人昵称
        Set<Long> publisherIds = conversations.stream()
                .map(ImConversation::getAnnouncementUpdatedBy)
                .filter(id -> id != null && id > 0)
                .collect(Collectors.toSet());
        Map<Long, String> publisherNickMap = new HashMap<>();
        if (!publisherIds.isEmpty()) {
            for (ImUser u : userMapper.selectBatchIds(publisherIds)) {
                publisherNickMap.put(u.getId(), u.getNickname());
            }
        }

        // 批量统计本人作为群主/管理员的群待审核入群申请数
        List<Long> adminGroupIds = conversations.stream()
                .filter(c -> Integer.valueOf(2).equals(c.getType()))
                .map(ImConversation::getId)
                .filter(cid -> {
                    ImConversationMember self = memberMap.get(cid);
                    return self != null && self.getRole() != null && self.getRole() >= 2;
                })
                .toList();
        Map<Long, Integer> pendingJoinCountMap = new HashMap<>();
        if (!adminGroupIds.isEmpty()) {
            List<ImGroupJoinRequest> pendingReqs = joinRequestMapper.selectList(
                    new LambdaQueryWrapper<ImGroupJoinRequest>()
                            .in(ImGroupJoinRequest::getConversationId, adminGroupIds)
                            .eq(ImGroupJoinRequest::getStatus, "PENDING")
                            .select(ImGroupJoinRequest::getConversationId));
            for (ImGroupJoinRequest r : pendingReqs) {
                pendingJoinCountMap.merge(r.getConversationId(), 1, Integer::sum);
            }
        }

        Map<Long, Long> redisUnreadMap = unreadService.getUserUnreadMap(userId);
        Map<Long, Long> mentionMap = unreadService.getUserMentionMap(userId);

        List<ConversationVO> result = new ArrayList<>(conversations.size());
        for (ImConversation conv : conversations) {
            boolean isDirect = Integer.valueOf(1).equals(conv.getType());
            ImUser peer = isDirect ? directPeerMap.get(conv.getId()) : null;
            String displayTitle = isDirect
                    ? (peer != null ? peer.getNickname() : "单聊会话")
                    : conv.getTitle();
            Long peerUserId = peer != null ? peer.getId() : null;
            String peerAvatar = peer != null ? peer.getAvatar() : null;
            Boolean peerOnline = peerUserId != null ? peerOnlineMap.getOrDefault(peerUserId, false) : null;
            String peerStatusEmoji = peer != null ? peer.getStatusEmoji() : null;
            String peerStatusText = peer != null ? peer.getStatusText() : null;

            ImConversationMember self = memberMap.get(conv.getId());
            long lastRead = (self != null && self.getLastReadSeq() != null) ? self.getLastReadSeq() : 0L;
            boolean pinned = self != null && Integer.valueOf(1).equals(self.getPinned());
            boolean muted = self != null && Integer.valueOf(1).equals(self.getMuted());
            String groupRemark = (self != null && self.getGroupRemark() != null) ? self.getGroupRemark() : "";
            String myGroupNickname = (self != null && self.getGroupNickname() != null) ? self.getGroupNickname() : "";
            boolean showMemberNickname = self == null || !Integer.valueOf(0).equals(self.getShowMemberNickname());
            int pendingJoinCount = pendingJoinCountMap.getOrDefault(conv.getId(), 0);
            String publisherNick = conv.getAnnouncementUpdatedBy() != null
                    ? publisherNickMap.getOrDefault(conv.getAnnouncementUpdatedBy(), "")
                    : "";

            long currentSeq = conv.getCurrentSeq() == null ? 0L : conv.getCurrentSeq();
            long clearedBeforeSeq = (self != null && self.getClearedBeforeSeq() != null)
                    ? self.getClearedBeforeSeq() : 0L;
            boolean manualUnread = self != null && Integer.valueOf(1).equals(self.getManualUnread());
            long baseUnread = redisUnreadMap.getOrDefault(conv.getId(), Math.max(0L, currentSeq - lastRead));
            long unread = manualUnread ? Math.max(1L, baseUnread) : baseUnread;
            Long mentionSeq = mentionMap.get(conv.getId());
            int memberCount = countMap.getOrDefault(conv.getId(), isDirect ? 2 : 1);
            boolean clearedAll = clearedBeforeSeq > 0 && currentSeq <= clearedBeforeSeq;
            boolean stealthActive = myPresencePolicy != null
                    && myPresencePolicy.isStealthInMembers(userId, convMembersMap.getOrDefault(conv.getId(), List.of()));

            result.add(toVO(conv, displayTitle, groupRemark, publisherNick, myGroupNickname,
                    showMemberNickname, stealthActive, pendingJoinCount, lastRead, unread, mentionSeq, pinned, muted,
                    memberCount, peerUserId, peerAvatar, peerOnline, peerStatusEmoji, peerStatusText,
                    clearedAll));
        }

        // 微信/飞书排序：置顶会话优先，其次按最近消息时间倒序
        result.sort(Comparator
                .comparing((ConversationVO c) -> Boolean.TRUE.equals(c.getPinned())).reversed()
                .thenComparing(c -> c.getLastMsgTime() != null ? c.getLastMsgTime() : 0L, Comparator.reverseOrder()));
        return result;
    }

    /**
     * 更新个人会话偏好：置顶 / 免打扰 / 群备注（仅自己可见）/ 我在本群的昵称 / 显示群成员昵称
     */
    public void updatePreferences(Long userId, Long convId, UpdateConvPrefsRequest request) {
        if (!isMember(convId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        if (request == null) {
            return;
        }
        LambdaUpdateWrapper<ImConversationMember> wrapper = new LambdaUpdateWrapper<ImConversationMember>()
                .eq(ImConversationMember::getConversationId, convId)
                .eq(ImConversationMember::getUserId, userId);
        boolean hasUpdate = false;
        boolean groupNicknameChanged = false;

        if (request.getPinned() != null) {
            wrapper.set(ImConversationMember::getPinned, request.getPinned() ? 1 : 0);
            hasUpdate = true;
        }
        if (request.getMuted() != null) {
            wrapper.set(ImConversationMember::getMuted, request.getMuted() ? 1 : 0);
            hasUpdate = true;
        }
        if (request.getGroupRemark() != null) {
            String remark = request.getGroupRemark().trim();
            if (remark.length() > 64) {
                remark = remark.substring(0, 64);
            }
            wrapper.set(ImConversationMember::getGroupRemark, remark);
            hasUpdate = true;
        }
        if (request.getGroupNickname() != null) {
            String gNick = request.getGroupNickname().trim();
            if (gNick.length() > 64) {
                gNick = gNick.substring(0, 64);
            }
            wrapper.set(ImConversationMember::getGroupNickname, gNick);
            hasUpdate = true;
            groupNicknameChanged = true;
        }
        if (request.getShowMemberNickname() != null) {
            wrapper.set(ImConversationMember::getShowMemberNickname, request.getShowMemberNickname() ? 1 : 0);
            hasUpdate = true;
        }

        if (hasUpdate) {
            memberMapper.update(null, wrapper);
        }

        if (groupNicknameChanged) {
            ImConversation conv = conversationMapper.selectById(convId);
            if (conv != null && Integer.valueOf(2).equals(conv.getType())) {
                List<Long> memberIds = listMemberIds(convId);
                String operatorNick = userService.getNicknameCached(userId);
                pushHelper.pushAsync(memberIds, WsPacket.of(WsPacketType.CONV_UPDATE, ConvUpdatePayload.builder()
                        .conversationId(convId)
                        .eventType("MEMBERS_CHANGED")
                        .title(conv.getTitle())
                        .operatorNickname(operatorNick)
                        .build()));
            }
        }
    }

    /**
     * 兼容旧签名的偏好更新方法
     */
    public void updatePreferences(Long userId, Long convId, Boolean pinned, Boolean muted) {
        UpdateConvPrefsRequest req = new UpdateConvPrefsRequest();
        req.setPinned(pinned);
        req.setMuted(muted);
        updatePreferences(userId, convId, req);
    }

    /**
     * 手动标为未读（保留真实已读水位不破坏对方进度圈，仅对本人展示未读红点）
     */
    public void markAsUnread(Long userId, Long convId) {
        if (!isMember(convId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        memberMapper.markManualUnread(convId, userId);
        unreadService.markManualUnreadCache(userId, convId);
    }

    /**
     * 手动标为已读（推进已读水位至最新 seq 并清除手动未读标记）
     */
    public void markAsReadAll(Long userId, Long convId) {
        if (!isMember(convId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        ImConversation conv = conversationMapper.selectById(convId);
        long currentSeq = (conv != null && conv.getCurrentSeq() != null) ? conv.getCurrentSeq() : 0L;
        unreadService.markAsRead(userId, convId, currentSeq);
    }

    /**
     * 微信式“删除该聊天”：
     * 仅对当前用户隐藏该会话并清空历史消息水位（不退出群聊、不删除好友、不影响对方记录），
     * 后续收到新消息或重新发起单聊时自动恢复显示。
     */
    @Transactional(rollbackFor = Exception.class)
    public void deleteChatForMe(Long userId, Long convId) {
        if (!isMember(convId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        ImConversation conv = conversationMapper.selectById(convId);
        long currentSeq = (conv != null && conv.getCurrentSeq() != null) ? conv.getCurrentSeq() : 0L;
        memberMapper.hideAndClearForMember(convId, userId, currentSeq);
        TxAfterCommit.run(() -> unreadService.clearUserConvUnread(userId, convId));
    }

    /**
     * 查询当前用户在指定会话的个人清空历史水位
     */
    public long getClearedBeforeSeq(Long conversationId, Long userId) {
        ImConversationMember member = memberMapper.selectOne(new LambdaQueryWrapper<ImConversationMember>()
                .eq(ImConversationMember::getConversationId, conversationId)
                .eq(ImConversationMember::getUserId, userId)
                .select(ImConversationMember::getClearedBeforeSeq));
        return (member != null && member.getClearedBeforeSeq() != null) ? member.getClearedBeforeSeq() : 0L;
    }

    /**
     * 批量查询当前用户在多个会话的个人清空历史水位（消除全局搜索中的 N+1 查询）
     */
    public Map<Long, Long> batchGetClearedBeforeSeq(Long userId, List<Long> conversationIds) {
        if (userId == null || conversationIds == null || conversationIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<ImConversationMember> rows = memberMapper.selectList(new LambdaQueryWrapper<ImConversationMember>()
                .eq(ImConversationMember::getUserId, userId)
                .in(ImConversationMember::getConversationId, conversationIds)
                .select(ImConversationMember::getConversationId, ImConversationMember::getClearedBeforeSeq));
        Map<Long, Long> result = new HashMap<>(rows.size());
        for (ImConversationMember row : rows) {
            result.put(row.getConversationId(), row.getClearedBeforeSeq() != null ? row.getClearedBeforeSeq() : 0L);
        }
        return result;
    }

    /**
     * 发布或清空群公告（委托给 GroupGovernanceService）
     */
    @Transactional(rollbackFor = Exception.class)
    public String updateGroupAnnouncement(Long operatorId, Long convId, String rawAnnouncement) {
        return governance().updateGroupAnnouncement(operatorId, convId, rawAnnouncement);
    }

    /**
     * 更新群安全设置（委托给 GroupGovernanceService）
     */
    @Transactional(rollbackFor = Exception.class)
    public String updateGroupSettings(Long operatorId, Long convId, Boolean joinApprovalRequired) {
        return governance().updateGroupSettings(operatorId, convId, joinApprovalRequired);
    }

    /**
     * 查询会话完整成员列表（附带群内昵称、在线绿点状态与实时已读水位）
     */
    public List<ConversationMemberVO> listConversationMembers(Long userId, Long convId) {
        if (!isMember(convId, userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该会话成员");
        }
        List<ImConversationMember> rows = memberMapper.selectList(
                new LambdaQueryWrapper<ImConversationMember>()
                        .eq(ImConversationMember::getConversationId, convId)
                        .orderByDesc(ImConversationMember::getRole)
                        .orderByAsc(ImConversationMember::getJoinedAt));
        if (rows.isEmpty()) {
            return Collections.emptyList();
        }
        List<Long> userIds = rows.stream().map(ImConversationMember::getUserId).toList();
        Map<Long, ImUser> userMap = userMapper.selectBatchIds(userIds).stream()
                .collect(Collectors.toMap(ImUser::getId, u -> u, (a, b) -> a));
        Map<Long, Boolean> onlineMap = presenceService != null
                ? presenceService.resolveVisibleOnlineMap(userId, userIds)
                : PresenceService.resolveRawOnlineFlags(redisTemplate, userIds);
        Map<Long, Long> redisReadMap = unreadService.getConversationReadWatermarks(convId);

        List<ConversationMemberVO> result = new ArrayList<>(rows.size());
        for (ImConversationMember m : rows) {
            ImUser u = userMap.get(m.getUserId());
            long dbSeq = m.getLastReadSeq() == null ? 0L : m.getLastReadSeq();
            long cachedSeq = redisReadMap.getOrDefault(m.getUserId(), 0L);
            long effectiveSeq = Math.max(dbSeq, cachedSeq);
            result.add(ConversationMemberVO.builder()
                    .userId(m.getUserId())
                    .username(u != null ? u.getUsername() : "user" + m.getUserId())
                    .nickname(u != null ? u.getNickname() : "用户" + m.getUserId())
                    .groupNickname(m.getGroupNickname() != null ? m.getGroupNickname() : "")
                    .avatar(u != null ? u.getAvatar() : "")
                    .signature(u != null ? u.getSignature() : "")
                    .statusEmoji(u != null ? u.getStatusEmoji() : "")
                    .statusText(u != null ? u.getStatusText() : "")
                    .role(m.getRole() == null ? 1 : m.getRole())
                    .online(onlineMap.getOrDefault(m.getUserId(), false))
                    .lastReadSeq(effectiveSeq)
                    .build());
        }
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public InviteGroupOutcome inviteGroupMembers(Long operatorId, Long convId, List<Long> newMemberIds) {
        GroupGovernanceService.InviteOutcome out = governance().inviteGroupMembers(operatorId, convId, newMemberIds);
        return new InviteGroupOutcome(out.result(), out.systemNotice());
    }

    public List<GroupJoinRequestVO> listPendingJoinRequests(Long operatorId, Long convId) {
        return governance().listPendingJoinRequests(operatorId, convId);
    }

    @Transactional(rollbackFor = Exception.class)
    public String reviewJoinRequest(Long operatorId, Long convId, Long requestId, boolean approve) {
        return governance().reviewJoinRequest(operatorId, convId, requestId, approve);
    }

    @Transactional(rollbackFor = Exception.class)
    public String removeGroupMember(Long operatorId, Long convId, Long targetUserId) {
        return governance().removeGroupMember(operatorId, convId, targetUserId);
    }

    @Transactional(rollbackFor = Exception.class)
    public String renameGroup(Long operatorId, Long convId, String rawTitle) {
        return governance().renameGroup(operatorId, convId, rawTitle);
    }

    public boolean isMember(Long conversationId, Long userId) {
        return listMemberIds(conversationId).contains(userId);
    }

    /**
     * 热路径会话成员查询（Redis Set Cache-Aside，将高频校验与群推送成员查询从 MySQL 卸载至 Redis）
     */
    public List<Long> listMemberIds(Long conversationId) {
        String key = RedisKeys.conversationMembers(conversationId);
        Set<String> cached = redisTemplate.opsForSet().members(key);
        if (cached != null && !cached.isEmpty()) {
            return cached.stream().map(Long::valueOf).toList();
        }
        List<Long> dbMembers = memberMapper.selectList(new LambdaQueryWrapper<ImConversationMember>()
                        .eq(ImConversationMember::getConversationId, conversationId))
                .stream()
                .map(ImConversationMember::getUserId)
                .toList();
        if (!dbMembers.isEmpty()) {
            String[] values = dbMembers.stream().map(String::valueOf).toArray(String[]::new);
            redisTemplate.opsForSet().add(key, values);
            redisTemplate.expire(key, MEMBERS_CACHE_TTL);
        }
        return dbMembers;
    }

    private Map<Long, ImUser> resolveDirectPeers(List<Long> directConvIds, Long currentUserId) {
        if (directConvIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<ImConversationMember> peerMembers = memberMapper.selectList(
                new LambdaQueryWrapper<ImConversationMember>()
                        .in(ImConversationMember::getConversationId, directConvIds)
                        .ne(ImConversationMember::getUserId, currentUserId));
        if (peerMembers.isEmpty()) {
            return Collections.emptyMap();
        }
        List<Long> peerIds = peerMembers.stream().map(ImConversationMember::getUserId).distinct().toList();
        Map<Long, ImUser> userMap = userMapper.selectBatchIds(peerIds).stream()
                .collect(Collectors.toMap(ImUser::getId, u -> u, (a, b) -> a));

        Map<Long, ImUser> result = new HashMap<>();
        for (ImConversationMember m : peerMembers) {
            ImUser u = userMap.get(m.getUserId());
            if (u != null) {
                result.putIfAbsent(m.getConversationId(), u);
            }
        }
        return result;
    }

    private void addMember(Long convId, Long userId, int role) {
        try {
            memberMapper.insert(GroupGovernanceService.newMemberRow(convId, userId, role));
        } catch (DuplicateKeyException ignored) {
            // 并发重复入群/单聊建连时幂等跳过
        }
    }

    private ConversationVO toVO(ImConversation conv, String displayTitle) {
        return toVO(conv, displayTitle, "", "", "", true, false, 0,
                0L, 0L, null, false, false, 2, null, null, null, null, null, false);
    }

    private ConversationVO toVO(ImConversation conv, String displayTitle, String groupRemark,
                                String announcementPublisher, String myGroupNickname,
                                boolean showMemberNickname, boolean stealthActive, int pendingJoinRequestCount,
                                long lastReadSeq, long unreadCount, Long mentionSeq, boolean pinned, boolean muted,
                                int memberCount, Long peerUserId, String peerAvatar, Boolean peerOnline,
                                String peerStatusEmoji, String peerStatusText, boolean clearedAll) {
        Long lastTime = (!clearedAll && conv.getLastMsgTime() != null)
                ? conv.getLastMsgTime().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
                : null;
        Long announcementTime = conv.getAnnouncementUpdatedAt() != null
                ? conv.getAnnouncementUpdatedAt().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
                : null;
        return ConversationVO.builder()
                .id(conv.getId())
                .type(conv.getType())
                .title(displayTitle)
                .groupRemark(groupRemark)
                .announcement(conv.getAnnouncement() != null ? conv.getAnnouncement() : "")
                .announcementUpdatedAt(announcementTime)
                .announcementPublisher(announcementPublisher)
                .joinApprovalRequired(Integer.valueOf(1).equals(conv.getJoinApprovalRequired()))
                .myGroupNickname(myGroupNickname)
                .showMemberNickname(showMemberNickname)
                .stealthActive(stealthActive)
                .pendingJoinRequestCount(pendingJoinRequestCount)
                .ownerId(conv.getOwnerId())
                .currentSeq(conv.getCurrentSeq())
                .lastReadSeq(lastReadSeq)
                .unreadCount(unreadCount)
                .mentionSeq(mentionSeq)
                .pinned(pinned)
                .muted(muted)
                .memberCount(memberCount)
                .peerUserId(peerUserId)
                .peerAvatar(peerAvatar)
                .peerOnline(peerOnline)
                .peerStatusEmoji(peerStatusEmoji)
                .peerStatusText(peerStatusText)
                .lastMsgPreview(clearedAll ? "" : conv.getLastMsgPreview())
                .lastMsgTime(lastTime)
                .build();
    }
}
