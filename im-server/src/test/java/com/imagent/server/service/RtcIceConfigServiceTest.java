package com.imagent.server.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.server.config.RtcProperties;
import com.imagent.server.dto.RtcIceConfigVO;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RtcIceConfigServiceTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void shouldReturnDomesticStunOnlyByDefault() {
        RtcProperties props = new RtcProperties();
        RtcIceConfigService service = new RtcIceConfigService(props, objectMapper);

        RtcIceConfigVO vo = service.resolveIceConfig(1001L);

        assertFalse(vo.isHasTurn());
        assertEquals("stun-only", vo.getProvider());
        assertTrue(vo.getIceServers().size() >= 3);
        assertTrue(vo.getIceServers().stream().noneMatch(s -> String.valueOf(s.getUrls()).contains("google.com")));
    }

    @Test
    void shouldGenerateCoturnHmacTempCredentials() {
        RtcProperties props = new RtcProperties();
        props.setTurnUrls("turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp");
        props.setTurnAuthSecret("super-secret-coturn-key");
        props.setTurnTtlSeconds(3600);
        RtcIceConfigService service = new RtcIceConfigService(props, objectMapper);

        RtcIceConfigVO vo = service.resolveIceConfig(2002L);

        assertTrue(vo.isHasTurn());
        assertEquals("coturn-hmac", vo.getProvider());
        List<RtcIceConfigVO.IceServerItem> turnItems = vo.getIceServers().stream()
                .filter(s -> String.valueOf(s.getUrls()).startsWith("turn"))
                .toList();
        assertEquals(2, turnItems.size());
        String username = turnItems.get(0).getUsername();
        String credential = turnItems.get(0).getCredential();
        assertNotNull(username);
        assertTrue(username.endsWith(":2002"));
        assertEquals(RtcIceConfigService.hmacSha1Base64(username, "super-secret-coturn-key"), credential);
    }

    @Test
    void shouldParseBothMeteredArrayAndCloudflareObjectJson() {
        RtcProperties props = new RtcProperties();
        props.setIceServersJson("""
                {
                  "iceServers": [
                    {
                      "urls": ["turn:global.relay.metered.ca:80", "turns:global.relay.metered.ca:443?transport=tcp"],
                      "username": "u-demo",
                      "credential": "p-demo"
                    }
                  ]
                }
                """);
        RtcIceConfigService service = new RtcIceConfigService(props, objectMapper);

        RtcIceConfigVO vo = service.resolveIceConfig(3003L);

        assertTrue(vo.isHasTurn());
        assertEquals("custom-json", vo.getProvider());
        assertTrue(vo.getIceServers().stream().anyMatch(s -> "u-demo".equals(s.getUsername())));
    }

    @Test
    void shouldResolveMeteredEndpointFromAppNameAndApiKey() {
        RtcProperties props = new RtcProperties();
        props.setMeteredAppName("https://my-pulseim.metered.live/");
        props.setMeteredApiKey("abc123key");

        assertEquals(
                "https://my-pulseim.metered.live/api/v1/turn/credentials?apiKey=abc123key",
                props.resolveMeteredEndpoint()
        );
    }
}
