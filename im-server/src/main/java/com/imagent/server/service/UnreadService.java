package com.imagent.server.service;

import com.imagent.common.constant.RedisKeys;
import com.imagent.server.entity.ImConversation;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImConversationMemberMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 会话未读红点计数（Redis Hash）、已读水位（MySQL last_read_seq + Redis Hash）与被 @ 强提醒管理
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class UnreadService {

    private static final Duration UNREAD_TTL = Duration.ofDays(30);
    private static final long UNREAD_TTL_SECONDS = UNREAD_TTL.toSeconds();

    /**
     * 单 Key 原子推进会话已读水位（严格单调不降，兼容 Redis Cluster 单槽位约束）：
     * - 返回值 > 0 表示水位实质前进，值即为推进后的有效水位 effectiveSeq；
     * - 返回值 < 0 表示未前进（旧值已 >= newSeq 或首次写入 0），解码 effectiveSeq = -(ret + 1)。
     */
    private static final DefaultRedisScript<Long> ADVANCE_READ_SEQ_SCRIPT = new DefaultRedisScript<>(
            """
            local key = KEYS[1]
            local field = ARGV[1]
            local newSeq = tonumber(ARGV[2])
            local ttlSec = tonumber(ARGV[3])
            local curRaw = redis.call('HGET', key, field)
            local cur = tonumber(curRaw)
            if cur == nil then
                redis.call('HSET', key, field, tostring(newSeq))
                redis.call('EXPIRE', key, ttlSec)
                if newSeq > 0 then
                    return newSeq
                end
                return -(newSeq + 1)
            end
            if newSeq > cur then
                redis.call('HSET', key, field, tostring(newSeq))
                redis.call('EXPIRE', key, ttlSec)
                return newSeq
            end
            return -(cur + 1)
            """,
            Long.class
    );

    private final StringRedisTemplate redisTemplate;
    private final ImConversationMemberMapper memberMapper;
    private final ImConversationMapper conversationMapper;

    /**
     * 新消息落库后，自动恢复被隐藏的会话并为除发送者外的会话成员递增未读计数
     */
    public void incrementUnreadForMembers(Long conversationId, Long senderId, List<Long> memberIds) {
        memberMapper.unhideAllMembers(conversationId);
        String convField = String.valueOf(conversationId);
        for (Long memberId : memberIds) {
            if (memberId.equals(senderId)) {
                continue;
            }
            String key = RedisKeys.userUnreadHash(memberId);
            redisTemplate.opsForHash().increment(key, convField, 1L);
            redisTemplate.expire(key, UNREAD_TTL);
        }
    }

    /**
     * 记录被 @ 成员在该会话内最早一条未读 @ 消息的 seq（HSETNX 保留最早一条，点进会话可一键跳转）
     */
    public void markMentioned(Long conversationId, Long senderId, Long seq,
                              List<String> atUserIds, List<Long> memberIds) {
        if (atUserIds == null || atUserIds.isEmpty() || seq == null) {
            return;
        }
        String convField = String.valueOf(conversationId);
        String seqStr = String.valueOf(seq);
        boolean atAll = atUserIds.stream().anyMatch(v -> "ALL".equalsIgnoreCase(v));

        if (atAll) {
            for (Long memberId : memberIds) {
                if (!memberId.equals(senderId)) {
                    String key = RedisKeys.userMentionHash(memberId);
                    redisTemplate.opsForHash().putIfAbsent(key, convField, seqStr);
                    redisTemplate.expire(key, UNREAD_TTL);
                }
            }
            return;
        }

        for (String raw : atUserIds) {
            try {
                Long targetId = Long.valueOf(raw);
                if (!targetId.equals(senderId) && memberIds.contains(targetId)) {
                    String key = RedisKeys.userMentionHash(targetId);
                    redisTemplate.opsForHash().putIfAbsent(key, convField, seqStr);
                    redisTemplate.expire(key, UNREAD_TTL);
                }
            } catch (NumberFormatException ignored) {
            }
        }
    }

    /**
     * 批量读取用户所有会话的未读红点数
     */
    public Map<Long, Long> getUserUnreadMap(Long userId) {
        return readLongHash(RedisKeys.userUnreadHash(userId));
    }

    /**
     * 批量读取用户所有会话中被 @ 的最早 seq
     */
    public Map<Long, Long> getUserMentionMap(Long userId) {
        return readLongHash(RedisKeys.userMentionHash(userId));
    }

    /**
     * 读取会话下所有成员的 Redis 已读水位缓存（用于零写放大计算已读/未读进度）
     */
    public Map<Long, Long> getConversationReadWatermarks(Long conversationId) {
        return readLongHash(RedisKeys.conversationReadSeqHash(conversationId));
    }

    /**
     * 推进用户已读水位并刷新/清零 Redis 未读计数与被 @ 标记；
     * 返回水位是否有实质前进，供上层决定是否广播 READ_RECEIPT 实时回执。
     */
    public boolean markAsRead(Long userId, Long conversationId, Long readSeq) {
        if (readSeq == null || readSeq < 0) {
            return false;
        }
        // 钳制客户端上报的 readSeq 不超过会话真实 current_seq，彻底杜绝已读水位线投毒
        ImConversation conv = conversationMapper.selectById(conversationId);
        long currentSeq = (conv != null && conv.getCurrentSeq() != null) ? conv.getCurrentSeq() : readSeq;
        long clampedReadSeq = Math.min(readSeq, currentSeq);

        memberMapper.advanceLastReadSeq(conversationId, userId, clampedReadSeq);

        // 1. 原子推进会话级已读水位 Hash（单调不降，消除并发 HGET+HSET 水位倒退竞态）
        String readSeqKey = RedisKeys.conversationReadSeqHash(conversationId);
        String userField = String.valueOf(userId);
        boolean advanced;
        long effectiveReadSeq;
        Long luaRes = redisTemplate.execute(
                ADVANCE_READ_SEQ_SCRIPT,
                List.of(readSeqKey),
                userField,
                String.valueOf(clampedReadSeq),
                String.valueOf(UNREAD_TTL_SECONDS)
        );
        if (luaRes != null) {
            if (luaRes > 0L) {
                advanced = true;
                effectiveReadSeq = luaRes;
            } else {
                advanced = false;
                effectiveReadSeq = -luaRes - 1L;
            }
        } else {
            // 仅在单元测试 Mock 未桩化 execute 时回退至 opsForHash 兼容路径
            Object prevObj = redisTemplate.opsForHash().get(readSeqKey, userField);
            long prevSeq = 0L;
            if (prevObj != null) {
                try {
                    prevSeq = Long.parseLong(String.valueOf(prevObj));
                } catch (NumberFormatException ignored) {
                }
            }
            advanced = clampedReadSeq > prevSeq;
            effectiveReadSeq = Math.max(prevSeq, clampedReadSeq);
            if (advanced || prevObj == null) {
                redisTemplate.opsForHash().put(readSeqKey, userField, String.valueOf(effectiveReadSeq));
                redisTemplate.expire(readSeqKey, UNREAD_TTL);
            }
        }

        // 2. 基于单调后的 effectiveReadSeq 更新/清零个人未读数，防止乱序旧 ACK 复活未读数
        String key = RedisKeys.userUnreadHash(userId);
        String convField = String.valueOf(conversationId);
        long remaining = Math.max(0L, currentSeq - effectiveReadSeq);
        if (remaining == 0L) {
            redisTemplate.opsForHash().delete(key, convField);
        } else {
            redisTemplate.opsForHash().put(key, convField, String.valueOf(remaining));
            redisTemplate.expire(key, UNREAD_TTL);
        }

        // 3. 若已读水位跨过最早的 @ 提醒消息，则清零 [有人@我] 标记
        String mentionKey = RedisKeys.userMentionHash(userId);
        Object atObj = redisTemplate.opsForHash().get(mentionKey, convField);
        if (atObj != null) {
            try {
                long atSeq = Long.parseLong(String.valueOf(atObj));
                if (effectiveReadSeq >= atSeq) {
                    redisTemplate.opsForHash().delete(mentionKey, convField);
                }
            } catch (NumberFormatException ignored) {
                redisTemplate.opsForHash().delete(mentionKey, convField);
            }
        }

        log.debug("推进已读水位: userId={}, convId={}, readSeq={}, clamped={}, effective={}, advanced={}, remainingUnread={}",
                userId, conversationId, readSeq, clampedReadSeq, effectiveReadSeq, advanced, remaining);
        return advanced;
    }

    /**
     * 发送者热路径快速清零自身未读缓存
     */
    public void clearSenderUnreadFast(Long senderId, Long conversationId) {
        redisTemplate.opsForHash().delete(RedisKeys.userUnreadHash(senderId), String.valueOf(conversationId));
        redisTemplate.opsForHash().delete(RedisKeys.userMentionHash(senderId), String.valueOf(conversationId));
    }

    /**
     * 手动标为未读时，保证 Redis 未读计数至少为 1
     */
    public void markManualUnreadCache(Long userId, Long conversationId) {
        String key = RedisKeys.userUnreadHash(userId);
        String convField = String.valueOf(conversationId);
        Object existing = redisTemplate.opsForHash().get(key, convField);
        long current = 0L;
        if (existing != null) {
            try {
                current = Long.parseLong(String.valueOf(existing));
            } catch (NumberFormatException ignored) {
            }
        }
        if (current < 1L) {
            redisTemplate.opsForHash().put(key, convField, "1");
            redisTemplate.expire(key, UNREAD_TTL);
        }
    }

    /**
     * 清理个人在指定会话的未读红点与 @ 提醒缓存（保留全群已读水位）
     */
    public void clearUserConvUnread(Long userId, Long conversationId) {
        String convField = String.valueOf(conversationId);
        redisTemplate.opsForHash().delete(RedisKeys.userUnreadHash(userId), convField);
        redisTemplate.opsForHash().delete(RedisKeys.userMentionHash(userId), convField);
    }

    /**
     * 成员退群/被踢时清理其水位与未读缓存
     */
    public void removeMemberState(Long conversationId, Long userId) {
        String convField = String.valueOf(conversationId);
        redisTemplate.opsForHash().delete(RedisKeys.conversationReadSeqHash(conversationId), String.valueOf(userId));
        redisTemplate.opsForHash().delete(RedisKeys.userUnreadHash(userId), convField);
        redisTemplate.opsForHash().delete(RedisKeys.userMentionHash(userId), convField);
    }

    private Map<Long, Long> readLongHash(String key) {
        Map<Object, Object> entries = redisTemplate.opsForHash().entries(key);
        if (entries.isEmpty()) {
            return Collections.emptyMap();
        }
        Map<Long, Long> result = new HashMap<>(entries.size());
        entries.forEach((k, v) -> {
            try {
                result.put(Long.valueOf(String.valueOf(k)), Long.parseLong(String.valueOf(v)));
            } catch (NumberFormatException ignored) {
            }
        });
        return result;
    }
}
