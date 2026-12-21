package com.imagent.common.security;

import org.junit.jupiter.api.Test;

import java.net.URI;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class OutboundUrlGuardTest {

    @Test
    void shouldBlockPrivateMetadataLoopbackAndMalformedUrls() {
        String[] blocked = {
                "http://127.0.0.1:8080/v1",
                "http://127.0.0.2/v1",
                "http://[::1]:8080/v1",
                "http://169.254.169.254/latest/meta-data",
                "http://100.100.100.200/latest/meta-data",
                "http://10.0.0.5/v1",
                "http://172.16.0.1/v1",
                "http://192.168.1.1/v1",
                "http://0.0.0.0/v1",
                "http://localhost/v1",
                "http://redis.internal/v1",
                "https://user:pass@api.deepseek.com/v1",
                "https://api.deepseek.com/v1?foo=bar",
                "ftp://api.deepseek.com/v1"
        };
        for (String url : blocked) {
            assertThrows(IllegalArgumentException.class,
                    () -> OutboundUrlGuard.validateExternalBaseUrl(url, false, false),
                    "Expected SSRF guard to block: " + url);
        }
    }

    @Test
    void shouldAllowValidPublicHttpsBaseUrl() {
        URI uri = OutboundUrlGuard.validateExternalBaseUrl("https://api.deepseek.com/v1", true, false);
        assertEquals("api.deepseek.com", uri.getHost());
    }

    @Test
    void shouldEnforceWebPushEndpointAllowlist() {
        URI ok = OutboundUrlGuard.validateWebPushEndpoint("https://fcm.googleapis.com/fcm/send/demo-token", false);
        assertEquals("fcm.googleapis.com", ok.getHost());

        assertThrows(IllegalArgumentException.class,
                () -> OutboundUrlGuard.validateWebPushEndpoint("http://fcm.googleapis.com/fcm/send/demo", false));
        assertThrows(IllegalArgumentException.class,
                () -> OutboundUrlGuard.validateWebPushEndpoint("https://evil.example.com/push", false));
        assertThrows(IllegalArgumentException.class,
                () -> OutboundUrlGuard.validateWebPushEndpoint("https://169.254.169.254/latest", false));
    }
}
