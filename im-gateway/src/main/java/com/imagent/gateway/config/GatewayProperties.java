package com.imagent.gateway.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Netty 网关强类型配置
 */
@Data
@ConfigurationProperties(prefix = "im.gateway")
public class GatewayProperties {
    private String nodeId = "gateway-1";
    /** Netty WS 监听网卡地址（本地开发 0.0.0.0，生产强制 127.0.0.1 仅由 Nginx 反代接入） */
    private String wsBindAddress = "0.0.0.0";
    private int wsPort = 9001;
    private String wsPath = "/ws";
    /** 允许握手的 Origin 白名单（逗号分隔；留空表示本地开发不限制，生产建议配置正式域名与 Tauri Origin） */
    private String allowedOrigins = "";
    private int bossThreads = 1;
    private int workerThreads = 0;
    private int readerIdleSeconds = 60;
    private String jwtSecret = "im-agent-local-dev-jwt-secret-key-32bytes!";
    private long jwtExpireSeconds = 604800L;
    private String serverBaseUrl = "http://127.0.0.1:8080";
    /** 调用 im-server /internal/** 接口的共享密钥 */
    private String internalToken = "im-agent-local-dev-internal-token-32bytes!";
    /** 是否兼容 URL ?token= 长期 JWT 握手（默认 false，仅本地压测可显式开启） */
    private boolean allowLegacyQueryToken = false;

    public List<String> resolveAllowedOriginList() {
        if (allowedOrigins == null || allowedOrigins.isBlank()) {
            return Collections.emptyList();
        }
        return Arrays.stream(allowedOrigins.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
    }
}
