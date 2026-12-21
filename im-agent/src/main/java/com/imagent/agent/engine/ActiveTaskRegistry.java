package com.imagent.agent.engine;

import com.imagent.common.constant.RedisKeys;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;
import reactor.core.Disposable;

import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 运行中 Agent 任务与流式连接注册表：
 * 结合内存 Disposable 实时断流 + Redis 取消标记，实现毫秒级中断生成。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ActiveTaskRegistry {

    private static final int MAX_EARLY_CANCEL_ENTRIES = 4096;

    private final ConcurrentHashMap<Long, AtomicBoolean> cancelFlags = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Long, Boolean> activeTaskIds = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Long, Disposable> activeStreams = new ConcurrentHashMap<>();
    private final StringRedisTemplate redisTemplate;

    public void register(Long taskId) {
        activeTaskIds.put(taskId, Boolean.TRUE);
        // 保留先于 register 到达的 CANCEL 信号，并仅在注册时检查一次 Redis 取消标记
        AtomicBoolean flag = cancelFlags.computeIfAbsent(taskId, k -> new AtomicBoolean(false));
        if (!flag.get() && hasRedisCancelFlag(taskId)) {
            flag.set(true);
        }
    }

    public void attachStream(Long taskId, Disposable disposable) {
        // 先放入再二次检查，彻底消除 attachStream 与 cancel 之间的 TOCTOU 竞态
        Disposable prev = activeStreams.put(taskId, disposable);
        if (prev != null && prev != disposable && !prev.isDisposed()) {
            prev.dispose();
        }
        if (isCancelled(taskId)) {
            if (activeStreams.remove(taskId, disposable) && !disposable.isDisposed()) {
                disposable.dispose();
            }
        }
    }

    public void detachStream(Long taskId, Disposable disposable) {
        activeStreams.remove(taskId, disposable);
    }

    public void cancel(Long taskId) {
        if (taskId == null) {
            return;
        }
        // 防止非本机任务的广播 CANCEL 无限膨胀 cancelFlags 造成内存泄漏
        if (!activeTaskIds.containsKey(taskId) && cancelFlags.size() >= MAX_EARLY_CANCEL_ENTRIES) {
            cancelFlags.entrySet().removeIf(e -> !activeTaskIds.containsKey(e.getKey()));
        }
        AtomicBoolean flag = cancelFlags.computeIfAbsent(taskId, k -> new AtomicBoolean(false));
        flag.set(true);
        Disposable stream = activeStreams.remove(taskId);
        if (stream != null && !stream.isDisposed()) {
            stream.dispose();
            log.info("已实时中断下游 LLM 流式连接: taskId={}", taskId);
        }
    }

    /**
     * 热路径（每个 SSE token）纯内存 O(1) 检查，禁止在流式热路径上同步阻塞访问 Redis。
     */
    public boolean isCancelled(Long taskId) {
        AtomicBoolean flag = cancelFlags.get(taskId);
        return flag != null && flag.get();
    }

    /**
     * 任务入口/步间/审批恢复边界检查：结合内存标记与 Redis 持久化取消标记。
     */
    public boolean isCancelledWithRedis(Long taskId) {
        if (isCancelled(taskId)) {
            return true;
        }
        if (hasRedisCancelFlag(taskId)) {
            cancelFlags.computeIfAbsent(taskId, k -> new AtomicBoolean(true)).set(true);
            return true;
        }
        return false;
    }

    private boolean hasRedisCancelFlag(Long taskId) {
        try {
            return Boolean.TRUE.equals(redisTemplate.hasKey(RedisKeys.agentCancelFlag(taskId)));
        } catch (Exception e) {
            log.debug("读取 Redis 取消标记异常: taskId={}, err={}", taskId, e.getMessage());
            return false;
        }
    }

    public void unregister(Long taskId) {
        activeTaskIds.remove(taskId);
        cancelFlags.remove(taskId);
        Disposable stream = activeStreams.remove(taskId);
        if (stream != null && !stream.isDisposed()) {
            stream.dispose();
        }
    }
}
