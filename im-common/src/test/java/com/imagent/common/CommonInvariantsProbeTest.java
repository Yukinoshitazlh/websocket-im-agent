package com.imagent.common;

import com.imagent.common.security.OutboundUrlGuard;
import com.imagent.common.security.SecretCryptoUtil;
import org.junit.jupiter.api.Test;

import java.net.InetAddress;
import java.util.Random;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Stage 2 隐含不变量探测与最小反例复现（im-common）：
 * - 属性测试验证加解密往返与域隔离不变量；
 * - 最小反例探测 OutboundUrlGuard 在多尾点、混合进制 IP 与特殊 IPv6/TEST-NET 网段上的真实边界违背点（留待 Stage 5 修复）。
 */
class CommonInvariantsProbeTest {

    private static final String SECRET = "pulseim-invariant-probe-secret-32-bytes!!";

    @Test
    void propertyInvariant_cryptoRoundtripPreservesArbitraryUtf8AndPrefixes() {
        Random rnd = new Random(20261226L);
        String[] trickyPrefixes = {"", "ENC1:", "ENC2:", "BYOK2:", "\uFEFF", "\0", "\n\r\t"};
        for (int i = 0; i < 150; i++) {
            String prefix = trickyPrefixes[i % trickyPrefixes.length];
            int len = rnd.nextInt(96);
            StringBuilder sb = new StringBuilder(prefix);
            for (int j = 0; j < len; j++) {
                int cp = switch (j % 4) {
                    case 0 -> 0x4E00 + rnd.nextInt(500); // 中文
                    case 1 -> 0x1F600 + rnd.nextInt(40); // Emoji 代理对
                    case 2 -> 32 + rnd.nextInt(95);      // ASCII
                    default -> rnd.nextInt(32);          // 控制字符
                };
                sb.appendCodePoint(cp);
            }
            String plain = sb.toString();
            String aad = "conv:" + (i + 1);
            String enc = SecretCryptoUtil.encryptAtRest(plain, SECRET, aad);
            if (!plain.isEmpty()) {
                assertTrue(enc.startsWith(SecretCryptoUtil.AT_REST_PREFIX));
                assertNotEquals(plain, enc);
            }
            assertEquals(plain, SecretCryptoUtil.decryptAtRest(enc, SECRET, aad));
        }
    }

    @Test
    void regressionFix_bug2_ssrfBlocksSpecialIpv6TunnelsTestNetsZoneIdsAndMixedRadixIpv4() throws Exception {
        // [FIX-BUG-2] NAT64 / 6to4 / Teredo / Documentation / Discard / IPv4-translated / Benchmarking / ORCHID / Site-Local / TEST-NET-2 & 3
        String[] blockedIps = {
                "64:ff9b::7f00:1",
                "64:ff9b:1::1",
                "2002:7f00:0001::1",
                "2001:0:4136:e378:8000:63bf:3fff:fdd2",
                "2001:db8::1",
                "2001:2::1",
                "2001:20::1",
                "100::1",
                "fec0::1",
                "::ffff:0:7f00:1"
        };
        for (String ip : blockedIps) {
            assertTrue(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByName(ip)),
                    "必须拦截保留/隧道 IPv6 地址: " + ip);
        }
        assertTrue(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByAddress(new byte[]{(byte) 198, 51, 100, 1})));
        assertTrue(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByAddress(new byte[]{(byte) 203, 0, 113, 1})));
        assertTrue(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByAddress(new byte[]{(byte) 192, 88, 99, 1})));

        // 公网 IPv4 / IPv6 仍正常放行
        assertFalse(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByAddress(new byte[]{8, 8, 8, 8})));
        assertFalse(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByAddress(new byte[]{1, 1, 1, 1})));
        assertFalse(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByName("2606:4700:4700::1111")));
        assertFalse(OutboundUrlGuard.isPrivateOrReservedAddress(InetAddress.getByName("2001:4860:4860::8888")));

        // URL 级拦截：混合进制 IPv4、IPv6 Zone ID、多尾点与隧道字面量
        assertThrows(IllegalArgumentException.class, () -> OutboundUrlGuard.validateExternalBaseUrl("https://127.0x0.0.1/v1", true, false));
        assertThrows(IllegalArgumentException.class, () -> OutboundUrlGuard.validateExternalBaseUrl("https://0x7f.0.0.1/v1", true, false));
        assertThrows(IllegalArgumentException.class, () -> OutboundUrlGuard.validateExternalBaseUrl("https://[fe80::1%25eth0]/v1", true, false));
        assertThrows(IllegalArgumentException.class, () -> OutboundUrlGuard.validateExternalBaseUrl("https://[64:ff9b::7f00:1]/v1", true, false));
        assertThrows(IllegalArgumentException.class, () -> OutboundUrlGuard.validateExternalBaseUrl("https://[2002:7f00:1::1]/v1", true, false));
        assertThrows(IllegalArgumentException.class, () -> OutboundUrlGuard.validateExternalBaseUrl("https://198.51.100.1/v1", true, false));
        assertThrows(IllegalArgumentException.class, () -> OutboundUrlGuard.validateExternalBaseUrl("https://localhost../v1", true, false));
    }
}
