package com.imagent.common.security;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.List;
import java.util.Locale;

/**
 * 统一出网 URL 安全校验器（防 SSRF / 云元数据探测 / DNS Rebinding）：
 * - 严格剥离 IPv6 方括号，校验所有保留网段（Loopback、RFC1918、Link-Local、CGNAT 100.64.0.0/10、IPv6 ULA/Mapped-IPv4）；
 * - 支持区分「配置保存期校验」（不因离线环境 DNS 失败阻断合法外网域名）与「发请求前强校验」（强制解析并校验全部目标 IP）。
 */
public final class OutboundUrlGuard {

    private static final List<String> ALLOWED_WEB_PUSH_SUFFIXES = List.of(
            "fcm.googleapis.com",
            "android.googleapis.com",
            "updates.push.services.mozilla.com",
            "web.push.apple.com",
            ".push.apple.com",
            ".notify.windows.com",
            ".push.services.mozilla.com"
    );

    private OutboundUrlGuard() {
    }

    /**
     * 校验外部 LLM / STT Base URL。
     *
     * @param rawUrl         用户或配置提供的 URL
     * @param requireHttps   是否强制仅允许 https（生产环境发请求推荐 true）
     * @param enforceDnsFail 解析失败时是否直接拒绝（请求期必须 true，保存期可按需 false）
     * @return 校验通过的 URI
     */
    public static URI validateExternalBaseUrl(String rawUrl, boolean requireHttps, boolean enforceDnsFail) {
        if (rawUrl == null || rawUrl.isBlank()) {
            throw new IllegalArgumentException("目标 URL 不能为空");
        }
        URI uri;
        try {
            uri = URI.create(rawUrl.trim());
        } catch (Exception e) {
            throw new IllegalArgumentException("目标 URL 格式不合法");
        }

        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (requireHttps) {
            if (!"https".equals(scheme)) {
                throw new IllegalArgumentException("出于安全防护，外部接口仅支持 https 协议");
            }
        } else if (!"https".equals(scheme) && !"http".equals(scheme)) {
            throw new IllegalArgumentException("目标 URL 仅支持 http/https 协议");
        }

        if (uri.getRawUserInfo() != null) {
            throw new IllegalArgumentException("目标 URL 不允许包含认证用户信息");
        }
        if (uri.getRawQuery() != null || uri.getRawFragment() != null) {
            throw new IllegalArgumentException("API Base URL 不允许包含查询参数或锚点片段");
        }

        String host = normalizeHost(uri.getHost());
        validateHostAndIps(host, enforceDnsFail);
        return uri;
    }

    /**
     * 校验浏览器 Web Push 订阅 endpoint（强制 https + 标准推送服务域名白名单 + 公网 IP 校验）。
     */
    public static URI validateWebPushEndpoint(String rawEndpoint, boolean enforceDnsFail) {
        if (rawEndpoint == null || rawEndpoint.isBlank()) {
            throw new IllegalArgumentException("Web Push endpoint 不能为空");
        }
        URI uri;
        try {
            uri = URI.create(rawEndpoint.trim());
        } catch (Exception e) {
            throw new IllegalArgumentException("Web Push endpoint 格式不合法");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!"https".equals(scheme) || uri.getRawUserInfo() != null) {
            throw new IllegalArgumentException("Web Push endpoint 必须使用安全的 https 地址");
        }
        String host = normalizeHost(uri.getHost());
        boolean allowed = false;
        for (String suffix : ALLOWED_WEB_PUSH_SUFFIXES) {
            if (suffix.startsWith(".")) {
                if (host.endsWith(suffix) && host.length() > suffix.length()) {
                    allowed = true;
                    break;
                }
            } else if (host.equals(suffix)) {
                allowed = true;
                break;
            }
        }
        if (!allowed) {
            throw new IllegalArgumentException("不支持非标准 Web Push 推送域名: " + host);
        }
        validateHostAndIps(host, enforceDnsFail);
        return uri;
    }

    private static String normalizeHost(String rawHost) {
        if (rawHost == null || rawHost.isBlank()) {
            throw new IllegalArgumentException("目标 URL 缺少合法主机名");
        }
        String host = rawHost.trim().toLowerCase(Locale.ROOT);
        if (host.startsWith("[") && host.endsWith("]")) {
            host = host.substring(1, host.length() - 1);
        }
        if (host.indexOf('%') >= 0) {
            throw new IllegalArgumentException("出于 SSRF 安全防护，禁止访问带网卡 Zone ID 的本地地址");
        }
        while (host.endsWith(".")) {
            host = host.substring(0, host.length() - 1);
        }
        if (host.isEmpty()) {
            throw new IllegalArgumentException("目标 URL 缺少合法主机名");
        }
        return host;
    }

    private static void validateHostAndIps(String host, boolean enforceDnsFail) {
        if (isBlockedHostname(host)) {
            throw new IllegalArgumentException("出于 SSRF 安全防护，禁止访问本机、内网或云元数据地址");
        }
        if (looksLikeNumericOrHexIpLiteral(host)) {
            try {
                InetAddress addr = InetAddress.getByName(host);
                if (isPrivateOrReservedAddress(addr)) {
                    throw new IllegalArgumentException("出于 SSRF 安全防护，禁止访问私网或保留 IP 地址");
                }
            } catch (IllegalArgumentException e) {
                throw e;
            } catch (Exception e) {
                throw new IllegalArgumentException("出于 SSRF 安全防护，IP 地址格式不合法");
            }
            return;
        }

        try {
            InetAddress[] resolved = InetAddress.getAllByName(host);
            if (resolved == null || resolved.length == 0) {
                if (enforceDnsFail) {
                    throw new IllegalArgumentException("目标主机域名无法解析");
                }
                return;
            }
            for (InetAddress addr : resolved) {
                if (isPrivateOrReservedAddress(addr)) {
                    throw new IllegalArgumentException("出于 SSRF 安全防护，目标域名解析到了本机或内网保留地址");
                }
            }
        } catch (UnknownHostException e) {
            if (enforceDnsFail) {
                throw new IllegalArgumentException("目标主机域名无法解析: " + host);
            }
        }
    }

    private static boolean isBlockedHostname(String host) {
        if ("localhost".equals(host)
                || "ip6-localhost".equals(host)
                || "ip6-loopback".equals(host)
                || "metadata.google.internal".equals(host)
                || "metadata".equals(host)
                || "instance-data".equals(host)) {
            return true;
        }
        return host.endsWith(".localhost")
                || host.endsWith(".local")
                || host.endsWith(".internal")
                || host.endsWith(".lan")
                || host.endsWith(".home.arpa")
                || !host.contains(".") && !host.contains(":");
    }

    private static boolean looksLikeNumericOrHexIpLiteral(String host) {
        if (host.contains(":")) {
            return true;
        }
        if (host.matches("^[0-9]+$") || host.matches("^0[xX][0-9a-fA-F]+$")) {
            return true;
        }
        // 识别全十进制、八进制及混合十六进制（如 127.0x0.0.1 / 0177.0.0.1 / 127.1）IPv4 字面量
        String[] parts = host.split("\\.", -1);
        if (parts.length >= 2 && parts.length <= 4) {
            for (String p : parts) {
                if (p.isEmpty()) {
                    return false;
                }
                boolean isDec = p.matches("^[0-9]+$");
                boolean isHex = p.matches("^0[xX][0-9a-fA-F]+$");
                if (!isDec && !isHex) {
                    return false;
                }
            }
            return true;
        }
        return false;
    }

    public static boolean isPrivateOrReservedAddress(InetAddress addr) {
        if (addr == null) {
            return true;
        }
        if (addr.isAnyLocalAddress()
                || addr.isLoopbackAddress()
                || addr.isLinkLocalAddress()
                || addr.isSiteLocalAddress()
                || addr.isMulticastAddress()) {
            return true;
        }
        if (addr instanceof Inet4Address) {
            return isPrivateOrReservedIpv4(addr.getAddress());
        }
        if (addr instanceof Inet6Address) {
            byte[] b = addr.getAddress();
            if (b.length == 16) {
                int b0 = b[0] & 0xFF;
                int b1 = b[1] & 0xFF;
                int b2 = b[2] & 0xFF;
                int b3 = b[3] & 0xFF;
                // IPv6 ULA fc00::/7
                if ((b0 & 0xFE) == 0xFC) {
                    return true;
                }
                // IPv6 Link-Local fe80::/10 与已废弃 Site-Local fec0::/10
                if (b0 == 0xFE && ((b1 & 0xC0) == 0x80 || (b1 & 0xC0) == 0xC0)) {
                    return true;
                }
                // IPv6 NAT64 well-known (64:ff9b::/96) 与 Local-Use NAT64 (64:ff9b:1::/48)
                if (b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B) {
                    if (b[4] == 0x00 && b[5] == 0x01) {
                        return true;
                    }
                    boolean zeroMid = true;
                    for (int i = 4; i < 12; i++) {
                        if (b[i] != 0) {
                            zeroMid = false;
                            break;
                        }
                    }
                    if (zeroMid) {
                        return true;
                    }
                }
                // IPv6 Discard-Only 100::/64
                if (b0 == 0x01 && b1 == 0x00
                        && b[2] == 0 && b[3] == 0 && b[4] == 0 && b[5] == 0 && b[6] == 0 && b[7] == 0) {
                    return true;
                }
                // IPv6 6to4 2002::/16 (RFC 3056, 可内嵌任意 IPv4)
                if (b0 == 0x20 && b1 == 0x02) {
                    return true;
                }
                // IPv6 2001:: 特殊用途网段：Teredo (2001:0::/32)、Benchmarking (2001:2::/48)、
                // ORCHID/ORCHIDv2 (2001:10::/28, 2001:20::/28)、Documentation (2001:db8::/32)
                if (b0 == 0x20 && b1 == 0x01) {
                    if (b2 == 0x00 && b3 == 0x00) {
                        return true;
                    }
                    if (b2 == 0x00 && b3 == 0x02 && b[4] == 0x00 && b[5] == 0x00) {
                        return true;
                    }
                    if (b2 == 0x00 && ((b3 & 0xF0) == 0x10 || (b3 & 0xF0) == 0x20)) {
                        return true;
                    }
                    if (b2 == 0x0D && b3 == 0xB8) {
                        return true;
                    }
                }
                // IPv4-translated IPv6 ::ffff:0:0:0/96 (RFC 2765)
                boolean zeroFirst8 = true;
                for (int i = 0; i < 8; i++) {
                    if (b[i] != 0) {
                        zeroFirst8 = false;
                        break;
                    }
                }
                if (zeroFirst8) {
                    if (b[8] == (byte) 0xFF && b[9] == (byte) 0xFF && b[10] == 0 && b[11] == 0) {
                        return true;
                    }
                    // IPv4-mapped ::ffff:0:0/96 或 IPv4-compatible ::/96
                    if (b[8] == 0 && b[9] == 0
                            && ((b[10] == (byte) 0xFF && b[11] == (byte) 0xFF) || (b[10] == 0 && b[11] == 0))) {
                        byte[] v4 = new byte[]{b[12], b[13], b[14], b[15]};
                        return isPrivateOrReservedIpv4(v4);
                    }
                }
            }
        }
        return false;
    }

    private static boolean isPrivateOrReservedIpv4(byte[] b) {
        if (b == null || b.length != 4) {
            return true;
        }
        int b0 = b[0] & 0xFF;
        int b1 = b[1] & 0xFF;
        int b2 = b[2] & 0xFF;
        // 0.0.0.0/8 (this network)
        if (b0 == 0) return true;
        // 10.0.0.0/8 (RFC 1918)
        if (b0 == 10) return true;
        // 100.64.0.0/10 (CGNAT + Alibaba Cloud metadata 100.100.100.200)
        if (b0 == 100 && (b1 >= 64 && b1 <= 127)) return true;
        // 127.0.0.0/8 (Loopback)
        if (b0 == 127) return true;
        // 169.254.0.0/16 (Link-Local / AWS/GCP/Azure metadata)
        if (b0 == 169 && b1 == 254) return true;
        // 172.16.0.0/12 (RFC 1918 / Docker bridge)
        if (b0 == 172 && (b1 >= 16 && b1 <= 31)) return true;
        // 192.0.0.0/24, 192.0.2.0/24 (IETF / TEST-NET-1)
        if (b0 == 192 && b1 == 0 && (b2 == 0 || b2 == 2)) return true;
        // 192.88.99.0/24 (6to4 Relay Anycast, RFC 7526)
        if (b0 == 192 && b1 == 88 && b2 == 99) return true;
        // 192.168.0.0/16 (RFC 1918)
        if (b0 == 192 && b1 == 168) return true;
        // 198.18.0.0/15 (Benchmarking)
        if (b0 == 198 && (b1 == 18 || b1 == 19)) return true;
        // 198.51.100.0/24 (TEST-NET-2, RFC 5737)
        if (b0 == 198 && b1 == 51 && b2 == 100) return true;
        // 203.0.113.0/24 (TEST-NET-3, RFC 5737)
        if (b0 == 203 && b1 == 0 && b2 == 113) return true;
        // 224.0.0.0/4 (Multicast) and 240.0.0.0/4 (Reserved / Broadcast)
        return b0 >= 224;
    }
}
