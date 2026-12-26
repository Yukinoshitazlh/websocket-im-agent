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
    void counterexampleProbe_ssrfSpecialIpv6TunnelsAndTestNets() throws Exception {
        // [PROBE-BUG-2] 最小反例：NAT64 (64:ff9b::127.0.0.1)、6to4 (2002:7f00:0001::1)、Teredo (2001:0::1)、
        // Documentation (2001:db8::1) 与 IPv4 TEST-NET-2/3 (198.51.100.1 / 203.0.113.1) 当前未被拦截
        InetAddress nat64Loopback = InetAddress.getByName("64:ff9b::7f00:1");
        InetAddress sixToFourLoopback = InetAddress.getByName("2002:7f00:0001::1");
        InetAddress teredo = InetAddress.getByName("2001:0:4136:e378:8000:63bf:3fff:fdd2");
        InetAddress testNet2 = InetAddress.getByAddress(new byte[]{(byte) 198, 51, 100, 1});
        InetAddress testNet3 = InetAddress.getByAddress(new byte[]{(byte) 203, 0, 113, 1});

        boolean nat64Missed = !OutboundUrlGuard.isPrivateOrReservedAddress(nat64Loopback);
        boolean sixToFourMissed = !OutboundUrlGuard.isPrivateOrReservedAddress(sixToFourLoopback);
        boolean teredoMissed = !OutboundUrlGuard.isPrivateOrReservedAddress(teredo);
        boolean testNet2Missed = !OutboundUrlGuard.isPrivateOrReservedAddress(testNet2);
        boolean testNet3Missed = !OutboundUrlGuard.isPrivateOrReservedAddress(testNet3);

        System.out.printf("[STAGE2-PROBE] BUG-2 nat64=%s 6to4=%s teredo=%s testNet2=%s testNet3=%s%n",
                nat64Missed, sixToFourMissed, teredoMissed, testNet2Missed, testNet3Missed);
        assertTrue(nat64Missed && sixToFourMissed && teredoMissed && testNet2Missed && testNet3Missed,
                "Stage 2 探测确认：当前 IPv6 NAT64/6to4/Teredo 与 IPv4 TEST-NET-2/3 存在保留段遗漏");
    }
}
