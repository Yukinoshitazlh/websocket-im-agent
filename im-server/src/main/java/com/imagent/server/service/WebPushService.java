package com.imagent.server.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.security.OutboundUrlGuard;
import com.imagent.common.security.SecretCryptoUtil;
import com.imagent.server.config.ServerSecurityProperties;
import com.imagent.server.dto.WebPushSubscribeRequest;
import com.imagent.server.entity.ImWebPushSubscription;
import com.imagent.server.mapper.ImWebPushSubscriptionMapper;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;
import nl.martijndwars.webpush.Notification;
import nl.martijndwars.webpush.PushService;
import org.apache.http.HttpResponse;
import org.apache.http.util.EntityUtils;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.Security;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * 标准 Web Push (RFC 8291 / VAPID) 离线推送服务：
 * 复用成熟库 nl.martijndwars:web-push + BouncyCastle，未配置 VAPID 密钥时自动静默降级；
 * 当接收方全部端均离线时异步触发浏览器/PWA 系统通知，并对 404/410 失效订阅自动清理。
 */
@Slf4j
@Service
public class WebPushService {

    private static final int MAX_SUBSCRIPTIONS_PER_USER = 10;

    private final ImWebPushSubscriptionMapper subscriptionMapper;
    private final ServerSecurityProperties securityProperties;
    private final ObjectMapper objectMapper;
    private final ExecutorService webPushExecutor;

    private volatile PushService pushService;

    public WebPushService(ImWebPushSubscriptionMapper subscriptionMapper,
                          ServerSecurityProperties securityProperties,
                          ObjectMapper objectMapper,
                          @Qualifier("pushDispatchExecutor") Executor pushDispatchExecutor) {
        this.subscriptionMapper = subscriptionMapper;
        this.securityProperties = securityProperties;
        this.objectMapper = objectMapper;
        // 独立有界后台线程池，绝不阻塞核心实时推送线程池 pushDispatchExecutor
        this.webPushExecutor = new ThreadPoolExecutor(
                2, 8, 60L, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(512),
                r -> {
                    Thread t = new Thread(r, "im-webpush-worker");
                    t.setDaemon(true);
                    return t;
                },
                new ThreadPoolExecutor.DiscardOldestPolicy()
        );
    }

    @PreDestroy
    public void shutdown() {
        webPushExecutor.shutdown();
    }

    @PostConstruct
    public void init() {
        String pub = securityProperties.getVapidPublicKey();
        String pri = securityProperties.getVapidPrivateKey();
        if (pub == null || pub.isBlank() || pri == null || pri.isBlank()) {
            log.info("未配置 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY，Web Push 离线推送暂未启用（配置后自动激活）");
            return;
        }
        try {
            if (Security.getProvider(BouncyCastleProvider.PROVIDER_NAME) == null) {
                Security.addProvider(new BouncyCastleProvider());
            }
            this.pushService = new PushService(pub.trim(), pri.trim(), securityProperties.getVapidSubject());
            log.info("Web Push (VAPID) 离线推送服务初始化成功");
        } catch (Exception e) {
            log.warn("初始化 Web Push VAPID 服务失败（已降级禁用）: {}", e.getMessage());
        }
    }

    public boolean isEnabled() {
        return pushService != null && securityProperties.getVapidPublicKey() != null
                && !securityProperties.getVapidPublicKey().isBlank();
    }

    public String getPublicKey() {
        return securityProperties.getVapidPublicKey() == null ? "" : securityProperties.getVapidPublicKey().trim();
    }

    public void subscribe(Long userId, WebPushSubscribeRequest req, String userAgent) {
        String endpoint = req.getEndpoint().trim();
        try {
            OutboundUrlGuard.validateWebPushEndpoint(endpoint, false);
        } catch (IllegalArgumentException e) {
            throw new BizException(ErrorCode.BAD_REQUEST, e.getMessage());
        }
        String hash = SecretCryptoUtil.sha256Hex(endpoint);
        ImWebPushSubscription existing = subscriptionMapper.selectOne(
                new LambdaQueryWrapper<ImWebPushSubscription>()
                        .eq(ImWebPushSubscription::getEndpointHash, hash));
        String ua = userAgent == null ? "" : (userAgent.length() > 240 ? userAgent.substring(0, 240) : userAgent);
        String devId = req.getDeviceId() == null ? "" : req.getDeviceId().trim();

        if (existing == null) {
            // 限制单用户最多保留 10 个活跃推送订阅，超限时清理最旧订阅
            List<ImWebPushSubscription> userSubs = subscriptionMapper.selectList(
                    new LambdaQueryWrapper<ImWebPushSubscription>()
                            .eq(ImWebPushSubscription::getUserId, userId)
                            .orderByAsc(ImWebPushSubscription::getUpdatedAt));
            if (userSubs != null && userSubs.size() >= MAX_SUBSCRIPTIONS_PER_USER) {
                int toDrop = userSubs.size() - MAX_SUBSCRIPTIONS_PER_USER + 1;
                for (int i = 0; i < toDrop; i++) {
                    subscriptionMapper.deleteById(userSubs.get(i).getId());
                }
            }
            ImWebPushSubscription entity = new ImWebPushSubscription();
            entity.setUserId(userId);
            entity.setDeviceId(devId);
            entity.setEndpoint(endpoint);
            entity.setEndpointHash(hash);
            entity.setP256dh(req.getP256dh().trim());
            entity.setAuthSecret(req.getAuth().trim());
            entity.setUserAgent(ua);
            entity.setCreatedAt(LocalDateTime.now());
            entity.setUpdatedAt(LocalDateTime.now());
            subscriptionMapper.insert(entity);
        } else {
            existing.setUserId(userId);
            existing.setDeviceId(devId);
            existing.setP256dh(req.getP256dh().trim());
            existing.setAuthSecret(req.getAuth().trim());
            existing.setUserAgent(ua);
            existing.setUpdatedAt(LocalDateTime.now());
            subscriptionMapper.updateById(existing);
        }
    }

    public void unsubscribe(Long userId, String endpoint) {
        if (endpoint == null || endpoint.isBlank()) {
            return;
        }
        String hash = SecretCryptoUtil.sha256Hex(endpoint.trim());
        subscriptionMapper.delete(new LambdaQueryWrapper<ImWebPushSubscription>()
                .eq(ImWebPushSubscription::getUserId, userId)
                .eq(ImWebPushSubscription::getEndpointHash, hash));
    }

    public void sendPushToOfflineUsersAsync(List<Long> offlineUserIds, String title, String body, String conversationId) {
        if (pushService == null || offlineUserIds == null || offlineUserIds.isEmpty()) {
            return;
        }
        webPushExecutor.execute(() -> {
            try {
                List<ImWebPushSubscription> subs = subscriptionMapper.selectList(
                        new LambdaQueryWrapper<ImWebPushSubscription>()
                                .in(ImWebPushSubscription::getUserId, offlineUserIds));
                if (subs == null || subs.isEmpty()) {
                    return;
                }
                String payloadJson = objectMapper.writeValueAsString(Map.of(
                        "title", title == null ? "脉信 PulseIM" : title,
                        "body", body == null ? "你收到一条新消息" : body,
                        "conversationId", conversationId == null ? "" : conversationId
                ));
                byte[] payloadBytes = payloadJson.getBytes(StandardCharsets.UTF_8);

                for (ImWebPushSubscription sub : subs) {
                    HttpResponse resp = null;
                    try {
                        OutboundUrlGuard.validateWebPushEndpoint(sub.getEndpoint(), true);
                        Notification notification = new Notification(
                                sub.getEndpoint(), sub.getP256dh(), sub.getAuthSecret(), payloadBytes);
                        resp = pushService.send(notification);
                        int status = resp != null && resp.getStatusLine() != null ? resp.getStatusLine().getStatusCode() : 0;
                        if (status == 404 || status == 410) {
                            subscriptionMapper.deleteById(sub.getId());
                            log.debug("自动清理失效 Web Push 订阅: subId={}, status={}", sub.getId(), status);
                        }
                    } catch (IllegalArgumentException unsafeEx) {
                        subscriptionMapper.deleteById(sub.getId());
                        log.warn("拦截并清理非法 Web Push 订阅: subId={}, err={}", sub.getId(), unsafeEx.getMessage());
                    } catch (Exception e) {
                        log.debug("发送 Web Push 失败: userId={}, err={}", sub.getUserId(), e.getMessage());
                    } finally {
                        if (resp != null && resp.getEntity() != null) {
                            EntityUtils.consumeQuietly(resp.getEntity());
                        }
                    }
                }
            } catch (Exception e) {
                log.warn("批量触发 Web Push 离线推送异常: {}", e.getMessage());
            }
        });
    }
}
