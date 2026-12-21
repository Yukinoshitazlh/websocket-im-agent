package com.imagent.server.service;

import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.server.entity.ImUser;
import com.imagent.server.mapper.ImUserMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;

/**
 * JWT 令牌版本号与账号状态实时校验服务：
 * 改密或封号时递增 token_version 并刷新 Redis，使旧 7 天 JWT 毫秒级失效；
 * Redis 异常抖动或脏数据时自动降级回源 MySQL，保障认证主链路可用性。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class TokenVersionService {

    private static final Duration CACHE_TTL = Duration.ofMinutes(30);

    private final ImUserMapper userMapper;
    private final StringRedisTemplate redisTemplate;

    public void assertValidToken(Long userId, int tokenVersion) {
        String key = RedisKeys.userTokenVersion(userId);
        String cached = null;
        try {
            cached = redisTemplate.opsForValue().get(key);
        } catch (Exception e) {
            log.warn("读取 Redis token_version 缓存失败，回源 MySQL 校验: userId={}, err={}", userId, e.getMessage());
        }

        Integer currentVersion = null;
        Integer status = null;
        if (cached != null && cached.contains(":")) {
            try {
                String[] parts = cached.split(":", 2);
                currentVersion = Integer.parseInt(parts[0]);
                status = Integer.parseInt(parts[1]);
            } catch (NumberFormatException ignored) {
                // 缓存格式异常时回源 MySQL
            }
        }
        if (currentVersion == null || status == null) {
            ImUser user = userMapper.selectById(userId);
            if (user == null) {
                throw new BizException(ErrorCode.UNAUTHORIZED, "账号不存在或已被删除");
            }
            currentVersion = user.getTokenVersion() == null ? 1 : user.getTokenVersion();
            status = user.getStatus() == null ? 0 : user.getStatus();
            cacheState(userId, currentVersion, status);
        }

        if (status != 1) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "账号已被禁用，请重新确认账号状态");
        }
        if (tokenVersion != currentVersion) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "登录状态已失效（密码变更或已下线），请重新登录");
        }
    }

    public void cacheState(Long userId, int tokenVersion, int status) {
        try {
            redisTemplate.opsForValue().set(
                    RedisKeys.userTokenVersion(userId),
                    tokenVersion + ":" + status,
                    CACHE_TTL
            );
        } catch (Exception e) {
            log.warn("写入 Redis token_version 缓存失败（已降级忽略）: userId={}, err={}", userId, e.getMessage());
        }
    }
}
