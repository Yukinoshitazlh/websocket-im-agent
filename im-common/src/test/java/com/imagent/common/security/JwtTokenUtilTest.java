package com.imagent.common.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.ExpiredJwtException;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.security.SignatureException;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.Base64;

import static org.junit.jupiter.api.Assertions.*;

class JwtTokenUtilTest {

    @Test
    void shouldGenerateAndExtractUserId() {
        JwtTokenUtil jwtTokenUtil = new JwtTokenUtil("im-agent-local-dev-jwt-secret-key-32bytes!", 3600);
        String token = jwtTokenUtil.generateToken(2001L, "alice");
        assertNotNull(token);
        assertEquals(2001L, jwtTokenUtil.extractUserId(token));
        assertEquals(1, jwtTokenUtil.extractTokenVersion(token));
    }

    @Test
    void shouldEmbedAndExtractCustomTokenVersion() {
        JwtTokenUtil jwtTokenUtil = new JwtTokenUtil("im-agent-local-dev-jwt-secret-key-32bytes!", 3600);
        String token = jwtTokenUtil.generateToken(2002L, "bob", 5);
        assertEquals(2002L, jwtTokenUtil.extractUserId(token));
        assertEquals(5, jwtTokenUtil.extractTokenVersion(token));
    }

    @Test
    void fastPathShouldPreserveFullSecurityAndJjwtExceptionParity() {
        JwtTokenUtil jwt = new JwtTokenUtil("im-agent-local-dev-jwt-secret-key-32bytes!", 3600);
        String token = jwt.generateToken(3003L, "脉信用户", 7, "dev-mac-1", "desktop");
        Claims claims = jwt.parseAndValidate(token);
        assertEquals("3003", claims.getSubject());
        assertEquals("脉信用户", claims.get("username", String.class));
        assertEquals(7, jwt.extractTokenVersion(claims));
        assertEquals("dev-mac-1", jwt.extractDeviceId(claims));
        assertEquals("DESKTOP", jwt.extractPlatform(claims));
        assertNotNull(claims.getIssuedAt());
        assertNotNull(claims.getExpiration());
        assertTrue(claims.containsKey("tv"));
        assertTrue(claims.entrySet().size() >= 6);

        // 1. 篡改真实签名比特（倒数第 2 字符必承载 6 位有效 MAC 比特）必须抛出精确 SignatureException
        int tamperPos = token.length() - 2;
        char orig = token.charAt(tamperPos);
        String tampered = token.substring(0, tamperPos) + (orig == 'A' ? 'B' : 'A') + token.substring(tamperPos + 1);
        assertThrows(SignatureException.class, () -> jwt.parseAndValidate(tampered));

        // 2. 换密钥验签必须抛出 SignatureException
        JwtTokenUtil other = new JwtTokenUtil("another-totally-different-jwt-secret-key-32!", 3600);
        assertThrows(SignatureException.class, () -> other.parseAndValidate(token));

        // 3. 过期 Token 必须抛出 ExpiredJwtException
        JwtTokenUtil expiredUtil = new JwtTokenUtil("im-agent-local-dev-jwt-secret-key-32bytes!", -10);
        String expiredToken = expiredUtil.generateToken(3003L, "alice", 1);
        assertThrows(ExpiredJwtException.class, () -> jwt.parseAndValidate(expiredToken));

        // 4. alg=none 伪造 Token 必须拒绝
        String algNoneHeader = Base64.getUrlEncoder().withoutPadding()
                .encodeToString("{\"alg\":\"none\"}".getBytes(StandardCharsets.UTF_8));
        String payload = token.substring(token.indexOf('.') + 1, token.lastIndexOf('.'));
        assertThrows(JwtException.class, () -> jwt.parseAndValidate(algNoneHeader + "." + payload + "."));
    }
}
