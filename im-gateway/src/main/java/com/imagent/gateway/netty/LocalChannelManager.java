package com.imagent.gateway.netty;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.gateway.config.GatewayProperties;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFutureListener;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.util.AttributeKey;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;

/**
 * 多端本地长连接与 Redis 分布式路由表管理器（v4.1 并发与背压加固版）：
 * 1. 所有内存 Map 变更均在 userDevicesMap.compute(...) 内原子执行，彻底消除嵌套 Map 误删孤立连接与同端并发互踢竞态；
 * 2. Redis 设备路由写入、CAS 删除、宕机节点僵尸设备清理与节点集合聚合通过单次 Lua 脚本原子完成（1 RTT）；
 * 3. 下行推送校验 channel.isWritable() 背压，防止慢消费者拖垮堆外内存；
 * 4. 校验 FORCE_LOGOUT 时间戳晚于建连时间，防止队列陈旧踢出消息误伤刚重登的新会话。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class LocalChannelManager {

    public static final AttributeKey<Long> ATTR_USER_ID = AttributeKey.valueOf("im.userId");
    public static final AttributeKey<String> ATTR_DEVICE_ID = AttributeKey.valueOf("im.deviceId");
    public static final AttributeKey<String> ATTR_PLATFORM = AttributeKey.valueOf("im.platform");
    public static final AttributeKey<String> ATTR_DEVICE_NAME = AttributeKey.valueOf("im.deviceName");
    public static final AttributeKey<Long> ATTR_CONNECTED_AT = AttributeKey.valueOf("im.connectedAt");
    public static final AttributeKey<Long> ATTR_LAST_RENEW_MS = AttributeKey.valueOf("im.lastRenewMs");
    public static final AttributeKey<Boolean> ATTR_CLOSED = AttributeKey.valueOf("im.closed");
    public static final int WS_CLOSE_KICKED = 4001;
    private static final long ROUTE_TTL_SECONDS = 90L;
    private static final long ROUTE_TTL_MS = ROUTE_TTL_SECONDS * 1000L;
    private static final long MIN_RENEW_INTERVAL_MS = 15_000L;

    /**
     * 原子写入/续期设备路由 + 清理超时僵尸设备 + 聚合 im:route:user:{userId}（1 RTT）
     * KEYS[1] = im:route:devices:{userId}, KEYS[2] = im:route:user:{userId}
     * ARGV[1] = deviceId, ARGV[2] = value ("nodeId|platform|deviceName|nowMs|connId"),
     * ARGV[3] = nowMs, ARGV[4] = ttlSeconds, ARGV[5] = staleThresholdMs
     */
    private static final DefaultRedisScript<Long> UPSERT_ROUTE_SCRIPT = new DefaultRedisScript<>(
            """
            local devKey = KEYS[1]
            local userKey = KEYS[2]
            local devId = ARGV[1]
            local val = ARGV[2]
            local nowMs = tonumber(ARGV[3])
            local ttlSec = tonumber(ARGV[4])
            local staleMs = tonumber(ARGV[5])

            redis.call('HSET', devKey, devId, val)
            redis.call('EXPIRE', devKey, ttlSec)

            local all = redis.call('HGETALL', devKey)
            local nodes = {}
            local seen = {}
            for i = 1, #all, 2 do
                local f = all[i]
                local v = all[i + 1]
                local parts = {}
                for p in string.gmatch(v .. '|', '([^|]*)|') do
                    table.insert(parts, p)
                end
                local node = parts[1] or ''
                local ts = tonumber(parts[4]) or nowMs
                if (nowMs - ts) > staleMs then
                    redis.call('HDEL', devKey, f)
                elseif node ~= '' and not seen[node] then
                    seen[node] = true
                    table.insert(nodes, node)
                end
            end

            if #nodes == 0 then
                redis.call('DEL', userKey)
            else
                redis.call('SET', userKey, table.concat(nodes, ','), 'EX', ttlSec)
            end
            return #nodes
            """,
            Long.class
    );

    /**
     * 原子 CAS 删除设备路由（仅当 nodeId 且 connId 匹配时删除，防重连竞态误删新连接）+ 清理僵尸 + 重新聚合
     * KEYS[1] = im:route:devices:{userId}, KEYS[2] = im:route:user:{userId}
     * ARGV[1] = deviceId, ARGV[2] = expectedNodeId, ARGV[3] = expectedConnId (空串表示仅按 nodeId 匹配),
     * ARGV[4] = nowMs, ARGV[5] = ttlSeconds, ARGV[6] = staleThresholdMs
     */
    private static final DefaultRedisScript<Long> REMOVE_ROUTE_SCRIPT = new DefaultRedisScript<>(
            """
            local devKey = KEYS[1]
            local userKey = KEYS[2]
            local devId = ARGV[1]
            local expectedNode = ARGV[2]
            local expectedConn = ARGV[3]
            local nowMs = tonumber(ARGV[4])
            local ttlSec = tonumber(ARGV[5])
            local staleMs = tonumber(ARGV[6])

            local cur = redis.call('HGET', devKey, devId)
            if cur then
                local parts = {}
                for p in string.gmatch(cur .. '|', '([^|]*)|') do
                    table.insert(parts, p)
                end
                local curNode = parts[1] or ''
                local curConn = parts[5] or ''
                if curNode == expectedNode and (expectedConn == '' or curConn == '' or curConn == expectedConn) then
                    redis.call('HDEL', devKey, devId)
                end
            end

            local all = redis.call('HGETALL', devKey)
            local nodes = {}
            local seen = {}
            for i = 1, #all, 2 do
                local f = all[i]
                local v = all[i + 1]
                local parts = {}
                for p in string.gmatch(v .. '|', '([^|]*)|') do
                    table.insert(parts, p)
                end
                local node = parts[1] or ''
                local ts = tonumber(parts[4]) or nowMs
                if (nowMs - ts) > staleMs then
                    redis.call('HDEL', devKey, f)
                elseif node ~= '' and not seen[node] then
                    seen[node] = true
                    table.insert(nodes, node)
                end
            end

            if #nodes == 0 then
                redis.call('DEL', userKey)
            else
                redis.call('SET', userKey, table.concat(nodes, ','), 'EX', ttlSec)
            end
            return #nodes
            """,
            Long.class
    );

    /** userId -> (deviceId -> Channel) */
    private final ConcurrentHashMap<Long, ConcurrentHashMap<String, Channel>> userDevicesMap = new ConcurrentHashMap<>();
    private final StringRedisTemplate redisTemplate;
    private final GatewayProperties properties;
    private final ObjectMapper objectMapper;

    /**
     * 在 Netty EventLoop 上同步标记连接已关闭，防止迟到的虚拟线程 bind 将死连接写回路由表
     */
    public void markClosed(Channel channel) {
        if (channel != null) {
            channel.attr(ATTR_CLOSED).set(Boolean.TRUE);
        }
    }

    private static boolean isBindable(Channel channel) {
        return channel != null
                && channel.isActive()
                && !Boolean.TRUE.equals(channel.attr(ATTR_CLOSED).get());
    }

    public void bind(Long userId, Channel channel) {
        if (!isBindable(channel)) {
            log.debug("跳过已关闭连接的延迟绑定: userId={}, channel={}",
                    userId, channel != null ? channel.id().asShortText() : "null");
            return;
        }
        String deviceId = channel.attr(ATTR_DEVICE_ID).get();
        if (deviceId == null || deviceId.isBlank()) {
            deviceId = "dev-" + channel.id().asShortText();
            channel.attr(ATTR_DEVICE_ID).set(deviceId);
        }
        String platform = sanitizeDelimiter(channel.attr(ATTR_PLATFORM).get(), "WEB");
        channel.attr(ATTR_PLATFORM).set(platform);
        String deviceName = sanitizeDelimiter(channel.attr(ATTR_DEVICE_NAME).get(), "");
        channel.attr(ATTR_DEVICE_NAME).set(deviceName);

        long nowMs = System.currentTimeMillis();
        channel.attr(ATTR_CONNECTED_AT).set(nowMs);
        channel.attr(ATTR_LAST_RENEW_MS).set(nowMs);

        final String finalDeviceId = deviceId;
        final String finalPlatform = platform;
        AtomicReference<Channel> replacedSameDev = new AtomicReference<>();
        List<Map.Entry<String, Channel>> kickedSamePlatform = new ArrayList<>();
        int[] activeCount = new int[1];
        boolean[] bound = new boolean[1];

        // 原子执行本机设备替换与同端互斥，绝不在 compute 内执行阻塞 I/O；并在锁内复查连接活性防 unbind 抢跑竞态
        userDevicesMap.compute(userId, (uid, devices) -> {
            if (!isBindable(channel)) {
                return devices;
            }
            ConcurrentHashMap<String, Channel> map = devices != null ? devices : new ConcurrentHashMap<>();
            Channel prev = map.put(finalDeviceId, channel);
            if (prev != null && prev != channel) {
                replacedSameDev.set(prev);
            }
            for (Map.Entry<String, Channel> entry : new ArrayList<>(map.entrySet())) {
                String existingDevId = entry.getKey();
                Channel existingCh = entry.getValue();
                if (existingDevId.equals(finalDeviceId) || existingCh == channel) {
                    continue;
                }
                String existingPlatform = existingCh.attr(ATTR_PLATFORM).get();
                if (finalPlatform.equalsIgnoreCase(existingPlatform)) {
                    map.remove(existingDevId, existingCh);
                    kickedSamePlatform.add(entry);
                }
            }
            activeCount[0] = map.size();
            bound[0] = true;
            return map;
        });

        if (!bound[0]) {
            log.debug("连接在绑定临界区前已关闭，放弃写入并保留同端活连接: userId={}, deviceId={}", userId, finalDeviceId);
            return;
        }

        Channel sameDevPrev = replacedSameDev.get();
        if (sameDevPrev != null && sameDevPrev.isActive()) {
            log.info("同设备重复建连，静默关闭旧连接: userId={}, deviceId={}, oldCh={}",
                    userId, finalDeviceId, sameDevPrev.id().asShortText());
            sameDevPrev.close();
        }

        for (Map.Entry<String, Channel> kicked : kickedSamePlatform) {
            String kickedDevId = kicked.getKey();
            Channel kickedCh = kicked.getValue();
            log.info("同平台设备顶号下线: userId={}, platform={}, oldDevice={}, newDevice={}",
                    userId, finalPlatform, kickedDevId, finalDeviceId);
            removeDeviceRoute(userId, kickedDevId, kickedCh.id().asLongText());
            if (kickedCh.isActive()) {
                sendKickAndClose(kickedCh, buildDuplicateKickFrame("你的账号已在另一台同类型设备登录，当前连接已下线"));
            }
        }

        if (!isBindable(channel)) {
            unbind(channel);
            return;
        }
        upsertDeviceRoute(userId, finalDeviceId, finalPlatform, deviceName, channel.id().asLongText());
        log.info("用户设备上线绑定成功: userId={}, deviceId={}, platform={}, nodeId={}, activeDevices={}",
                userId, finalDeviceId, finalPlatform, properties.getNodeId(), activeCount[0]);
    }

    /**
     * EventLoop 零分配零 I/O 预检：15 秒节流窗内直接跳过虚拟线程派发，消除每帧空转虚拟线程开销
     */
    public boolean shouldRenewRoute(Channel channel) {
        if (!isBindable(channel)) {
            return false;
        }
        Long lastRenew = channel.attr(ATTR_LAST_RENEW_MS).get();
        return lastRenew == null || (System.currentTimeMillis() - lastRenew) >= MIN_RENEW_INTERVAL_MS;
    }

    public void renewRoute(Long userId) {
        renewRoute(userId, null);
    }

    public void renewRoute(Long userId, String deviceId) {
        if (userId == null || deviceId == null || deviceId.isBlank()) {
            return;
        }
        ConcurrentHashMap<String, Channel> devices = userDevicesMap.get(userId);
        Channel ch = devices == null ? null : devices.get(deviceId);
        if (ch == null || !ch.isActive()) {
            return;
        }
        // 单连接节流：15 秒内不重复打 Redis，防止高频 PING 放大 Redis 负载
        long nowMs = System.currentTimeMillis();
        Long lastRenew = ch.attr(ATTR_LAST_RENEW_MS).get();
        if (lastRenew != null && (nowMs - lastRenew) < MIN_RENEW_INTERVAL_MS) {
            return;
        }
        ch.attr(ATTR_LAST_RENEW_MS).set(nowMs);
        String pf = sanitizeDelimiter(ch.attr(ATTR_PLATFORM).get(), "WEB");
        String name = sanitizeDelimiter(ch.attr(ATTR_DEVICE_NAME).get(), "");
        upsertDeviceRoute(userId, deviceId, pf, name, ch.id().asLongText());
    }

    public void unbind(Channel channel) {
        if (channel == null) {
            return;
        }
        markClosed(channel);
        Long userId = channel.attr(ATTR_USER_ID).get();
        String deviceId = channel.attr(ATTR_DEVICE_ID).get();
        if (userId == null || deviceId == null) {
            return;
        }
        boolean[] removed = new boolean[1];
        userDevicesMap.computeIfPresent(userId, (uid, devices) -> {
            if (devices.remove(deviceId, channel)) {
                removed[0] = true;
            }
            return devices.isEmpty() ? null : devices;
        });
        if (removed[0]) {
            removeDeviceRoute(userId, deviceId, channel.id().asLongText());
            log.info("用户设备下线解绑: userId={}, deviceId={}, channel={}", userId, deviceId, channel.id().asShortText());
        }
    }

    public void pushToUser(Long userId, String jsonFrame) {
        pushToUser(userId, jsonFrame, null, null, null);
    }

    public void pushToUser(Long userId, String jsonFrame, String targetDeviceId, String excludeDeviceId) {
        pushToUser(userId, jsonFrame, targetDeviceId, excludeDeviceId, null);
    }

    public void pushToUser(Long userId, String jsonFrame, String targetDeviceId, String excludeDeviceId, WsPacketType packetType) {
        ConcurrentHashMap<String, Channel> devices = userDevicesMap.get(userId);
        if (devices == null || devices.isEmpty()) {
            return;
        }
        if (targetDeviceId != null && !targetDeviceId.isBlank()) {
            Channel ch = devices.get(targetDeviceId);
            writeWithBackpressure(ch, jsonFrame, packetType, userId);
            return;
        }
        for (Map.Entry<String, Channel> entry : devices.entrySet()) {
            if (excludeDeviceId != null && excludeDeviceId.equals(entry.getKey())) {
                continue;
            }
            writeWithBackpressure(entry.getValue(), jsonFrame, packetType, userId);
        }
    }

    private void writeWithBackpressure(Channel ch, String jsonFrame, WsPacketType packetType, Long userId) {
        if (ch == null || !ch.isActive()) {
            return;
        }
        if (!ch.isWritable()) {
            if (packetType == WsPacketType.TYPING || packetType == WsPacketType.AGENT_STREAM) {
                log.debug("下行写缓冲区满，丢弃瞬时帧防 OOM: userId={}, type={}", userId, packetType);
                return;
            }
            log.warn("慢消费者写缓冲区持续积压，主动关闭以触发增量重连: userId={}, channel={}", userId, ch.id().asShortText());
            ch.close();
            return;
        }
        ch.writeAndFlush(new TextWebSocketFrame(jsonFrame));
    }

    /**
     * 强制下线：targetDeviceId 为空时踢出该用户全部设备；非空时精准踢出指定设备
     */
    public void forceDisconnect(Long userId, String jsonFrame) {
        forceDisconnect(userId, null, jsonFrame, 0L);
    }

    public void forceDisconnect(Long userId, String targetDeviceId, String jsonFrame) {
        forceDisconnect(userId, targetDeviceId, jsonFrame, 0L);
    }

    public void forceDisconnect(Long userId, String targetDeviceId, String jsonFrame, long eventTimestampMs) {
        if (targetDeviceId != null && !targetDeviceId.isBlank()) {
            AtomicReference<Channel> kickedRef = new AtomicReference<>();
            userDevicesMap.computeIfPresent(userId, (uid, devices) -> {
                Channel ch = devices.get(targetDeviceId);
                if (ch != null && !isStaleKickForChannel(ch, eventTimestampMs)) {
                    devices.remove(targetDeviceId, ch);
                    kickedRef.set(ch);
                }
                return devices.isEmpty() ? null : devices;
            });
            Channel ch = kickedRef.get();
            if (ch != null) {
                removeDeviceRoute(userId, targetDeviceId, ch.id().asLongText());
                if (ch.isActive()) {
                    log.info("精准踢下线指定设备: userId={}, deviceId={}", userId, targetDeviceId);
                    sendKickAndClose(ch, jsonFrame);
                }
            }
            return;
        }

        List<Map.Entry<String, Channel>> toKick = new ArrayList<>();
        userDevicesMap.computeIfPresent(userId, (uid, devices) -> {
            for (Map.Entry<String, Channel> entry : new ArrayList<>(devices.entrySet())) {
                Channel ch = entry.getValue();
                if (!isStaleKickForChannel(ch, eventTimestampMs)) {
                    devices.remove(entry.getKey(), ch);
                    toKick.add(entry);
                }
            }
            return devices.isEmpty() ? null : devices;
        });

        for (Map.Entry<String, Channel> entry : toKick) {
            Channel ch = entry.getValue();
            removeDeviceRoute(userId, entry.getKey(), ch.id().asLongText());
            if (ch != null && ch.isActive()) {
                log.info("全端强制踢下线: userId={}, deviceId={}", userId, entry.getKey());
                sendKickAndClose(ch, jsonFrame);
            }
        }
    }

    private boolean isStaleKickForChannel(Channel ch, long eventTimestampMs) {
        if (eventTimestampMs <= 0L) {
            return false;
        }
        Long connectedAt = ch.attr(ATTR_CONNECTED_AT).get();
        // 留出 1000ms 时钟容差，若 FORCE_LOGOUT 产生于连接建立超过 1s 之前则视为重放陈旧踢出帧
        return connectedAt != null && (connectedAt - eventTimestampMs) > 1000L;
    }

    /**
     * 优雅停机排空：原子摘除本节点所有活跃连接并精确清理本节点设备路由
     */
    public int onlineCount() {
        int total = 0;
        for (ConcurrentHashMap<String, Channel> devices : userDevicesMap.values()) {
            total += devices.size();
        }
        return total;
    }

    public void drainAllConnections() {
        List<Long> userIds = new ArrayList<>(userDevicesMap.keySet());
        if (userIds.isEmpty()) {
            return;
        }
        log.info("开始优雅排空本网关节点活跃多端连接: nodeId={}, userCount={}", properties.getNodeId(), userIds.size());
        for (Long userId : userIds) {
            List<Map.Entry<String, Channel>> drained = new ArrayList<>();
            userDevicesMap.computeIfPresent(userId, (uid, devices) -> {
                drained.addAll(devices.entrySet());
                devices.clear();
                return null;
            });
            for (Map.Entry<String, Channel> devEntry : drained) {
                Channel ch = devEntry.getValue();
                removeDeviceRoute(userId, devEntry.getKey(), ch != null ? ch.id().asLongText() : "");
                if (ch != null && ch.isActive()) {
                    ch.writeAndFlush(new CloseWebSocketFrame(1001, "Gateway node restarting"))
                            .addListener(ChannelFutureListener.CLOSE);
                }
            }
        }
    }

    private void upsertDeviceRoute(Long userId, String deviceId, String platform, String deviceName, String connId) {
        try {
            long nowMs = System.currentTimeMillis();
            String value = properties.getNodeId() + "|" + platform + "|" + deviceName + "|" + nowMs + "|" + connId;
            redisTemplate.execute(
                    UPSERT_ROUTE_SCRIPT,
                    List.of(RedisKeys.userDeviceRoutes(userId), RedisKeys.userRoute(userId)),
                    deviceId,
                    value,
                    String.valueOf(nowMs),
                    String.valueOf(ROUTE_TTL_SECONDS),
                    String.valueOf(ROUTE_TTL_MS)
            );
        } catch (Exception e) {
            log.warn("写入多端设备路由失败: userId={}, deviceId={}, err={}", userId, deviceId, e.getMessage());
        }
    }

    private void removeDeviceRoute(Long userId, String deviceId, String connId) {
        try {
            long nowMs = System.currentTimeMillis();
            redisTemplate.execute(
                    REMOVE_ROUTE_SCRIPT,
                    List.of(RedisKeys.userDeviceRoutes(userId), RedisKeys.userRoute(userId)),
                    deviceId,
                    properties.getNodeId(),
                    connId == null ? "" : connId,
                    String.valueOf(nowMs),
                    String.valueOf(ROUTE_TTL_SECONDS),
                    String.valueOf(ROUTE_TTL_MS)
            );
        } catch (Exception e) {
            log.warn("清理设备路由失败: userId={}, deviceId={}, err={}", userId, deviceId, e.getMessage());
        }
    }

    private static String sanitizeDelimiter(String raw, String fallback) {
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        return raw.replace('|', '_').replace(',', '_').trim();
    }

    private void sendKickAndClose(Channel channel, String jsonFrame) {
        if (jsonFrame != null) {
            channel.write(new TextWebSocketFrame(jsonFrame));
        }
        channel.writeAndFlush(new CloseWebSocketFrame(WS_CLOSE_KICKED, "Session terminated"))
                .addListener(ChannelFutureListener.CLOSE);
    }

    private String buildDuplicateKickFrame(String message) {
        try {
            WsPacket<Map<String, Object>> pkt = WsPacket.of(
                    WsPacketType.FORCE_LOGOUT,
                    Map.of("reason", "LOGIN_ELSEWHERE", "message", message)
            );
            return objectMapper.writeValueAsString(pkt);
        } catch (Exception e) {
            return null;
        }
    }
}
