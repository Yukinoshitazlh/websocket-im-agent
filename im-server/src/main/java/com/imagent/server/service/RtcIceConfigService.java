package com.imagent.server.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.server.config.RtcProperties;
import com.imagent.server.dto.RtcIceConfigVO;
import com.imagent.server.dto.RtcIceConfigVO.IceServerItem;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;

/**
 * WebRTC ICE（STUN / TURN）动态配置聚合与临时凭证签发服务：
 * - 密钥统一留在服务端，仅通过鉴权接口向已登录客户端下发；
 * - 支持 Metered OpenRelay、Cloudflare Calls TURN、coturn 动态 HMAC 凭证、静态 TURN 与自定义 JSON；
 * - 外部 TURN API 异常时自动降级保留 STUN，绝不阻塞通话信令。
 */
@Slf4j
@Service
public class RtcIceConfigService {

    private static final long MAX_STALE_FALLBACK_MS = 5L * 60_000L;

    private final RtcProperties properties;
    private final ObjectMapper objectMapper;
    private final HttpClient httpClient;
    private final ReentrantLock meteredLock = new ReentrantLock();
    private final ReentrantLock cloudflareLock = new ReentrantLock();

    private volatile CachedServers meteredCache;
    private volatile CachedServers cloudflareCache;

    private record CachedServers(List<IceServerItem> items, long expireAtMs) {
        boolean isValid(long nowMs) {
            return items != null && !items.isEmpty() && nowMs < expireAtMs;
        }

        boolean isUsableFallback(long nowMs) {
            return items != null && !items.isEmpty() && nowMs < expireAtMs + MAX_STALE_FALLBACK_MS;
        }
    }

    @Autowired
    public RtcIceConfigService(RtcProperties properties, ObjectMapper objectMapper) {
        this(
                properties,
                objectMapper,
                HttpClient.newBuilder()
                        .connectTimeout(Duration.ofSeconds(4))
                        .build()
        );
    }

    RtcIceConfigService(RtcProperties properties, ObjectMapper objectMapper, HttpClient httpClient) {
        this.properties = properties;
        this.objectMapper = objectMapper;
        this.httpClient = httpClient;
    }

    public RtcIceConfigVO resolveIceConfig(Long userId) {
        List<IceServerItem> servers = new ArrayList<>();
        Set<String> providers = new LinkedHashSet<>();

        // 1. 基础国内高可用 STUN 节点（优先直连打洞，省中继流量）
        for (String stunUrl : properties.resolveStunUrlList()) {
            servers.add(IceServerItem.builder().urls(stunUrl).build());
        }

        // 2. Metered OpenRelay 动态凭证
        String meteredEndpoint = properties.resolveMeteredEndpoint();
        if (!meteredEndpoint.isEmpty()) {
            List<IceServerItem> meteredItems = fetchMeteredServers(meteredEndpoint);
            if (!meteredItems.isEmpty()) {
                servers.addAll(meteredItems);
                providers.add("metered");
            }
        }

        // 3. Cloudflare Calls TURN 动态凭证
        if (properties.hasCloudflareTurn()) {
            List<IceServerItem> cfItems = fetchCloudflareServers();
            if (!cfItems.isEmpty()) {
                servers.addAll(cfItems);
                providers.add("cloudflare");
            }
        }

        // 4. 自建 coturn（HMAC-SHA1 限时凭证）或静态 TURN
        List<String> turnUrls = properties.resolveTurnUrlList();
        if (!turnUrls.isEmpty()) {
            if (properties.getTurnAuthSecret() != null && !properties.getTurnAuthSecret().isBlank()) {
                int ttl = Math.max(300, properties.getTurnTtlSeconds());
                long expireEpochSec = (System.currentTimeMillis() / 1000L) + ttl;
                String userTag = userId == null ? "guest" : String.valueOf(userId);
                String tempUser = expireEpochSec + ":" + userTag;
                String tempCred = hmacSha1Base64(tempUser, properties.getTurnAuthSecret().trim());
                for (String url : turnUrls) {
                    servers.add(IceServerItem.builder()
                            .urls(url)
                            .username(tempUser)
                            .credential(tempCred)
                            .build());
                }
                providers.add("coturn-hmac");
            } else {
                String username = blankToNull(properties.getTurnUsername());
                String credential = blankToNull(properties.getTurnCredential());
                for (String url : turnUrls) {
                    servers.add(IceServerItem.builder()
                            .urls(url)
                            .username(username)
                            .credential(credential)
                            .build());
                }
                providers.add("static-turn");
            }
        }

        // 5. 自定义 RTCIceServer[] JSON
        if (properties.getIceServersJson() != null && !properties.getIceServersJson().isBlank()) {
            List<IceServerItem> customItems = parseIceServersJson(properties.getIceServersJson());
            if (!customItems.isEmpty()) {
                servers.addAll(customItems);
                providers.add("custom-json");
            }
        }

        List<IceServerItem> deduped = deduplicateServers(servers);
        boolean hasTurn = deduped.stream().anyMatch(RtcIceConfigService::containsTurnUrl);
        String providerLabel = providers.isEmpty() ? "stun-only" : String.join("+", providers);
        int clientTtl = Math.max(60, Math.min(properties.getRemoteCacheSeconds(), 600));

        return RtcIceConfigVO.builder()
                .iceServers(deduped)
                .hasTurn(hasTurn)
                .provider(providerLabel)
                .ttlSeconds(clientTtl)
                .build();
    }

    private List<IceServerItem> fetchMeteredServers(String endpoint) {
        long now = System.currentTimeMillis();
        CachedServers cached = meteredCache;
        if (cached != null && cached.isValid(now)) {
            return cached.items();
        }
        meteredLock.lock();
        try {
            now = System.currentTimeMillis();
            cached = meteredCache;
            if (cached != null && cached.isValid(now)) {
                return cached.items();
            }
            HttpRequest req = HttpRequest.newBuilder(URI.create(endpoint))
                    .timeout(Duration.ofSeconds(4))
                    .GET()
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                List<IceServerItem> parsed = parseIceServersJson(resp.body());
                if (!parsed.isEmpty()) {
                    long cacheMs = Math.max(60, properties.getRemoteCacheSeconds()) * 1000L;
                    meteredCache = new CachedServers(parsed, now + cacheMs);
                    return parsed;
                }
            } else {
                log.warn("拉取 Metered TURN 凭证失败: status={}", resp.statusCode());
            }
        } catch (Exception e) {
            log.warn("拉取 Metered TURN 凭证异常（已降级使用 STUN）: {}", e.getMessage());
        } finally {
            meteredLock.unlock();
        }
        return cached != null && cached.isUsableFallback(System.currentTimeMillis()) ? cached.items() : List.of();
    }

    private List<IceServerItem> fetchCloudflareServers() {
        long now = System.currentTimeMillis();
        CachedServers cached = cloudflareCache;
        if (cached != null && cached.isValid(now)) {
            return cached.items();
        }
        cloudflareLock.lock();
        try {
            now = System.currentTimeMillis();
            cached = cloudflareCache;
            if (cached != null && cached.isValid(now)) {
                return cached.items();
            }
            int ttl = Math.max(300, Math.min(properties.getCloudflareTtlSeconds(), 86400));
            String url = "https://rtc.live.cloudflare.com/v1/turn/keys/"
                    + properties.getCloudflareTurnKeyId().trim()
                    + "/credentials/generate-ice-servers";
            HttpRequest req = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofSeconds(4))
                    .header("Authorization", "Bearer " + properties.getCloudflareTurnApiToken().trim())
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("{\"ttl\":" + ttl + "}", StandardCharsets.UTF_8))
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                List<IceServerItem> parsed = parseIceServersJson(resp.body());
                if (!parsed.isEmpty()) {
                    long cacheSec = Math.max(60, Math.min(properties.getRemoteCacheSeconds(), ttl / 2));
                    cloudflareCache = new CachedServers(parsed, now + cacheSec * 1000L);
                    return parsed;
                }
            } else {
                log.warn("拉取 Cloudflare Calls TURN 凭证失败: status={}", resp.statusCode());
            }
        } catch (Exception e) {
            log.warn("拉取 Cloudflare Calls TURN 凭证异常（已降级使用 STUN）: {}", e.getMessage());
        } finally {
            cloudflareLock.unlock();
        }
        return cached != null && cached.isUsableFallback(System.currentTimeMillis()) ? cached.items() : List.of();
    }

    List<IceServerItem> parseIceServersJson(String rawJson) {
        if (rawJson == null || rawJson.isBlank()) {
            return List.of();
        }
        try {
            JsonNode root = objectMapper.readTree(rawJson);
            JsonNode arrayNode = root;
            if (root.isObject() && root.has("iceServers")) {
                arrayNode = root.get("iceServers");
            }
            if (!arrayNode.isArray()) {
                return List.of();
            }
            List<IceServerItem> result = new ArrayList<>();
            for (JsonNode item : arrayNode) {
                if (!item.isObject() || !item.has("urls")) {
                    continue;
                }
                JsonNode urlsNode = item.get("urls");
                Object urlsObj = null;
                if (urlsNode.isTextual()) {
                    String s = urlsNode.asText("").trim();
                    if (!s.isEmpty()) {
                        urlsObj = s;
                    }
                } else if (urlsNode.isArray()) {
                    List<String> list = new ArrayList<>();
                    for (JsonNode u : urlsNode) {
                        if (u.isTextual()) {
                            String s = u.asText("").trim();
                            if (!s.isEmpty()) {
                                list.add(s);
                            }
                        }
                    }
                    if (!list.isEmpty()) {
                        urlsObj = list;
                    }
                }
                if (urlsObj == null) {
                    continue;
                }
                String username = item.hasNonNull("username") ? blankToNull(item.get("username").asText()) : null;
                String credential = item.hasNonNull("credential") ? blankToNull(item.get("credential").asText()) : null;
                result.add(IceServerItem.builder()
                        .urls(urlsObj)
                        .username(username)
                        .credential(credential)
                        .build());
            }
            return result;
        } catch (Exception e) {
            log.warn("解析 RTC ICE Servers JSON 失败: {}", e.getMessage());
            return List.of();
        }
    }

    private static List<IceServerItem> deduplicateServers(List<IceServerItem> items) {
        List<IceServerItem> out = new ArrayList<>(items.size());
        Set<String> seen = new LinkedHashSet<>();
        for (IceServerItem item : items) {
            if (item == null || item.getUrls() == null) {
                continue;
            }
            String key = item.getUrls() + "|" + (item.getUsername() == null ? "" : item.getUsername());
            if (seen.add(key)) {
                out.add(item);
            }
        }
        return out;
    }

    private static boolean containsTurnUrl(IceServerItem item) {
        if (item == null || item.getUrls() == null) {
            return false;
        }
        Object urls = item.getUrls();
        if (urls instanceof String s) {
            String low = s.toLowerCase(Locale.ROOT);
            return low.startsWith("turn:") || low.startsWith("turns:");
        }
        if (urls instanceof List<?> list) {
            for (Object o : list) {
                if (o instanceof String s) {
                    String low = s.toLowerCase(Locale.ROOT);
                    if (low.startsWith("turn:") || low.startsWith("turns:")) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    static String hmacSha1Base64(String data, String secret) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
            byte[] raw = mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
            return Base64.getEncoder().encodeToString(raw);
        } catch (Exception e) {
            throw new IllegalStateException("生成 TURN HMAC 凭证失败", e);
        }
    }

    private static String blankToNull(String s) {
        return (s == null || s.isBlank()) ? null : s.trim();
    }
}
