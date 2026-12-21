package com.imagent.server.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.security.SecretCryptoUtil;
import com.imagent.server.config.ServerSecurityProperties;
import com.imagent.server.dto.DeviceSessionVO;
import com.imagent.server.entity.ImUserDeviceSession;
import com.imagent.server.mapper.ImUserDeviceSessionMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 多端设备会话管理与 Refresh Token 轮换服务：
 * - 同端互斥（如新 DESKTOP 顶掉旧 DESKTOP），跨端共存（DESKTOP + WEB + MOBILE 同时在线）；
 * - Refresh Token 采用 32 字节随机数 + SHA-256 摘要落库 + 刷新自动轮换，防重放盗用；
 * - 支持在「登录设备管理」中查看全部在线设备并单独踢下线指定设备。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DeviceSessionService {

    private static final Set<String> VALID_PLATFORMS = Set.of("DESKTOP", "WEB", "MOBILE");
    private static final SecureRandom RANDOM = new SecureRandom();

    private final ImUserDeviceSessionMapper sessionMapper;
    private final StringRedisTemplate redisTemplate;
    private final MessagePushHelper messagePushHelper;
    private final ServerSecurityProperties securityProperties;

    public record IssuedSession(String deviceId, String platform, String deviceName, String refreshToken) {
    }

    public record RotatedSession(Long userId, String deviceId, String platform, String deviceName, String newRefreshToken) {
    }

    public String normalizePlatform(String raw) {
        if (raw == null || raw.isBlank()) {
            return "WEB";
        }
        String up = raw.trim().toUpperCase(Locale.ROOT);
        if (VALID_PLATFORMS.contains(up)) {
            return up;
        }
        if (up.contains("DESKTOP") || up.contains("TAURI") || up.contains("WIN") || up.contains("MAC")) {
            return "DESKTOP";
        }
        if (up.contains("MOBILE") || up.contains("IOS") || up.contains("ANDROID")) {
            return "MOBILE";
        }
        return "WEB";
    }

    public String normalizeDeviceId(String raw) {
        if (raw == null || raw.isBlank()) {
            return "dev-" + generateRandomToken(12);
        }
        String clean = raw.trim().replaceAll("[^a-zA-Z0-9._-]", "");
        if (clean.isEmpty()) {
            return "dev-" + generateRandomToken(12);
        }
        return clean.length() > 60 ? clean.substring(0, 60) : clean;
    }

    public String normalizeDeviceName(String raw, String platform) {
        if (raw != null && !raw.isBlank()) {
            String trimmed = raw.trim();
            return trimmed.length() > 100 ? trimmed.substring(0, 100) : trimmed;
        }
        return switch (platform) {
            case "DESKTOP" -> "PulseIM 桌面客户端";
            case "MOBILE" -> "移动端设备";
            default -> "Web 浏览器";
        };
    }

    /**
     * 登录/注册时签发多端设备会话与 Refresh Token，并按「同端互斥、跨端共存」踢出同平台旧设备
     */
    public IssuedSession issueOrReplaceSession(Long userId,
                                               String rawDeviceId,
                                               String rawPlatform,
                                               String rawDeviceName,
                                               String clientIp) {
        String platform = normalizePlatform(rawPlatform);
        String deviceId = normalizeDeviceId(rawDeviceId);
        String deviceName = normalizeDeviceName(rawDeviceName, platform);
        String ip = clientIp == null ? "" : (clientIp.length() > 60 ? clientIp.substring(0, 60) : clientIp);

        // 1. 同端互斥：仅注销同平台下其他旧设备，保留跨平台设备继续在线
        List<ImUserDeviceSession> samePlatformOld = sessionMapper.selectList(
                new LambdaQueryWrapper<ImUserDeviceSession>()
                        .eq(ImUserDeviceSession::getUserId, userId)
                        .eq(ImUserDeviceSession::getPlatform, platform)
                        .eq(ImUserDeviceSession::getRevoked, 0)
                        .ne(ImUserDeviceSession::getDeviceId, deviceId));
        for (ImUserDeviceSession old : samePlatformOld) {
            old.setRevoked(1);
            sessionMapper.updateById(old);
            markDeviceRevokedAndKick(userId, old.getDeviceId(), "SAME_PLATFORM_LOGIN",
                    "你的账号已在另一台 " + platformLabel(platform) + " 登录，当前设备已下线");
        }

        // 2. 签发新 Refresh Token 并写入/刷新本设备会话
        String rawRefreshToken = generateRandomToken(32);
        String hash = SecretCryptoUtil.sha256Hex(rawRefreshToken);
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime expiresAt = now.plusDays(Math.max(1L, securityProperties.getRefreshTokenExpireDays()));

        ImUserDeviceSession existing = sessionMapper.selectOne(
                new LambdaQueryWrapper<ImUserDeviceSession>()
                        .eq(ImUserDeviceSession::getUserId, userId)
                        .eq(ImUserDeviceSession::getDeviceId, deviceId));
        if (existing == null) {
            ImUserDeviceSession entity = new ImUserDeviceSession();
            entity.setUserId(userId);
            entity.setDeviceId(deviceId);
            entity.setPlatform(platform);
            entity.setDeviceName(deviceName);
            entity.setRefreshTokenHash(hash);
            entity.setClientIp(ip);
            entity.setLastActiveAt(now);
            entity.setExpiresAt(expiresAt);
            entity.setRevoked(0);
            sessionMapper.insert(entity);
        } else {
            existing.setPlatform(platform);
            existing.setDeviceName(deviceName);
            existing.setRefreshTokenHash(hash);
            existing.setClientIp(ip);
            existing.setLastActiveAt(now);
            existing.setExpiresAt(expiresAt);
            existing.setRevoked(0);
            sessionMapper.updateById(existing);
        }

        // 清除本设备可能残留的吊销标记
        redisTemplate.delete(RedisKeys.revokedDevice(userId, deviceId));
        return new IssuedSession(deviceId, platform, deviceName, rawRefreshToken);
    }

    /**
     * Refresh Token 校验与轮换（一次一换，防盗用）
     */
    public RotatedSession rotateRefreshToken(String rawRefreshToken, String expectedDeviceId, String clientIp) {
        if (rawRefreshToken == null || rawRefreshToken.isBlank()) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "缺少 Refresh Token");
        }
        String hash = SecretCryptoUtil.sha256Hex(rawRefreshToken.trim());
        ImUserDeviceSession session = sessionMapper.selectOne(
                new LambdaQueryWrapper<ImUserDeviceSession>()
                        .eq(ImUserDeviceSession::getRefreshTokenHash, hash));
        if (session == null || Integer.valueOf(1).equals(session.getRevoked())) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "登录凭证已失效，请重新登录");
        }
        if (session.getExpiresAt() != null && session.getExpiresAt().isBefore(LocalDateTime.now())) {
            session.setRevoked(1);
            sessionMapper.updateById(session);
            throw new BizException(ErrorCode.UNAUTHORIZED, "登录状态已过期，请重新登录");
        }
        if (expectedDeviceId != null && !expectedDeviceId.isBlank()
                && !expectedDeviceId.trim().equals(session.getDeviceId())) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "设备标识不匹配，请重新登录");
        }

        String nextRefresh = generateRandomToken(32);
        String nextHash = SecretCryptoUtil.sha256Hex(nextRefresh);
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime nextExpiresAt = now.plusDays(Math.max(1L, securityProperties.getRefreshTokenExpireDays()));
        String safeIp = (clientIp != null && !clientIp.isBlank())
                ? (clientIp.length() > 60 ? clientIp.substring(0, 60) : clientIp)
                : session.getClientIp();

        // 原子 CAS 轮换：仅当 refresh_token_hash 仍匹配且 revoked=0 时更新，防并发重放与双花
        int updated = sessionMapper.update(null, new LambdaUpdateWrapper<ImUserDeviceSession>()
                .eq(ImUserDeviceSession::getId, session.getId())
                .eq(ImUserDeviceSession::getRefreshTokenHash, hash)
                .eq(ImUserDeviceSession::getRevoked, 0)
                .set(ImUserDeviceSession::getRefreshTokenHash, nextHash)
                .set(ImUserDeviceSession::getLastActiveAt, now)
                .set(ImUserDeviceSession::getExpiresAt, nextExpiresAt)
                .set(ImUserDeviceSession::getClientIp, safeIp));
        if (updated != 1) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "登录凭证已被使用或已失效，请重新登录");
        }
        redisTemplate.delete(RedisKeys.revokedDevice(session.getUserId(), session.getDeviceId()));

        return new RotatedSession(
                session.getUserId(),
                session.getDeviceId(),
                session.getPlatform(),
                session.getDeviceName(),
                nextRefresh
        );
    }

    /**
     * 查询当前用户所有活跃登录设备（融合 DB 会话表与 Redis 在线网关路由 Hash）
     */
    public List<DeviceSessionVO> listUserDevices(Long userId, String currentDeviceId) {
        List<ImUserDeviceSession> sessions = sessionMapper.selectList(
                new LambdaQueryWrapper<ImUserDeviceSession>()
                        .eq(ImUserDeviceSession::getUserId, userId)
                        .eq(ImUserDeviceSession::getRevoked, 0)
                        .gt(ImUserDeviceSession::getExpiresAt, LocalDateTime.now()));
        Map<Object, Object> liveRoutes = redisTemplate.opsForHash().entries(RedisKeys.userDeviceRoutes(userId));

        List<DeviceSessionVO> result = new ArrayList<>();
        for (ImUserDeviceSession s : sessions) {
            boolean isOnline = liveRoutes != null && liveRoutes.containsKey(s.getDeviceId());
            boolean isCurrent = currentDeviceId != null && currentDeviceId.equals(s.getDeviceId());
            result.add(DeviceSessionVO.builder()
                    .deviceId(s.getDeviceId())
                    .platform(s.getPlatform())
                    .deviceName(s.getDeviceName())
                    .clientIp(s.getClientIp())
                    .online(isOnline)
                    .current(isCurrent)
                    .lastActiveAt(toEpochMs(s.getLastActiveAt()))
                    .createdAt(toEpochMs(s.getCreatedAt()))
                    .build());
        }
        result.sort(Comparator.comparing(DeviceSessionVO::isCurrent).reversed()
                .thenComparing(DeviceSessionVO::isOnline).reversed()
                .thenComparing(DeviceSessionVO::getLastActiveAt, Comparator.nullsLast(Comparator.reverseOrder())));
        return result;
    }

    /**
     * 单独踢下线指定设备
     */
    public void revokeDevice(Long userId, String targetDeviceId) {
        if (targetDeviceId == null || targetDeviceId.isBlank()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "设备 ID 不能为空");
        }
        ImUserDeviceSession session = sessionMapper.selectOne(
                new LambdaQueryWrapper<ImUserDeviceSession>()
                        .eq(ImUserDeviceSession::getUserId, userId)
                        .eq(ImUserDeviceSession::getDeviceId, targetDeviceId.trim()));
        if (session != null && !Integer.valueOf(1).equals(session.getRevoked())) {
            session.setRevoked(1);
            sessionMapper.updateById(session);
        }
        markDeviceRevokedAndKick(userId, targetDeviceId.trim(), "DEVICE_KICKED",
                "当前设备已在其他端被移出登录，请重新登录");
    }

    /**
     * 吊销用户全部设备（改密 / 重置密码 / 封号）
     */
    public void revokeAllDevices(Long userId) {
        List<ImUserDeviceSession> sessions = sessionMapper.selectList(
                new LambdaQueryWrapper<ImUserDeviceSession>()
                        .eq(ImUserDeviceSession::getUserId, userId)
                        .eq(ImUserDeviceSession::getRevoked, 0));
        for (ImUserDeviceSession s : sessions) {
            s.setRevoked(1);
            sessionMapper.updateById(s);
        }
    }

    public boolean isDeviceRevoked(Long userId, String deviceId) {
        if (userId == null || deviceId == null || deviceId.isBlank()) {
            return false;
        }
        String cleanDevId = deviceId.trim();
        try {
            if (Boolean.TRUE.equals(redisTemplate.hasKey(RedisKeys.revokedDevice(userId, cleanDevId)))) {
                return true;
            }
        } catch (Exception e) {
            log.warn("读取 Redis 设备吊销状态异常，回源数据库校验: userId={}, deviceId={}, err={}", userId, cleanDevId, e.getMessage());
        }
        // 回源 DB 复核：防止 Redis 重启清空吊销标记后被踢设备重新生效
        ImUserDeviceSession session = sessionMapper.selectOne(
                new LambdaQueryWrapper<ImUserDeviceSession>()
                        .eq(ImUserDeviceSession::getUserId, userId)
                        .eq(ImUserDeviceSession::getDeviceId, cleanDevId)
                        .last("LIMIT 1"));
        if (session == null) {
            return false;
        }
        boolean revoked = Integer.valueOf(1).equals(session.getRevoked())
                || (session.getExpiresAt() != null && session.getExpiresAt().isBefore(LocalDateTime.now()));
        if (revoked) {
            try {
                long ttlSec = Math.max(300L, securityProperties.getJwtExpireSeconds());
                redisTemplate.opsForValue().set(RedisKeys.revokedDevice(userId, cleanDevId), "1", Duration.ofSeconds(ttlSec));
            } catch (Exception ignored) {
            }
        }
        return revoked;
    }

    private void markDeviceRevokedAndKick(Long userId, String deviceId, String reason, String message) {
        try {
            long ttlSec = Math.max(300L, securityProperties.getJwtExpireSeconds());
            redisTemplate.opsForValue().set(RedisKeys.revokedDevice(userId, deviceId), "1", Duration.ofSeconds(ttlSec));
        } catch (Exception e) {
            log.warn("写入单设备吊销标记失败: userId={}, deviceId={}, err={}", userId, deviceId, e.getMessage());
        }
        WsPacket<Map<String, Object>> kickPacket = WsPacket.of(
                WsPacketType.FORCE_LOGOUT,
                Map.of("reason", reason, "deviceId", deviceId, "message", message)
        );
        messagePushHelper.pushToDeviceSync(userId, deviceId, kickPacket);
    }

    private String generateRandomToken(int byteLen) {
        byte[] bytes = new byte[byteLen];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private String platformLabel(String platform) {
        return switch (platform) {
            case "DESKTOP" -> "桌面端";
            case "MOBILE" -> "移动端";
            default -> "Web 浏览器";
        };
    }

    private Long toEpochMs(LocalDateTime dt) {
        return dt == null ? null : dt.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
    }
}
