package com.imagent.server.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.Arrays;
import java.util.List;

/**
 * WebRTC 音视频通话 ICE（STUN / TURN）中继配置：
 * 同时兼容四种方式，按需任选其一在 .env 中填写即可生效：
 * 1. Metered OpenRelay（免费 50GB/月，免绑卡）：配置 meteredAppName + meteredApiKey 或 meteredCredentialsUrl
 * 2. Cloudflare Calls TURN（免费 1TB/月）：配置 cloudflareTurnKeyId + cloudflareTurnApiToken
 * 3. 自建 coturn / 标准 TURN：配置 turnUrls + turnAuthSecret（动态 HMAC-SHA1）或 turnUsername + turnCredential
 * 4. 自定义 JSON 数组：配置 iceServersJson
 */
@Data
@ConfigurationProperties(prefix = "im.rtc")
public class RtcProperties {

    /** 默认国内可达 STUN 节点列表（逗号分隔；已移除国内常超时的 Google STUN） */
    private String stunUrls = "stun:stun.miwifi.com:3478,stun:stun.chat.bilibili.com:3478,stun:stun.hitv.com:3478,stun:stun.cloudflare.com:3478";

    /** 方式 1：Metered OpenRelay（推荐无卡免费方案） */
    private String meteredAppName = "";
    private String meteredApiKey = "";
    /** 可选：直接填完整的 Metered Credentials API URL（填写后优先于 appName/apiKey） */
    private String meteredCredentialsUrl = "";

    /** 方式 2：Cloudflare Calls TURN（每月免费 1TB） */
    private String cloudflareTurnKeyId = "";
    private String cloudflareTurnApiToken = "";
    private int cloudflareTtlSeconds = 86400;

    /** 方式 3：标准 TURN / 自建 coturn（支持静态账号密码或 use-auth-secret 动态限时 HMAC 凭证） */
    private String turnUrls = "";
    private String turnUsername = "";
    private String turnCredential = "";
    private String turnAuthSecret = "";
    private int turnTtlSeconds = 3600;

    /** 方式 4：任意标准 RTCIceServer[] JSON 数组 */
    private String iceServersJson = "";

    /** 外部托管 TURN 凭证接口的内存缓存时长（秒） */
    private int remoteCacheSeconds = 300;

    public List<String> resolveStunUrlList() {
        return splitCsv(stunUrls);
    }

    public List<String> resolveTurnUrlList() {
        return splitCsv(turnUrls);
    }

    public String resolveMeteredEndpoint() {
        if (meteredCredentialsUrl != null && !meteredCredentialsUrl.isBlank()) {
            return meteredCredentialsUrl.trim();
        }
        if (meteredAppName != null && !meteredAppName.isBlank()
                && meteredApiKey != null && !meteredApiKey.isBlank()) {
            String app = meteredAppName.trim()
                    .replaceFirst("^https?://", "")
                    .replaceAll("\\.metered\\.live.*$", "")
                    .replaceAll("/+$", "");
            return "https://" + app + ".metered.live/api/v1/turn/credentials?apiKey=" + meteredApiKey.trim();
        }
        return "";
    }

    public boolean hasCloudflareTurn() {
        return cloudflareTurnKeyId != null && !cloudflareTurnKeyId.isBlank()
                && cloudflareTurnApiToken != null && !cloudflareTurnApiToken.isBlank();
    }

    private static List<String> splitCsv(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        return Arrays.stream(raw.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .distinct()
                .toList();
    }
}
