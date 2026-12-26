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
import com.imagent.server.dto.GroupJoinRequestVO;
import com.imagent.server.dto.InviteMembersResultVO;
import com.imagent.server.entity.ImConversation;
import com.imagent.server.entity.ImConversationMember;
import com.imagent.server.entity.ImGroupJoinRequest;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImConversationMemberMapper;
import com.imagent.server.mapper.ImGroupJoinRequestMapper;
import com.imagent.server.mapper.ImUserMapper;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * 群聊治理协作者（从 ConversationService 拆分的单一职责领域，无反向循环依赖）：
 * 负责群公告、群进群验证设置、成员邀请与入群申请审批、踢人/退群及群主顺延移交、群改名。
 */
public class GroupGovernanceService {

    private final ImConversationMapper conversationMapper;
    private final ImConversationMemberMapper memberMapper;
    private final ImGroupJoinRequestMapper joinRequestMapper;
    private final ImUserMapper userMapper;
    private final UserService userService;
    private final FriendService friendService;
    private final UnreadService unreadService;
    private final MessagePushHelper pushHelper;
    private final StringRedisTemplate redisTemplate;
    private final Function<Long, List<Long>> memberIdsLoader;

    public record InviteOutcome(InviteMembersResultVO result, String systemNotice) {
    }

    public static ImConversationMember newMemberRow(Long convId, Long userId, int role) {
        ImConversationMember member = new ImConversationMember();
        member.setConversationId(convId);
        member.setUserId(userId);
        member.setRole(role);
        member.setLastReadSeq(0L);
        member.setMuted(0);
        member.setPinned(0);
        member.setGroupRemark("");
        member.setGroupNickname("");
        member.setShowMemberNickname(1);
        member.setManualUnread(0);
        member.setHidden(0);
        member.setClearedBeforeSeq(0L);
        return member;
    }

    public GroupGovernanceService(ImConversationMapper conversationMapper,
                                  ImConversationMemberMapper memberMapper,
                                  ImGroupJoinRequestMapper joinRequestMapper,
                                  ImUserMapper userMapper,
                                  UserService userService,
                                  FriendService friendService,
                                  UnreadService unreadService,
                                  MessagePushHelper pushHelper,
                                  StringRedisTemplate redisTemplate,
                                  Function<Long, List<Long>> memberIdsLoader) {
        this.conversationMapper = conversationMapper;
        this.memberMapper = memberMapper;
        this.joinRequestMapper = joinRequestMapper;
        this.userMapper = userMapper;
        this.userService = userService;
        this.friendService = friendService;
        this.unreadService = unreadService;
        this.pushHelper = pushHelper;
        this.redisTemplate = redisTemplate;
        this.memberIdsLoader = memberIdsLoader;
    }

    public String updateGroupAnnouncement(Long operatorId, Long convId, String rawAnnouncement) {
        ImConversation conv = requireGroupConversation(convId);
        requireGroupAdminOrOwner(convId, operatorId, "仅群主或群管理员可编辑群公告");

        String cleaned = rawAnnouncement == null ? "" : rawAnnouncement.trim();
        LocalDateTime now = LocalDateTime.now();
        conversationMapper.update(null, new LambdaUpdateWrapper<ImConversation>()
                .eq(ImConversation::getId, convId)
                .set(ImConversation::getAnnouncement, cleaned.isEmpty() ? null : cleaned)
                .set(ImConversation::getAnnouncementUpdatedAt, cleaned.isEmpty() ? null : now)
                .set(ImConversation::getAnnouncementUpdatedBy, cleaned.isEmpty() ? null : operatorId));

        List<Long> memberIds = memberIdsLoader.apply(convId);
        String operatorNick = userService.getNicknameCached(operatorId);
        WsPacket<ConvUpdatePayload> annPacket = buildConvUpdate(convId, "ANNOUNCEMENT_UPDATED", conv.getTitle(), operatorNick);
        TxAfterCommit.run(() -> pushHelper.pushAsync(memberIds, annPacket));

        if (cleaned.isEmpty()) {
            return operatorNick + " 清空了群公告";
        }
        String preview = cleaned.length() > 120 ? cleaned.substring(0, 120) + "..." : cleaned;
        return operatorNick + " 发布了群公告：" + preview;
    }

    public String updateGroupSettings(Long operatorId, Long convId, Boolean joinApprovalRequired) {
        ImConversation conv = requireGroupConversation(convId);
        requireGroupAdminOrOwner(convId, operatorId, "仅群主或群管理员可修改群验证设置");
        if (joinApprovalRequired == null) {
            return null;
        }
        int flag = joinApprovalRequired ? 1 : 0;
        if (Integer.valueOf(flag).equals(conv.getJoinApprovalRequired())) {
            return null;
        }
        conversationMapper.update(null, new LambdaUpdateWrapper<ImConversation>()
                .eq(ImConversation::getId, convId)
                .set(ImConversation::getJoinApprovalRequired, flag));

        List<Long> memberIds = memberIdsLoader.apply(convId);
        String operatorNick = userService.getNicknameCached(operatorId);
        WsPacket<ConvUpdatePayload> settingsPacket = buildConvUpdate(convId, "SETTINGS_UPDATED", conv.getTitle(), operatorNick);
        TxAfterCommit.run(() -> pushHelper.pushAsync(memberIds, settingsPacket));

        return operatorNick + (joinApprovalRequired
                ? " 开启了「进群需要群主/群管理员确认」"
                : " 关闭了「进群需要群主/群管理员确认」");
    }

    public InviteOutcome inviteGroupMembers(Long operatorId, Long convId, List<Long> newMemberIds) {
        ImConversation conv = requireGroupConversation(convId);
        ImConversationMember operator = memberMapper.selectOne(new LambdaQueryWrapper<ImConversationMember>()
                .eq(ImConversationMember::getConversationId, convId)
                .eq(ImConversationMember::getUserId, operatorId));
        if (operator == null) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该群成员");
        }
        List<Long> currentIds = memberIdsLoader.apply(convId);
        Set<Long> toAdd = new LinkedHashSet<>();
        for (Long uid : newMemberIds) {
            if (uid != null && !currentIds.contains(uid)) {
                toAdd.add(uid);
            }
        }
        if (toAdd.isEmpty()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "所选用户均已在群聊中");
        }
        List<ImUser> users = userMapper.selectBatchIds(toAdd);
        if (users.isEmpty()) {
            throw new BizException(ErrorCode.NOT_FOUND, "未找到有效用户");
        }
        friendService.assertAllFriends(operatorId, toAdd);

        boolean needApproval = Integer.valueOf(1).equals(conv.getJoinApprovalRequired())
                && (operator.getRole() == null || operator.getRole() < 2);
        String operatorNick = userService.getNicknameCached(operatorId);

        if (needApproval) {
            Set<Long> existingPendingInvitees = joinRequestMapper.selectList(
                            new LambdaQueryWrapper<ImGroupJoinRequest>()
                                    .eq(ImGroupJoinRequest::getConversationId, convId)
                                    .eq(ImGroupJoinRequest::getStatus, "PENDING")
                                    .in(ImGroupJoinRequest::getInviteeId, toAdd))
                    .stream()
                    .map(ImGroupJoinRequest::getInviteeId)
                    .collect(Collectors.toSet());

            int created = 0;
            for (ImUser u : users) {
                if (existingPendingInvitees.contains(u.getId())) {
                    continue;
                }
                ImGroupJoinRequest req = new ImGroupJoinRequest();
                req.setConversationId(convId);
                req.setInviterId(operatorId);
                req.setInviteeId(u.getId());
                req.setStatus("PENDING");
                joinRequestMapper.insert(req);
                created++;
            }

            List<Long> adminIds = listAdminAndOwnerIds(convId);
            if (!adminIds.isEmpty()) {
                WsPacket<ConvUpdatePayload> joinReqPacket = buildConvUpdate(convId, "JOIN_REQUEST_CREATED", conv.getTitle(), operatorNick);
                TxAfterCommit.run(() -> pushHelper.pushAsync(adminIds, joinReqPacket));
            }
            String msg = created > 0
                    ? "已提交入群申请，等待群主或群管理员确认"
                    : "所选好友已有待确认的入群申请，请等待群主或群管理员审核";
            return new InviteOutcome(
                    InviteMembersResultVO.builder()
                            .joinedCount(0)
                            .pendingApprovalCount(Math.max(created, existingPendingInvitees.size()))
                            .message(msg)
                            .build(),
                    null
            );
        }

        List<ImUser> actuallyAdded = new ArrayList<>(users.size());
        for (ImUser u : users) {
            if (insertMember(convId, u.getId(), 1)) {
                actuallyAdded.add(u);
            }
        }
        if (actuallyAdded.isEmpty()) {
            return new InviteOutcome(
                    InviteMembersResultVO.builder()
                            .joinedCount(0)
                            .pendingApprovalCount(0)
                            .message("所选用户均已在群聊中")
                            .build(),
                    null
            );
        }

        String addedNames = actuallyAdded.stream().map(ImUser::getNickname).collect(Collectors.joining("、"));
        List<Long> allMembers = new ArrayList<>(currentIds);
        actuallyAdded.forEach(u -> allMembers.add(u.getId()));
        WsPacket<ConvUpdatePayload> membersPacket = buildConvUpdate(convId, "MEMBERS_CHANGED", conv.getTitle(), operatorNick);
        TxAfterCommit.run(() -> {
            redisTemplate.delete(RedisKeys.conversationMembers(convId));
            pushHelper.pushAsync(allMembers, membersPacket);
        });

        return new InviteOutcome(
                InviteMembersResultVO.builder()
                        .joinedCount(actuallyAdded.size())
                        .pendingApprovalCount(0)
                        .message("已邀请 " + addedNames + " 加入群聊")
                        .build(),
                operatorNick + " 邀请了 " + addedNames + " 加入群聊"
        );
    }

    public List<GroupJoinRequestVO> listPendingJoinRequests(Long operatorId, Long convId) {
        requireGroupConversation(convId);
        requireGroupAdminOrOwner(convId, operatorId, "仅群主或群管理员可查看入群申请");

        List<ImGroupJoinRequest> rows = joinRequestMapper.selectList(
                new LambdaQueryWrapper<ImGroupJoinRequest>()
                        .eq(ImGroupJoinRequest::getConversationId, convId)
                        .eq(ImGroupJoinRequest::getStatus, "PENDING")
                        .orderByDesc(ImGroupJoinRequest::getCreatedAt));
        if (rows.isEmpty()) {
            return Collections.emptyList();
        }
        Set<Long> uids = new HashSet<>();
        for (ImGroupJoinRequest r : rows) {
            uids.add(r.getInviterId());
            uids.add(r.getInviteeId());
        }
        Map<Long, ImUser> userMap = userMapper.selectBatchIds(uids).stream()
                .collect(Collectors.toMap(ImUser::getId, u -> u, (a, b) -> a));

        List<GroupJoinRequestVO> result = new ArrayList<>(rows.size());
        for (ImGroupJoinRequest r : rows) {
            ImUser inviter = userMap.get(r.getInviterId());
            ImUser invitee = userMap.get(r.getInviteeId());
            long createdMs = r.getCreatedAt() != null
                    ? r.getCreatedAt().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
                    : System.currentTimeMillis();
            result.add(GroupJoinRequestVO.builder()
                    .id(r.getId())
                    .conversationId(r.getConversationId())
                    .inviterId(r.getInviterId())
                    .inviterNickname(inviter != null ? inviter.getNickname() : "成员" + r.getInviterId())
                    .inviteeId(r.getInviteeId())
                    .inviteeUsername(invitee != null ? invitee.getUsername() : "user" + r.getInviteeId())
                    .inviteeNickname(invitee != null ? invitee.getNickname() : "用户" + r.getInviteeId())
                    .inviteeAvatar(invitee != null ? invitee.getAvatar() : "")
                    .status(r.getStatus())
                    .createdAt(createdMs)
                    .build());
        }
        return result;
    }

    public String reviewJoinRequest(Long operatorId, Long convId, Long requestId, boolean approve) {
        ImConversation conv = requireGroupConversation(convId);
        requireGroupAdminOrOwner(convId, operatorId, "仅群主或群管理员可审核入群申请");

        ImGroupJoinRequest req = joinRequestMapper.selectById(requestId);
        if (req == null || !convId.equals(req.getConversationId())) {
            throw new BizException(ErrorCode.NOT_FOUND, "入群申请不存在");
        }
        if (!"PENDING".equals(req.getStatus())) {
            throw new BizException(ErrorCode.BAD_REQUEST, "该入群申请已被处理");
        }

        LocalDateTime now = LocalDateTime.now();
        int updated = joinRequestMapper.update(null, new LambdaUpdateWrapper<ImGroupJoinRequest>()
                .eq(ImGroupJoinRequest::getId, requestId)
                .eq(ImGroupJoinRequest::getConversationId, convId)
                .eq(ImGroupJoinRequest::getStatus, "PENDING")
                .set(ImGroupJoinRequest::getStatus, approve ? "APPROVED" : "REJECTED")
                .set(ImGroupJoinRequest::getReviewerId, operatorId)
                .set(ImGroupJoinRequest::getReviewedAt, now));
        if (updated <= 0) {
            throw new BizException(ErrorCode.BAD_REQUEST, "该入群申请已被处理");
        }

        String operatorNick = userService.getNicknameCached(operatorId);
        if (!approve) {
            List<Long> adminIds = listAdminAndOwnerIds(convId);
            if (!adminIds.isEmpty()) {
                WsPacket<ConvUpdatePayload> reviewPacket = buildConvUpdate(convId, "JOIN_REQUEST_REVIEWED", conv.getTitle(), operatorNick);
                TxAfterCommit.run(() -> pushHelper.pushAsync(adminIds, reviewPacket));
            }
            return null;
        }

        List<Long> currentIds = memberIdsLoader.apply(convId);
        boolean addedNewMember = !currentIds.contains(req.getInviteeId())
                && insertMember(convId, req.getInviteeId(), 1);

        List<Long> notifyIds = new ArrayList<>(currentIds);
        if (!notifyIds.contains(req.getInviteeId())) {
            notifyIds.add(req.getInviteeId());
        }
        WsPacket<ConvUpdatePayload> joinedPacket = buildConvUpdate(convId, "MEMBERS_CHANGED", conv.getTitle(), operatorNick);
        TxAfterCommit.run(() -> {
            if (addedNewMember) {
                redisTemplate.delete(RedisKeys.conversationMembers(convId));
            }
            pushHelper.pushAsync(notifyIds, joinedPacket);
        });

        String inviterNick = userService.getNicknameCached(req.getInviterId());
        String inviteeNick = userService.getNicknameCached(req.getInviteeId());
        return operatorNick + " 同意了 " + inviterNick + " 邀请 " + inviteeNick + " 加入群聊";
    }

    public String removeGroupMember(Long operatorId, Long convId, Long targetUserId) {
        ImConversation conv = requireGroupConversation(convId);
        List<ImConversationMember> allRows = memberMapper.selectList(
                new LambdaQueryWrapper<ImConversationMember>()
                        .eq(ImConversationMember::getConversationId, convId)
                        .orderByAsc(ImConversationMember::getJoinedAt));

        ImConversationMember operator = allRows.stream()
                .filter(m -> operatorId.equals(m.getUserId())).findFirst()
                .orElseThrow(() -> new BizException(ErrorCode.FORBIDDEN, "你不是该群成员"));
        ImConversationMember target = allRows.stream()
                .filter(m -> targetUserId.equals(m.getUserId())).findFirst()
                .orElseThrow(() -> new BizException(ErrorCode.NOT_FOUND, "目标成员不在该群中"));

        boolean selfLeave = operatorId.equals(targetUserId);
        int opRole = operator.getRole() == null ? 1 : operator.getRole();
        int targetRole = target.getRole() == null ? 1 : target.getRole();
        if (!selfLeave) {
            if (opRole < 2) {
                throw new BizException(ErrorCode.FORBIDDEN, "仅群主或群管理员可移出其他成员");
            }
            if (targetRole >= opRole) {
                throw new BizException(ErrorCode.FORBIDDEN, "无权移出群主或同级管理员");
            }
        }

        List<Long> notifyMembers = allRows.stream().map(ImConversationMember::getUserId).toList();
        memberMapper.deleteById(target.getId());

        if (selfLeave && Integer.valueOf(3).equals(target.getRole())) {
            allRows.stream()
                    .filter(m -> !targetUserId.equals(m.getUserId()))
                    .findFirst()
                    .ifPresent(nextOwner -> {
                        memberMapper.update(null, new LambdaUpdateWrapper<ImConversationMember>()
                                .eq(ImConversationMember::getId, nextOwner.getId())
                                .set(ImConversationMember::getRole, 3));
                        ImConversation convUpd = new ImConversation();
                        convUpd.setId(convId);
                        convUpd.setOwnerId(nextOwner.getUserId());
                        conversationMapper.updateById(convUpd);
                    });
        }

        String operatorNick = userService.getNicknameCached(operatorId);
        String targetNick = userService.getNicknameCached(targetUserId);
        WsPacket<ConvUpdatePayload> removedPacket = buildConvUpdate(convId, "MEMBERS_CHANGED", conv.getTitle(), operatorNick);
        TxAfterCommit.run(() -> {
            redisTemplate.delete(RedisKeys.conversationMembers(convId));
            unreadService.removeMemberState(convId, targetUserId);
            pushHelper.pushAsync(notifyMembers, removedPacket);
        });

        return selfLeave ? (targetNick + " 退出了群聊") : (operatorNick + " 将 " + targetNick + " 移出了群聊");
    }

    public String renameGroup(Long operatorId, Long convId, String rawTitle) {
        requireGroupConversation(convId);
        requireGroupAdminOrOwner(convId, operatorId, "仅群主或群管理员可修改群名称");
        List<Long> memberIds = memberIdsLoader.apply(convId);
        String cleanTitle = rawTitle.trim();
        ImConversation update = new ImConversation();
        update.setId(convId);
        update.setTitle(cleanTitle);
        conversationMapper.updateById(update);

        String operatorNick = userService.getNicknameCached(operatorId);
        WsPacket<ConvUpdatePayload> renamePacket = buildConvUpdate(convId, "RENAMED", cleanTitle, operatorNick);
        TxAfterCommit.run(() -> pushHelper.pushAsync(memberIds, renamePacket));
        return operatorNick + " 将群名称修改为「" + cleanTitle + "」";
    }

    private ImConversation requireGroupConversation(Long convId) {
        ImConversation conv = conversationMapper.selectById(convId);
        if (conv == null) {
            throw new BizException(ErrorCode.NOT_FOUND, "会话不存在");
        }
        if (!Integer.valueOf(2).equals(conv.getType())) {
            throw new BizException(ErrorCode.BAD_REQUEST, "该操作仅适用于群聊");
        }
        return conv;
    }

    private ImConversationMember requireGroupAdminOrOwner(Long convId, Long userId, String errorMsg) {
        ImConversationMember member = memberMapper.selectOne(new LambdaQueryWrapper<ImConversationMember>()
                .eq(ImConversationMember::getConversationId, convId)
                .eq(ImConversationMember::getUserId, userId));
        if (member == null) {
            throw new BizException(ErrorCode.FORBIDDEN, "你不是该群成员");
        }
        if (member.getRole() == null || member.getRole() < 2) {
            throw new BizException(ErrorCode.FORBIDDEN, errorMsg);
        }
        return member;
    }

    private List<Long> listAdminAndOwnerIds(Long convId) {
        return memberMapper.selectList(new LambdaQueryWrapper<ImConversationMember>()
                        .eq(ImConversationMember::getConversationId, convId)
                        .ge(ImConversationMember::getRole, 2))
                .stream()
                .map(ImConversationMember::getUserId)
                .toList();
    }

    private boolean insertMember(Long convId, Long userId, int role) {
        try {
            memberMapper.insert(newMemberRow(convId, userId, role));
            return true;
        } catch (DuplicateKeyException ignored) {
            return false;
        }
    }

    private static WsPacket<ConvUpdatePayload> buildConvUpdate(Long convId, String eventType, String title, String operatorNick) {
        return WsPacket.of(WsPacketType.CONV_UPDATE, ConvUpdatePayload.builder()
                .conversationId(convId)
                .eventType(eventType)
                .title(title)
                .operatorNickname(operatorNick)
                .build());
    }
}
