package com.imagent.common;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.model.Result;
import com.imagent.common.protocol.WsPacket;
import com.imagent.common.protocol.WsPacketType;
import com.imagent.common.protocol.payload.ChatPushPayload;
import com.imagent.common.protocol.payload.RtcSignalPayload;
import com.imagent.common.protocol.payload.ServerAckPayload;
import com.imagent.common.security.JwtTokenUtil;
import com.imagent.common.security.OutboundUrlGuard;
import com.imagent.common.security.SecretCryptoUtil;
import com.sun.management.ThreadMXBean;
import io.jsonwebtoken.Claims;
import org.junit.jupiter.api.Test;

import java.lang.management.ManagementFactory;
import java.net.InetAddress;
import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Stage 1 基线与防复发护栏（im-common）：
 * 1. 线协议与 JSON 契约金标快照（替代后端视觉快照，冻结前后端交互语义与 19 位雪花 ID 字符串序列化）；
 * 2. 历史安全/加密/SSRF 回归护栏；
 * 3. 核心热路径冷启动、平均/P99 延迟与精确线程堆分配字节数基线测量。
 */
class RegressionBaselineAndContractTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String TEST_SECRET = "pulseim-baseline-secret-key-at-least-32-bytes-long";

    @Test
    void wireContractSnapshot_rtcSignalSerializesSnowflakeIdsAsStrings() throws Exception {
        // 回归护栏 [b302979]: 19 位雪花 ID 超过 JS Number.MAX_SAFE_INTEGER (2^53-1)，必须序列化为字符串
        long bigConvId = 1928374651928374651L;
        long bigFromId = 1928374651928374652L;
        long bigToId = 1928374651928374653L;

        RtcSignalPayload payload = RtcSignalPayload.builder()
                .callId("call-contract-1")
                .conversationId(bigConvId)
                .fromUserId(bigFromId)
                .toUserId(bigToId)
                .signalType("OFFER")
                .mediaType("VIDEO")
                .sdp("v=0")
                .build();

        String json = MAPPER.writeValueAsString(WsPacket.of(WsPacketType.RTC_SIGNAL, "req-1", payload));
        JsonNode root = MAPPER.readTree(json);
        assertEquals("RTC_SIGNAL", root.path("type").asText());
        assertEquals("req-1", root.path("requestId").asText());
        assertTrue(root.path("data").path("conversationId").isTextual(), "conversationId 必须序列化为 JSON 字符串");
        assertTrue(root.path("data").path("fromUserId").isTextual(), "fromUserId 必须序列化为 JSON 字符串");
        assertTrue(root.path("data").path("toUserId").isTextual(), "toUserId 必须序列化为 JSON 字符串");
        assertEquals(String.valueOf(bigConvId), root.path("data").path("conversationId").asText());

        // 往返反序列化精度无损
        RtcSignalPayload parsed = MAPPER.treeToValue(root.path("data"), RtcSignalPayload.class);
        assertEquals(bigConvId, parsed.getConversationId());
        assertEquals(bigFromId, parsed.getFromUserId());
        assertEquals(bigToId, parsed.getToUserId());
    }

    @Test
    void wireContractSnapshot_resultAndCorePayloadsStable() throws Exception {
        Result<ServerAckPayload> ok = Result.ok(ServerAckPayload.builder()
                .clientMsgId("c-1").msgId(1001L).conversationId(2002L).seq(42L).build());
        JsonNode okNode = MAPPER.readTree(MAPPER.writeValueAsString(ok));
        assertEquals(200, okNode.path("code").asInt());
        assertEquals("ok", okNode.path("message").asText());
        assertEquals(42L, okNode.path("data").path("seq").asLong());

        ChatPushPayload push = ChatPushPayload.builder()
                .msgId(1001L).conversationId(2002L).senderId(3003L).seq(42L)
                .msgType("TEXT").content("hello").atUserIds(List.of("3004")).status(1).createdAt(1700000000000L)
                .build();
        JsonNode pushNode = MAPPER.readTree(MAPPER.writeValueAsString(WsPacket.of(WsPacketType.CHAT_PUSH, push)));
        assertEquals("CHAT_PUSH", pushNode.path("type").asText());
        assertEquals("TEXT", pushNode.path("data").path("msgType").asText());
        assertEquals("3004", pushNode.path("data").path("atUserIds").get(0).asText());

        // ErrorCode 数值冻结契约
        assertEquals(200, ErrorCode.OK.getCode());
        assertEquals(4000, ErrorCode.BAD_REQUEST.getCode());
        assertEquals(4010, ErrorCode.UNAUTHORIZED.getCode());
        assertEquals(4030, ErrorCode.FORBIDDEN.getCode());
        assertEquals(4040, ErrorCode.NOT_FOUND.getCode());
        assertEquals(4290, ErrorCode.RATE_LIMITED.getCode());
        assertEquals(4291, ErrorCode.AGENT_QUOTA_EXCEEDED.getCode());
        assertEquals(5000, ErrorCode.INTERNAL_ERROR.getCode());
    }

    @Test
    void regressionGuardrail_cryptoDomainSeparationAndLegacyCompat() {
        // [541d205] 用户明文恰好以 ENC1:/ENC2: 开头时，必须无条件再加密，不可被跳过导致解密剥离用户输入
        String tricky = "ENC2:user-literal-message";
        String stored = SecretCryptoUtil.encryptAtRest(tricky, TEST_SECRET, "conv:88");
        assertTrue(stored.startsWith(SecretCryptoUtil.AT_REST_PREFIX));
        assertNotEquals(tricky, stored);
        assertEquals(tricky, SecretCryptoUtil.decryptAtRest(stored, TEST_SECRET, "conv:88"));

        // 历史 ENC1 密文必须持续可读
        String legacyStored = SecretCryptoUtil.LEGACY_AT_REST_PREFIX + SecretCryptoUtil.encrypt("legacy-plain", TEST_SECRET);
        assertEquals("legacy-plain", SecretCryptoUtil.decryptAtRest(legacyStored, TEST_SECRET, "conv:88"));

        // BYOK2 userId AAD 绑定：跨用户移植密文必须解密失败
        String byok = SecretCryptoUtil.encryptByok("sk-secret-key-9999", TEST_SECRET, 100L);
        assertEquals("sk-secret-key-9999", SecretCryptoUtil.decryptByok(byok, TEST_SECRET, 100L));
        assertThrows(IllegalStateException.class, () -> SecretCryptoUtil.decryptByok(byok, TEST_SECRET, 101L));

        // 常量时间比对
        assertTrue(SecretCryptoUtil.constantTimeEquals("abc123", "abc123"));
        assertFalse(SecretCryptoUtil.constantTimeEquals("abc123", "abc124"));
        assertFalse(SecretCryptoUtil.constantTimeEquals(null, "abc123"));
    }

    @Test
    void regressionGuardrail_ssrfBlocksAllReservedRangesAndAliases() throws Exception {
        for (String blocked : List.of(
                "http://127.0.0.1/v1",
                "http://localhost/v1",
                "http://metadata.google.internal/computeMetadata",
                "http://169.254.169.254/latest/meta-data",
                "http://100.100.100.200/latest/meta-data",
                "http://10.0.0.1/v1",
                "http://172.16.0.1/v1",
                "http://192.168.1.1/v1",
                "http://[::1]/v1",
                "http://[::ffff:127.0.0.1]/v1",
                "http://[fc00::1]/v1",
                "http://0x7f000001/v1",
                "http://2130706433/v1",
                "https://user:pass@api.openai.com/v1",
                "https://api.openai.com/v1?foo=bar"
        )) {
            assertThrows(IllegalArgumentException.class,
                    () -> OutboundUrlGuard.validateExternalBaseUrl(blocked, false, false),
                    "应当拦截高危地址: " + blocked);
        }
        assertFalse(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByAddress(new byte[]{8, 8, 8, 8})));
        assertTrue(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByAddress(new byte[]{100, 100, 100, (byte) 200})));
    }

    @Test
    void benchmarkBaseline_imCommonHotPaths() {
        ThreadMXBean tmxb = (ThreadMXBean) ManagementFactory.getThreadMXBean();
        long tid = Thread.currentThread().threadId();

        // 1. Cold-start measurements
        long t0 = System.nanoTime();
        String coldEnc = SecretCryptoUtil.encryptAtRest("hello pulseim baseline payload 脉信", TEST_SECRET, "conv:1001");
        String coldDec = SecretCryptoUtil.decryptAtRest(coldEnc, TEST_SECRET, "conv:1001");
        long cryptoColdUs = (System.nanoTime() - t0) / 1000;
        assertEquals("hello pulseim baseline payload 脉信", coldDec);

        JwtTokenUtil jwt = new JwtTokenUtil(TEST_SECRET, 3600);
        long t1 = System.nanoTime();
        String token = jwt.generateToken(10001L, "alice", 2, "dev-mac-1", "DESKTOP");
        Claims c = jwt.parseAndValidate(token);
        long jwtColdUs = (System.nanoTime() - t1) / 1000;
        assertEquals("10001", c.getSubject());

        // Warmup
        for (int i = 0; i < 400; i++) {
            String e = SecretCryptoUtil.encryptAtRest("warmup-message-" + i, TEST_SECRET, "conv:1");
            SecretCryptoUtil.decryptAtRest(e, TEST_SECRET, "conv:1");
            jwt.parseAndValidate(token);
            SecretCryptoUtil.hmacSha256Hex("20261226/file.png|1799999999", TEST_SECRET);
            try {
                OutboundUrlGuard.validateExternalBaseUrl("http://100.100.100.200/v1", false, false);
            } catch (IllegalArgumentException ignored) {
            }
        }

        // Steady-state benchmark: Crypto roundtrip (2,000 ops)
        measure("SecretCrypto.atRestRoundtrip", 2000, tmxb, tid, () -> {
            String e = SecretCryptoUtil.encryptAtRest("脉信分布式消息热路径测试载荷-1234567890", TEST_SECRET, "conv:999");
            String d = SecretCryptoUtil.decryptAtRest(e, TEST_SECRET, "conv:999");
            if (d.isEmpty()) throw new AssertionError();
        });

        // Steady-state benchmark: JWT parseAndValidate (4,000 ops)
        measure("JwtTokenUtil.parseAndValidate", 4000, tmxb, tid, () -> {
            Claims claims = jwt.parseAndValidate(token);
            if (claims.getSubject() == null) throw new AssertionError();
        });

        // Steady-state benchmark: HMAC-SHA256 signing (4,000 ops)
        measure("SecretCrypto.hmacSha256Hex", 4000, tmxb, tid, () -> {
            String sig = SecretCryptoUtil.hmacSha256Hex("20261226/abc123.png|1799999999", TEST_SECRET);
            if (sig.length() != 64) throw new AssertionError();
        });

        // Steady-state benchmark: OutboundUrlGuard literal IPv4 check (5,000 ops)
        measure("OutboundUrlGuard.literalIpCheck", 5000, tmxb, tid, () -> {
            try {
                OutboundUrlGuard.validateExternalBaseUrl("http://192.168.1.10/v1", false, false);
            } catch (IllegalArgumentException ignored) {
            }
        });

        System.out.printf("[BASELINE-COLD] cryptoColdUs=%d us, jwtColdUs=%d us%n", cryptoColdUs, jwtColdUs);
    }

    private static void measure(String name, int iters, ThreadMXBean tmxb, long tid, Runnable op) {
        long[] times = new long[iters];
        long allocBefore = tmxb.getThreadAllocatedBytes(tid);
        for (int i = 0; i < iters; i++) {
            long s = System.nanoTime();
            op.run();
            times[i] = System.nanoTime() - s;
        }
        long allocDelta = tmxb.getThreadAllocatedBytes(tid) - allocBefore;
        Arrays.sort(times);
        long sum = 0;
        for (long v : times) sum += v;
        double avgUs = (sum / (double) iters) / 1000.0;
        double p50Us = times[iters / 2] / 1000.0;
        double p99Us = times[(int) (iters * 0.99)] / 1000.0;
        long bytesPerOp = allocDelta / iters;
        System.out.printf("[BASELINE-BENCH] %-34s iters=%d avg=%.2f us p50=%.2f us p99=%.2f us alloc=%d B/op%n",
                name, iters, avgUs, p50Us, p99Us, bytesPerOp);
    }
}
