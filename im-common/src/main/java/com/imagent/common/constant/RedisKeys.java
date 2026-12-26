package com.imagent.common.constant;

/**
 * Redis Key 集中管理，杜绝魔法字符串散落各模块
 */
public final class RedisKeys {

    private RedisKeys() {
    }

    /** 在线用户网关路由聚合：im:route:user:{userId} -> 逗号分隔活跃 gatewayNodeId（单端/多端向后兼容） */
    public static String userRoute(Long userId) {
        return userId == null ? "im:route:user:null" : ("im:route:user:" + userId.longValue());
    }

    /** 多端设备在线路由 Hash：im:route:devices:{userId} (field=deviceId, value="nodeId|platform|deviceName|connectedAtMs") */
    public static String userDeviceRoutes(Long userId) {
        return userId == null ? "im:route:devices:null" : ("im:route:devices:" + userId.longValue());
    }

    /** 单设备吊销标记（踢下线单台设备后立即拦截该设备旧 AccessToken，TTL 与短效 Token 一致） */
    public static String revokedDevice(Long userId, String deviceId) {
        return "im:auth:revoked-dev:" + userId + ":" + deviceId;
    }

    /** 大文件分片上传元数据（1小时过期）：im:upload:chunk:{uploadId} */
    public static String chunkUploadMeta(String uploadId) {
        return "im:upload:chunk:" + uploadId;
    }

    /** WebRTC 1v1 通话会话状态（用于服务端权威计算通话时长与结果）：im:rtc:call:{callId} */
    public static String rtcCallSession(String callId) {
        return "im:rtc:call:" + callId;
    }

    /** WebRTC 通话记录落库幂等锁（防双端同时挂断重复写入）：im:rtc:call:rec:{callId} */
    public static String rtcCallRecordLock(String callId) {
        return "im:rtc:call:rec:" + callId;
    }

    /** WebRTC 双向同向呼叫碰撞检测（记录会话内用户最近发出的未应答 OFFER）：im:rtc:offer:{convId}:{callerId} */
    public static String rtcPendingOffer(Long conversationId, Long callerId) {
        return "im:rtc:offer:" + conversationId + ":" + callerId;
    }

    /** 会话级严格递增序列号：im:seq:conv:{conversationId} */
    public static String conversationSeq(Long conversationId) {
        return conversationId == null ? "im:seq:conv:null" : ("im:seq:conv:" + conversationId.longValue());
    }

    /** 会话 seq 冷启动初始化分布式锁：im:lock:seq:init:{conversationId} */
    public static String seqInitLock(Long conversationId) {
        return "im:lock:seq:init:" + conversationId;
    }

    /** 客户端消息发送幂等键：im:idemp:{senderId}:{clientMsgId} */
    public static String msgIdempotency(Long senderId, String clientMsgId) {
        return "im:idemp:" + senderId + ":" + clientMsgId;
    }

    /** 用户会话未读数 Hash：im:unread:{userId} (field=convId, value=count) */
    public static String userUnreadHash(Long userId) {
        return userId == null ? "im:unread:null" : ("im:unread:" + userId.longValue());
    }

    /** Agent 短期滑动窗口记忆：im:agent:ctx:{conversationId} */
    public static String agentContext(Long conversationId) {
        return "im:agent:ctx:" + conversationId;
    }

    /** Agent 流式增量内容缓存（用于中途刷新/重连续传）：im:agent:stream:{taskId} */
    public static String agentStreamBuffer(Long taskId) {
        return "im:agent:stream:" + taskId;
    }

    /** Agent 任务取消标记：im:agent:cancel:{taskId} */
    public static String agentCancelFlag(Long taskId) {
        return "im:agent:cancel:" + taskId;
    }

    /** 会话成员缓存 Set：im:conv:members:{conversationId} */
    public static String conversationMembers(Long conversationId) {
        return conversationId == null ? "im:conv:members:null" : ("im:conv:members:" + conversationId.longValue());
    }

    /** 用户昵称缓存：im:user:nick:{userId} */
    public static String userNickname(Long userId) {
        return userId == null ? "im:user:nick:null" : ("im:user:nick:" + userId.longValue());
    }

    /** 用户头像缓存：im:user:avatar:{userId} */
    public static String userAvatar(Long userId) {
        return userId == null ? "im:user:avatar:null" : ("im:user:avatar:" + userId.longValue());
    }

    /** 普通消息发送限流键 */
    public static String chatRateLimit(Long userId) {
        return userId == null ? "im:rl:chat:null" : ("im:rl:chat:" + userId.longValue());
    }

    /** Agent 短周期令牌桶限流键 */
    public static String agentRateLimit(Long userId) {
        return "im:rl:agent:" + userId;
    }

    /** Agent 每日调用配额键 */
    public static String agentDailyQuota(Long userId, String yyyyMMdd) {
        return "im:rl:agent:daily:" + userId + ":" + yyyyMMdd;
    }

    /** 全站每日公共 AI 总配额熔断键（防多账号刷爆成本） */
    public static String agentGlobalDailyQuota(String yyyyMMdd) {
        return "im:rl:agent:global:daily:" + yyyyMMdd;
    }

    /** 群日程提醒延迟队列 ZSet（score = 触发时间戳 ms，member = reminderId） */
    public static String reminderDelayZSet() {
        return "im:delay:reminders";
    }

    /** 会话成员已读水位 Hash：im:conv:readseq:{convId} (field=userId, value=lastReadSeq) */
    public static String conversationReadSeqHash(Long conversationId) {
        return conversationId == null ? "im:conv:readseq:null" : ("im:conv:readseq:" + conversationId.longValue());
    }

    /** 用户会话被 @ 提醒水位 Hash：im:unread:at:{userId} (field=convId, value=firstAtSeq) */
    public static String userMentionHash(Long userId) {
        return userId == null ? "im:unread:at:null" : ("im:unread:at:" + userId.longValue());
    }

    /** 用户当前有效 JWT 版本号缓存：im:auth:tv:{userId} -> "{tokenVersion}:{status}" */
    public static String userTokenVersion(Long userId) {
        return userId == null ? "im:auth:tv:null" : ("im:auth:tv:" + userId.longValue());
    }

    /** 一次性 WebSocket 握手票据（30s TTL，GETDEL 原子消费）：im:auth:ws-ticket:{ticket} -> userId */
    public static String wsTicket(String ticket) {
        return "im:auth:ws-ticket:" + ticket;
    }

    /** 图形验证码：im:auth:captcha:{captchaId} -> 答案 */
    public static String captchaCode(String captchaId) {
        return "im:auth:captcha:" + captchaId;
    }

    /** 邮箱注册验证码：im:auth:email-code:{email} -> 6位验证码 */
    public static String emailCode(String email) {
        return "im:auth:email-code:" + email;
    }

    /** 邮箱找回密码验证码：im:auth:pwd-reset-code:{email} -> 6位验证码 */
    public static String passwordResetCode(String email) {
        return "im:auth:pwd-reset-code:" + email;
    }

    /** 邮箱找回密码试错计数：im:auth:pwd-reset-try:{email} */
    public static String passwordResetAttempts(String email) {
        return "im:auth:pwd-reset-try:" + email;
    }

    /** 邮箱验证码发送冷却：im:auth:email-cd:{email} */
    public static String emailCodeCooldown(String email) {
        return "im:auth:email-cd:" + email;
    }

    /** 邮箱验证码试错计数：im:auth:email-try:{email} */
    public static String emailCodeAttempts(String email) {
        return "im:auth:email-try:" + email;
    }

    /** 登录失败计数/锁定：im:auth:login-fail:{account} */
    public static String loginFailCount(String account) {
        return "im:auth:login-fail:" + account;
    }

    /** 用户在线状态隐私策略缓存：im:presence:policy:{userId} */
    public static String userPresencePolicy(Long userId) {
        return "im:presence:policy:" + userId;
    }

    /** 认证接口 IP 维度固定窗口限流：im:rl:ip:{action}:{ip} */
    public static String ipRateLimit(String action, String ip) {
        return "im:rl:ip:" + action + ":" + ip;
    }
}
