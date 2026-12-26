package com.imagent.common.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtParser;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;

import javax.crypto.Mac;
import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.util.AbstractMap;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/**
 * 统一 JWT 签发与验签工具（im-server 签发，im-gateway 握手验签）
 * <p>
 * 性能与内存优化（零安全性与契约妥协）：
 * - 对本系统签发的标准无压缩 HMAC JWT（HS256/HS384/HS512）提供零中间缓冲快路径：
 *   1) 严格校验 Header 完全匹配对应算法头（防 alg=none / 算法混淆 / 未知 crit 注入）；
 *   2) 复用线程局部预初始化 Mac 执行常量时间签名比对；
 *   3) 零拷贝 Base64URL 解码与扁平 JSON 解析，直接校验 exp/nbf 时间窗；
 * - 任意签名错误、过期、未生效、非标准头或嵌套 Claim 一律回退至完整 JJWT JwtParser，
 *   确保异常类型、错误消息与安全边界 100% 等价。
 */
public class JwtTokenUtil {

    private static final int MAX_FAST_TOKEN_BYTES = 1024;
    private static final byte[] B64URL_DECODE_TABLE = new byte[128];

    static {
        Arrays.fill(B64URL_DECODE_TABLE, (byte) -1);
        for (int i = 'A'; i <= 'Z'; i++) B64URL_DECODE_TABLE[i] = (byte) (i - 'A');
        for (int i = 'a'; i <= 'z'; i++) B64URL_DECODE_TABLE[i] = (byte) (i - 'a' + 26);
        for (int i = '0'; i <= '9'; i++) B64URL_DECODE_TABLE[i] = (byte) (i - '0' + 52);
        B64URL_DECODE_TABLE['-'] = 62;
        B64URL_DECODE_TABLE['_'] = 63;
    }

    private static final ThreadLocal<byte[]> SIGN_INPUT_SCRATCH =
            ThreadLocal.withInitial(() -> new byte[MAX_FAST_TOKEN_BYTES]);
    private static final ThreadLocal<byte[]> PAYLOAD_SCRATCH =
            ThreadLocal.withInitial(() -> new byte[MAX_FAST_TOKEN_BYTES]);
    private static final ThreadLocal<byte[]> SIG_SCRATCH =
            ThreadLocal.withInitial(() -> new byte[64]);
    private static final ThreadLocal<byte[]> MAC_SCRATCH =
            ThreadLocal.withInitial(() -> new byte[64]);

    private final SecretKey secretKey;
    private final JwtParser jwtParser;
    private final long expireMillis;
    private final String jcaMacAlg;
    private final String expectedMinimalHeaderB64;
    private final int expectedMacLen;
    private final ThreadLocal<Mac> verifierMac;

    public JwtTokenUtil(String secret, long expireSeconds) {
        byte[] keyBytes = secret.getBytes(StandardCharsets.UTF_8);
        if (keyBytes.length < 32) {
            throw new IllegalArgumentException("JWT secret 长度不能少于 32 字节（HS256 最低安全要求）");
        }
        this.secretKey = Keys.hmacShaKeyFor(keyBytes);
        this.jwtParser = Jwts.parser().verifyWith(this.secretKey).build();
        this.expireMillis = expireSeconds * 1000L;
        this.jcaMacAlg = this.secretKey.getAlgorithm();
        if ("HmacSHA256".equals(jcaMacAlg)) {
            this.expectedMinimalHeaderB64 = "eyJhbGciOiJIUzI1NiJ9"; // {"alg":"HS256"}
            this.expectedMacLen = 32;
        } else if ("HmacSHA384".equals(jcaMacAlg)) {
            this.expectedMinimalHeaderB64 = "eyJhbGciOiJIUzM4NCJ9"; // {"alg":"HS384"}
            this.expectedMacLen = 48;
        } else if ("HmacSHA512".equals(jcaMacAlg)) {
            this.expectedMinimalHeaderB64 = "eyJhbGciOiJIUzUxMiJ9"; // {"alg":"HS512"}
            this.expectedMacLen = 64;
        } else {
            this.expectedMinimalHeaderB64 = null;
            this.expectedMacLen = 0;
        }
        this.verifierMac = ThreadLocal.withInitial(() -> {
            try {
                Mac mac = Mac.getInstance(this.jcaMacAlg);
                mac.init(this.secretKey);
                return mac;
            } catch (Exception e) {
                throw new IllegalStateException("初始化 JWT HMAC 验签器失败", e);
            }
        });
    }

    public String generateToken(Long userId, String username) {
        return generateToken(userId, username, 1);
    }

    public String generateToken(Long userId, String username, int tokenVersion) {
        return generateToken(userId, username, tokenVersion, null, null);
    }

    public String generateToken(Long userId, String username, int tokenVersion, String deviceId, String platform) {
        long nowMs = System.currentTimeMillis();
        var builder = Jwts.builder()
                .subject(String.valueOf(userId))
                .claim("username", username)
                .claim("tv", tokenVersion)
                .issuedAt(new Date(nowMs))
                .expiration(new Date(nowMs + expireMillis));
        if (deviceId != null && !deviceId.isBlank()) {
            builder.claim("did", deviceId.trim());
        }
        if (platform != null && !platform.isBlank()) {
            builder.claim("pf", platform.trim().toUpperCase());
        }
        return builder.signWith(secretKey).compact();
    }

    public Claims parseAndValidate(String token) {
        Claims fast = tryFastParseAndValidate(token);
        if (fast != null) {
            return fast;
        }
        return jwtParser.parseSignedClaims(token).getPayload();
    }

    public Long extractUserId(String token) {
        Claims claims = parseAndValidate(token);
        return Long.valueOf(claims.getSubject());
    }

    public String extractDeviceId(Claims claims) {
        Object v = claims.get("did");
        return v == null ? null : String.valueOf(v);
    }

    public String extractPlatform(Claims claims) {
        Object v = claims.get("pf");
        return v == null ? null : String.valueOf(v);
    }

    public int extractTokenVersion(Claims claims) {
        Object tv = claims.get("tv");
        if (tv instanceof Number n) {
            return n.intValue();
        }
        return 1;
    }

    public int extractTokenVersion(String token) {
        return extractTokenVersion(parseAndValidate(token));
    }

    private Claims tryFastParseAndValidate(String token) {
        if (expectedMinimalHeaderB64 == null || token == null) {
            return null;
        }
        int len = token.length();
        int headerLen = expectedMinimalHeaderB64.length();
        if (len > MAX_FAST_TOKEN_BYTES || len <= headerLen + 4) {
            return null;
        }
        // 1. 严格精确匹配算法头（杜绝 alg=none / crit / zip / 算法混淆）
        if (token.charAt(headerLen) != '.' || !token.regionMatches(0, expectedMinimalHeaderB64, 0, headerLen)) {
            return null;
        }
        int d2 = token.indexOf('.', headerLen + 1);
        if (d2 <= headerLen + 1 || d2 >= len - 1 || token.indexOf('.', d2 + 1) >= 0) {
            return null;
        }

        // 2. 零分配 Base64URL 解码签名段并执行常量时间 HMAC 比对
        byte[] sigBuf = SIG_SCRATCH.get();
        int sigLen = decodeBase64Url(token, d2 + 1, len, sigBuf, 64);
        if (sigLen != expectedMacLen) {
            return null;
        }

        byte[] signInput = SIGN_INPUT_SCRATCH.get();
        for (int i = 0; i < d2; i++) {
            char c = token.charAt(i);
            if (c > 0x7F) {
                return null;
            }
            signInput[i] = (byte) c;
        }
        byte[] computedMac = MAC_SCRATCH.get();
        try {
            Mac mac = verifierMac.get();
            mac.update(signInput, 0, d2);
            mac.doFinal(computedMac, 0);
        } catch (Exception e) {
            verifierMac.remove();
            return null;
        }
        int diff = 0;
        for (int i = 0; i < expectedMacLen; i++) {
            diff |= (computedMac[i] ^ sigBuf[i]);
        }
        if (diff != 0) {
            return null;
        }

        // 3. 签名已通过常量时间验证，零分配 Base64URL 解码并解析扁平 JSON Claims
        byte[] payloadBuf = PAYLOAD_SCRATCH.get();
        int payloadLen = decodeBase64Url(token, headerLen + 1, d2, payloadBuf, MAX_FAST_TOKEN_BYTES);
        if (payloadLen < 2) {
            return null;
        }
        FastClaims claims = parseFlatClaims(payloadBuf, payloadLen);
        if (claims == null) {
            return null;
        }

        // 4. 严格校验 RFC 7519 exp / nbf 时间窗（越界则回退 JJWT 抛出精确异常类型）
        long nowMs = System.currentTimeMillis();
        if (claims.hasExp && nowMs >= claims.expSec * 1000L) {
            return null;
        }
        if (claims.hasNbf && nowMs < claims.nbfSec * 1000L) {
            return null;
        }
        return claims;
    }

    private static int decodeBase64Url(String s, int start, int end, byte[] out, int maxOut) {
        int n = end - start;
        int rem = n & 3;
        if (n <= 0 || rem == 1) {
            return -1;
        }
        int expectedLen = (n >>> 2) * 3 + (rem == 2 ? 1 : (rem == 3 ? 2 : 0));
        if (expectedLen > maxOut) {
            return -1;
        }
        int sp = start;
        int dp = 0;
        int fullEnd = end - rem;
        while (sp < fullEnd) {
            int c0 = b64Val(s.charAt(sp));
            int c1 = b64Val(s.charAt(sp + 1));
            int c2 = b64Val(s.charAt(sp + 2));
            int c3 = b64Val(s.charAt(sp + 3));
            if ((c0 | c1 | c2 | c3) < 0) {
                return -1;
            }
            int bits = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
            out[dp++] = (byte) (bits >>> 16);
            out[dp++] = (byte) (bits >>> 8);
            out[dp++] = (byte) bits;
            sp += 4;
        }
        if (rem == 2) {
            int c0 = b64Val(s.charAt(sp));
            int c1 = b64Val(s.charAt(sp + 1));
            if ((c0 | c1) < 0 || (c1 & 0x0F) != 0) {
                return -1;
            }
            out[dp++] = (byte) ((c0 << 2) | (c1 >>> 4));
        } else if (rem == 3) {
            int c0 = b64Val(s.charAt(sp));
            int c1 = b64Val(s.charAt(sp + 1));
            int c2 = b64Val(s.charAt(sp + 2));
            if ((c0 | c1 | c2) < 0 || (c2 & 0x03) != 0) {
                return -1;
            }
            int bits = (c0 << 12) | (c1 << 6) | c2;
            out[dp++] = (byte) (bits >>> 10);
            out[dp++] = (byte) (bits >>> 2);
        }
        return dp;
    }

    private static int b64Val(char c) {
        return c < 128 ? B64URL_DECODE_TABLE[c] : -1;
    }

    private static FastClaims parseFlatClaims(byte[] buf, int len) {
        int i = skipWs(buf, 0, len);
        if (i >= len || buf[i] != '{') {
            return null;
        }
        i = skipWs(buf, i + 1, len);
        FastClaims claims = new FastClaims();
        if (i < len && buf[i] == '}') {
            return skipWs(buf, i + 1, len) == len ? claims : null;
        }
        while (true) {
            if (i >= len || buf[i] != '"') {
                return null;
            }
            int kStart = ++i;
            while (i < len && buf[i] != '"') {
                byte b = buf[i];
                if (b == '\\' || b < 0x20 || b < 0) {
                    return null;
                }
                i++;
            }
            if (i >= len) {
                return null;
            }
            int kEnd = i++;
            String key = internKnownClaimKey(buf, kStart, kEnd - kStart);
            i = skipWs(buf, i, len);
            if (i >= len || buf[i] != ':') {
                return null;
            }
            i = skipWs(buf, i + 1, len);
            if (i >= len) {
                return null;
            }

            byte ch = buf[i];
            if (ch == '"') {
                int vStart = ++i;
                while (i < len && buf[i] != '"') {
                    byte b = buf[i];
                    if (b == '\\' || (b >= 0 && b < 0x20)) {
                        return null;
                    }
                    i++;
                }
                if (i >= len) {
                    return null;
                }
                String strVal = new String(buf, vStart, i - vStart, StandardCharsets.UTF_8);
                i++;
                if (!claims.putStringClaim(key, strVal)) {
                    return null;
                }
            } else if (ch == '-' || (ch >= '0' && ch <= '9')) {
                boolean neg = (ch == '-');
                if (neg) {
                    i++;
                }
                int nStart = i;
                long num = 0;
                while (i < len && buf[i] >= '0' && buf[i] <= '9') {
                    int digit = buf[i] - '0';
                    if (num > (Long.MAX_VALUE - digit) / 10L) {
                        return null;
                    }
                    num = num * 10L + digit;
                    i++;
                }
                if (i == nStart || (i < len && (buf[i] == '.' || buf[i] == 'e' || buf[i] == 'E'))) {
                    return null;
                }
                long signed = neg ? -num : num;
                if (!claims.putLongClaim(key, signed)) {
                    return null;
                }
            } else if (matchLiteral(buf, i, len, "true")) {
                i += 4;
                if (!claims.putGenericClaim(key, Boolean.TRUE)) {
                    return null;
                }
            } else if (matchLiteral(buf, i, len, "false")) {
                i += 5;
                if (!claims.putGenericClaim(key, Boolean.FALSE)) {
                    return null;
                }
            } else if (matchLiteral(buf, i, len, "null")) {
                i += 4;
                if (!claims.putGenericClaim(key, null)) {
                    return null;
                }
            } else {
                // 嵌套对象/数组回退至完整 JJWT 解析
                return null;
            }

            i = skipWs(buf, i, len);
            if (i >= len) {
                return null;
            }
            if (buf[i] == '}') {
                return skipWs(buf, i + 1, len) == len ? claims : null;
            }
            if (buf[i] != ',') {
                return null;
            }
            i = skipWs(buf, i + 1, len);
        }
    }

    private static int skipWs(byte[] buf, int i, int len) {
        while (i < len) {
            byte b = buf[i];
            if (b == ' ' || b == '\t' || b == '\r' || b == '\n') {
                i++;
            } else {
                break;
            }
        }
        return i;
    }

    private static boolean matchLiteral(byte[] buf, int i, int len, String lit) {
        int n = lit.length();
        if (i + n > len) {
            return false;
        }
        for (int k = 0; k < n; k++) {
            if (buf[i + k] != (byte) lit.charAt(k)) {
                return false;
            }
        }
        return true;
    }

    private static String internKnownClaimKey(byte[] buf, int start, int len) {
        if (len == 2) {
            if (buf[start] == 't' && buf[start + 1] == 'v') return "tv";
            if (buf[start] == 'p' && buf[start + 1] == 'f') return "pf";
        } else if (len == 3) {
            byte b0 = buf[start], b1 = buf[start + 1], b2 = buf[start + 2];
            if (b0 == 's' && b1 == 'u' && b2 == 'b') return Claims.SUBJECT;
            if (b0 == 'e' && b1 == 'x' && b2 == 'p') return Claims.EXPIRATION;
            if (b0 == 'i' && b1 == 'a' && b2 == 't') return Claims.ISSUED_AT;
            if (b0 == 'd' && b1 == 'i' && b2 == 'd') return "did";
            if (b0 == 'n' && b1 == 'b' && b2 == 'f') return Claims.NOT_BEFORE;
            if (b0 == 'i' && b1 == 's' && b2 == 's') return Claims.ISSUER;
            if (b0 == 'a' && b1 == 'u' && b2 == 'd') return Claims.AUDIENCE;
            if (b0 == 'j' && b1 == 't' && b2 == 'i') return Claims.ID;
        } else if (len == 8 && matchLiteral(buf, start, start + len, "username")) {
            return "username";
        }
        return new String(buf, start, len, StandardCharsets.UTF_8);
    }

    /**
     * 轻量不可变 Claims 实现：常用字段直存对象头后，零数组分配覆盖 100% PulseIM 标准 Token
     */
    private static final class FastClaims extends AbstractMap<String, Object> implements Claims {
        private static final int MAX_EXTRA = 12;

        String subject;
        String username;
        String did;
        String pf;
        boolean hasTv;
        int tv;
        boolean hasExp;
        long expSec;
        boolean hasIat;
        long iatSec;
        boolean hasNbf;
        long nbfSec;
        private String[] extraKeys;
        private Object[] extraVals;
        private int extraSize;

        boolean putStringClaim(String key, String val) {
            if (Claims.SUBJECT.equals(key)) {
                if (subject != null) return false;
                subject = val;
                return true;
            }
            if ("username".equals(key)) {
                if (username != null) return false;
                username = val;
                return true;
            }
            if ("did".equals(key)) {
                if (did != null) return false;
                did = val;
                return true;
            }
            if ("pf".equals(key)) {
                if (pf != null) return false;
                pf = val;
                return true;
            }
            if (Claims.EXPIRATION.equals(key) || Claims.ISSUED_AT.equals(key) || Claims.NOT_BEFORE.equals(key)) {
                return false;
            }
            return putExtra(key, val);
        }

        boolean putLongClaim(String key, long val) {
            if ("tv".equals(key) && val >= Integer.MIN_VALUE && val <= Integer.MAX_VALUE) {
                if (hasTv) return false;
                hasTv = true;
                tv = (int) val;
                return true;
            }
            if (Claims.EXPIRATION.equals(key)) {
                if (hasExp) return false;
                hasExp = true;
                expSec = val;
                return true;
            }
            if (Claims.ISSUED_AT.equals(key)) {
                if (hasIat) return false;
                hasIat = true;
                iatSec = val;
                return true;
            }
            if (Claims.NOT_BEFORE.equals(key)) {
                if (hasNbf) return false;
                hasNbf = true;
                nbfSec = val;
                return true;
            }
            if (Claims.SUBJECT.equals(key)) {
                return false;
            }
            Object boxed = (val >= Integer.MIN_VALUE && val <= Integer.MAX_VALUE)
                    ? Integer.valueOf((int) val) : Long.valueOf(val);
            return putExtra(key, boxed);
        }

        boolean putGenericClaim(String key, Object val) {
            if (Claims.SUBJECT.equals(key) || Claims.EXPIRATION.equals(key)
                    || Claims.ISSUED_AT.equals(key) || Claims.NOT_BEFORE.equals(key)
                    || "username".equals(key) || "did".equals(key) || "pf".equals(key) || "tv".equals(key)) {
                return false;
            }
            return putExtra(key, val);
        }

        private boolean putExtra(String key, Object val) {
            for (int i = 0; i < extraSize; i++) {
                if (extraKeys[i].equals(key)) {
                    return false;
                }
            }
            if (extraSize >= MAX_EXTRA) {
                return false;
            }
            if (extraKeys == null) {
                extraKeys = new String[4];
                extraVals = new Object[4];
            } else if (extraSize == extraKeys.length) {
                extraKeys = Arrays.copyOf(extraKeys, extraKeys.length * 2);
                extraVals = Arrays.copyOf(extraVals, extraVals.length * 2);
            }
            extraKeys[extraSize] = key;
            extraVals[extraSize] = val;
            extraSize++;
            return true;
        }

        @Override
        public Object get(Object key) {
            if (!(key instanceof String k)) {
                return null;
            }
            if (Claims.SUBJECT.equals(k)) return subject;
            if ("tv".equals(k)) return hasTv ? Integer.valueOf(tv) : null;
            if ("did".equals(k)) return did;
            if ("pf".equals(k)) return pf;
            if ("username".equals(k)) return username;
            if (Claims.EXPIRATION.equals(k)) return hasExp ? Long.valueOf(expSec) : null;
            if (Claims.ISSUED_AT.equals(k)) return hasIat ? Long.valueOf(iatSec) : null;
            if (Claims.NOT_BEFORE.equals(k)) return hasNbf ? Long.valueOf(nbfSec) : null;
            for (int i = 0; i < extraSize; i++) {
                if (extraKeys[i].equals(k)) {
                    return extraVals[i];
                }
            }
            return null;
        }

        @Override
        public boolean containsKey(Object key) {
            if (!(key instanceof String k)) return false;
            if (Claims.SUBJECT.equals(k)) return subject != null;
            if ("tv".equals(k)) return hasTv;
            if ("did".equals(k)) return did != null;
            if ("pf".equals(k)) return pf != null;
            if ("username".equals(k)) return username != null;
            if (Claims.EXPIRATION.equals(k)) return hasExp;
            if (Claims.ISSUED_AT.equals(k)) return hasIat;
            if (Claims.NOT_BEFORE.equals(k)) return hasNbf;
            for (int i = 0; i < extraSize; i++) {
                if (extraKeys[i].equals(k)) return true;
            }
            return false;
        }

        @Override
        public String getIssuer() {
            Object v = get(Claims.ISSUER);
            return v instanceof String s ? s : null;
        }

        @Override
        public String getSubject() {
            return subject;
        }

        @Override
        public Set<String> getAudience() {
            Object v = get(Claims.AUDIENCE);
            return v instanceof String s ? Set.of(s) : null;
        }

        @Override
        public Date getExpiration() {
            return hasExp ? new Date(expSec * 1000L) : null;
        }

        @Override
        public Date getNotBefore() {
            return hasNbf ? new Date(nbfSec * 1000L) : null;
        }

        @Override
        public Date getIssuedAt() {
            return hasIat ? new Date(iatSec * 1000L) : null;
        }

        @Override
        public String getId() {
            Object v = get(Claims.ID);
            return v instanceof String s ? s : null;
        }

        @Override
        @SuppressWarnings("unchecked")
        public <T> T get(String claimName, Class<T> requiredType) {
            Object v = get(claimName);
            if (v == null) {
                return null;
            }
            if (requiredType == Date.class && v instanceof Number n) {
                return (T) new Date(n.longValue() * 1000L);
            }
            if (requiredType.isInstance(v)) {
                return (T) v;
            }
            if (v instanceof Number n) {
                if (requiredType == Long.class) return (T) Long.valueOf(n.longValue());
                if (requiredType == Integer.class) return (T) Integer.valueOf(n.intValue());
            }
            throw new IllegalArgumentException("Claim '" + claimName + "' cannot be converted to " + requiredType.getName());
        }

        @Override
        public Set<Entry<String, Object>> entrySet() {
            Set<Entry<String, Object>> set = new LinkedHashSet<>(extraSize + 8);
            if (subject != null) set.add(new SimpleImmutableEntry<>(Claims.SUBJECT, subject));
            if (username != null) set.add(new SimpleImmutableEntry<>("username", username));
            if (hasTv) set.add(new SimpleImmutableEntry<>("tv", tv));
            if (did != null) set.add(new SimpleImmutableEntry<>("did", did));
            if (pf != null) set.add(new SimpleImmutableEntry<>("pf", pf));
            if (hasIat) set.add(new SimpleImmutableEntry<>(Claims.ISSUED_AT, iatSec));
            if (hasExp) set.add(new SimpleImmutableEntry<>(Claims.EXPIRATION, expSec));
            if (hasNbf) set.add(new SimpleImmutableEntry<>(Claims.NOT_BEFORE, nbfSec));
            for (int i = 0; i < extraSize; i++) {
                set.add(new SimpleImmutableEntry<>(extraKeys[i], extraVals[i]));
            }
            return Collections.unmodifiableSet(set);
        }
    }
}
