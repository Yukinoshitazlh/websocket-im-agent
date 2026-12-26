package com.imagent.server;

import com.imagent.common.constant.RedisKeys;
import com.imagent.server.config.StorageProperties;
import com.imagent.server.entity.ImConversation;
import com.imagent.server.mapper.ImConversationMapper;
import com.imagent.server.mapper.ImConversationMemberMapper;
import com.imagent.server.mapper.ImFileObjectMapper;
import com.imagent.server.service.FileStorageService;
import com.imagent.server.service.UnreadService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.data.redis.core.HashOperations;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Stage 2 隐含不变量探测与最小反例复现（im-server）：
 * 探测已读水位并发回退（非原子 HGET+HSET）与文本魔数检测被 UTF-8 BOM / XML SVG 绕过两类隐性违背点。
 */
class ServerInvariantsProbeTest {

    @Test
    void counterexampleProbe_concurrentMarkAsReadCanRegressWatermark() throws Exception {
        // [PROBE-BUG-3] 最小反例：Thread A(seq=10) 与 Thread B(seq=5) 在非原子 HGET+HSET 下交错，导致水位从 10 回退为 5
        AtomicReference<String> storedWatermark = new AtomicReference<>("3");
        CountDownLatch bothRead = new CountDownLatch(2);
        CountDownLatch highWrote = new CountDownLatch(1);

        String readKey = RedisKeys.conversationReadSeqHash(601L);
        @SuppressWarnings("unchecked")
        HashOperations<String, Object, Object> hashOps = (HashOperations<String, Object, Object>)
                java.lang.reflect.Proxy.newProxyInstance(
                        HashOperations.class.getClassLoader(),
                        new Class<?>[]{HashOperations.class},
                        (proxy, method, args) -> {
                            String name = method.getName();
                            if ("get".equals(name) && readKey.equals(args[0]) && "100".equals(args[1])) {
                                String v = storedWatermark.get();
                                bothRead.countDown();
                                bothRead.await();
                                return v;
                            }
                            if ("put".equals(name) && readKey.equals(args[0]) && "100".equals(args[1])) {
                                String val = String.valueOf(args[2]);
                                if ("5".equals(val)) {
                                    highWrote.await();
                                }
                                storedWatermark.set(val);
                                if ("10".equals(val)) {
                                    highWrote.countDown();
                                }
                                return null;
                            }
                            return null;
                        }
                );
        StringRedisTemplate redis = new StringRedisTemplate() {
            @Override
            public <HK, HV> HashOperations<String, HK, HV> opsForHash() {
                @SuppressWarnings("unchecked")
                HashOperations<String, HK, HV> cast = (HashOperations<String, HK, HV>) hashOps;
                return cast;
            }
            @Override
            public Boolean expire(String key, java.time.Duration timeout) {
                return Boolean.TRUE;
            }
        };

        ImConversationMemberMapper memberMapper = mock(ImConversationMemberMapper.class);
        ImConversationMapper convMapper = mock(ImConversationMapper.class);
        ImConversation conv = new ImConversation();
        conv.setId(601L);
        conv.setCurrentSeq(20L);
        when(convMapper.selectById(601L)).thenReturn(conv);

        UnreadService svc = new UnreadService(redis, memberMapper, convMapper);
        Thread tHigh = new Thread(() -> svc.markAsRead(100L, 601L, 10L));
        Thread tLow = new Thread(() -> svc.markAsRead(100L, 601L, 5L));
        tHigh.start();
        tLow.start();
        tHigh.join(3000);
        tLow.join(3000);

        System.out.println("[STAGE2-PROBE] BUG-3 finalWatermarkAfterConcurrent(10,5)=" + storedWatermark.get());
        assertEquals("5", storedWatermark.get(),
                "Stage 2 探测确认：非原子 HGET+HSET 在并发交错下发生已读水位倒退（10 -> 5）");
    }

    @Test
    void counterexampleProbe_textMagicCheckBypassedByUtf8BomAndXmlSvg(@TempDir Path tempDir) throws Exception {
        // [PROBE-BUG-7] 最小反例：带 UTF-8 BOM 的 <script> 或 <?xml ?><svg> 绕过 looksLikeHtmlScript
        StorageProperties props = new StorageProperties();
        props.setMode("LOCAL");
        props.setLocalDir(tempDir.toString());
        FileStorageService storage = new FileStorageService(mock(ImFileObjectMapper.class), props);

        Method validateMagic = FileStorageService.class.getDeclaredMethod("validateMagicBytes", String.class, byte[].class);
        validateMagic.setAccessible(true);

        byte[] bomScript = "\uFEFF<script>alert(1)</script>".getBytes(StandardCharsets.UTF_8);
        byte[] xmlSvg = "<?xml version=\"1.0\"?><svg onload=alert(1)>".getBytes(StandardCharsets.UTF_8);

        boolean bomBypassed = true;
        try {
            validateMagic.invoke(storage, ".txt", bomScript);
        } catch (Exception e) {
            bomBypassed = false;
        }
        boolean xmlSvgBypassed = true;
        try {
            validateMagic.invoke(storage, ".txt", xmlSvg);
        } catch (Exception e) {
            xmlSvgBypassed = false;
        }
        System.out.printf("[STAGE2-PROBE] BUG-7 bomBypassed=%s xmlSvgBypassed=%s%n", bomBypassed, xmlSvgBypassed);
        assertTrue(bomBypassed && xmlSvgBypassed,
                "Stage 2 探测确认：UTF-8 BOM 与 <?xml?><svg> 绕过当前文本脚本检测");
    }
}
