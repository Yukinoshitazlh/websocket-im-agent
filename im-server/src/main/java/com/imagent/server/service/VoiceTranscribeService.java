package com.imagent.server.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.security.OutboundUrlGuard;
import com.imagent.server.entity.ImMessage;
import com.imagent.server.mapper.ImMessageMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 语音消息转文字服务：
 * 1. 若消息 extra 中已缓存 transcript（录音实时识别或历史转写结果），直接毫秒级返回；
 * 2. 否则调用 OpenAI 兼容 /audio/transcriptions（优先读取 STT_API_URL/STT_API_KEY，其次尝试用户 BYOK）转写并持久化回写 extra。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class VoiceTranscribeService {

    private static final HttpClient HTTP = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();

    private record SttTarget(String endpoint, String apiKey, boolean userProvided) {
    }

    private final ImMessageMapper messageMapper;
    private final ConversationService conversationService;
    private final FileStorageService fileStorageService;
    private final UserLlmConfigService userLlmConfigService;
    private final ObjectMapper objectMapper;

    @Value("${STT_API_URL:}")
    private String sttApiUrl;

    @Value("${STT_API_KEY:}")
    private String sttApiKey;

    @Value("${STT_MODEL:whisper-1}")
    private String sttModel;

    public String transcribe(Long userId, Long msgId) {
        ImMessage msg = messageMapper.selectById(msgId);
        if (msg == null) {
            throw new BizException(ErrorCode.NOT_FOUND, "消息不存在");
        }
        List<Long> memberIds = conversationService.listMemberIds(msg.getConversationId());
        if (!memberIds.contains(userId)) {
            throw new BizException(ErrorCode.FORBIDDEN, "无权访问该会话消息");
        }
        if (!"AUDIO".equalsIgnoreCase(msg.getMsgType())) {
            throw new BizException(ErrorCode.BAD_REQUEST, "仅支持语音消息转文字");
        }

        Map<String, Object> extraMap = parseExtraMap(msg.getExtra());
        Object cachedObj = extraMap.get("transcript");
        if (cachedObj instanceof String cached && !cached.isBlank()) {
            return cached.trim();
        }

        String audioUrl = extraMap.get("url") instanceof String u ? u : "";
        String fileName = extraMap.get("fileName") instanceof String f && !f.isBlank() ? f : "voice.webm";
        byte[] audioBytes = loadAudioBytes(audioUrl);
        if (audioBytes == null || audioBytes.length == 0) {
            throw new BizException(ErrorCode.BAD_REQUEST, "无法读取该语音音频文件");
        }

        SttTarget target = resolveSttTarget(userId);
        String model = (sttModel == null || sttModel.isBlank()) ? "whisper-1" : sttModel.trim();
        if (target == null) {
            throw new BizException(
                    ErrorCode.BAD_REQUEST,
                    "该历史语音未附带识别文本，且服务端未配置 STT_API_URL / STT_API_KEY；新录制的语音将自动支持即时转文字"
            );
        }
        if (target.userProvided()) {
            try {
                OutboundUrlGuard.validateExternalBaseUrl(target.endpoint(), false, true);
            } catch (IllegalArgumentException e) {
                throw new BizException(ErrorCode.BAD_REQUEST, e.getMessage());
            }
        }

        String transcript = callOpenAiTranscription(target.endpoint(), target.apiKey(), model, fileName, audioBytes);
        if (transcript.isBlank()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "未识别出有效语音内容");
        }

        // 持久化回写 extra.transcript，后续双方再次点击转文字零延迟
        try {
            extraMap.put("transcript", transcript);
            ImMessage patch = new ImMessage();
            patch.setId(msg.getId());
            patch.setExtra(objectMapper.writeValueAsString(extraMap));
            messageMapper.updateById(patch);
        } catch (Exception e) {
            log.warn("回写语音转写缓存失败: msgId={}, err={}", msgId, e.getMessage());
        }
        return transcript;
    }

    private Map<String, Object> parseExtraMap(String extra) {
        if (extra == null || extra.isBlank()) {
            return new LinkedHashMap<>();
        }
        try {
            return objectMapper.readValue(extra, new TypeReference<>() {});
        } catch (Exception e) {
            return new LinkedHashMap<>();
        }
    }

    private byte[] loadAudioBytes(String url) {
        if (url == null || url.isBlank()) {
            return null;
        }
        try {
            String pathPart = url;
            int qIdx = pathPart.indexOf('?');
            if (qIdx >= 0) {
                pathPart = pathPart.substring(0, qIdx);
            }
            if (pathPart.startsWith("/uploads/")) {
                String rel = pathPart.substring("/uploads/".length());
                String[] parts = rel.split("/", 2);
                if (parts.length == 2) {
                    Path local = fileStorageService.resolveLocalFile(parts[0], parts[1]);
                    if (Files.exists(local)) {
                        return Files.readAllBytes(local);
                    }
                }
            }
        } catch (Exception e) {
            log.warn("读取本地语音文件失败: url={}, err={}", url, e.getMessage());
        }
        return null;
    }

    /**
     * 成对原子解析 (endpoint, apiKey)，杜绝服务端 STT_API_KEY 与用户 BYOK Base URL 交叉混用导致密钥泄露。
     */
    private SttTarget resolveSttTarget(Long userId) {
        boolean hasServerUrl = sttApiUrl != null && !sttApiUrl.isBlank();
        boolean hasServerKey = sttApiKey != null && !sttApiKey.isBlank();
        if (hasServerUrl && hasServerKey) {
            String clean = sttApiUrl.trim().replaceAll("/+$", "");
            String endpoint = clean.endsWith("/audio/transcriptions") ? clean : clean + "/audio/transcriptions";
            return new SttTarget(endpoint, sttApiKey.trim(), false);
        }
        UserLlmConfigService.ResolvedLlmConfig byok = userLlmConfigService.resolveActiveConfig(userId);
        if (byok != null
                && byok.baseUrl() != null && !byok.baseUrl().isBlank()
                && byok.apiKey() != null && !byok.apiKey().isBlank()) {
            String clean = byok.baseUrl().trim().replaceAll("/+$", "");
            String endpoint = clean.endsWith("/audio/transcriptions") ? clean : clean + "/audio/transcriptions";
            return new SttTarget(endpoint, byok.apiKey().trim(), true);
        }
        return null;
    }

    private String callOpenAiTranscription(String endpoint, String apiKey, String model, String fileName, byte[] audioBytes) {
        try {
            String boundary = "----PulseImStt" + UUID.randomUUID().toString().replace("-", "");
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            writeFormField(body, boundary, "model", model);
            writeFormField(body, boundary, "language", "zh");
            writeFileField(body, boundary, "file", fileName, "audio/webm", audioBytes);
            body.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));

            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(endpoint))
                    .timeout(Duration.ofSeconds(30))
                    .header("Authorization", "Bearer " + apiKey)
                    .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(body.toByteArray()))
                    .build();

            HttpResponse<String> resp = HTTP.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
                log.warn("STT 接口返回非 2xx: status={}, endpoint={}", resp.statusCode(), endpoint);
                throw new BizException(
                        ErrorCode.BAD_REQUEST,
                        "当前配置的模型接口不支持语音转写（HTTP " + resp.statusCode() + "），请配置兼容 Whisper 的 STT_API_URL 或使用新录制的语音"
                );
            }
            JsonNode root = objectMapper.readTree(resp.body());
            return root.path("text").asText("").trim();
        } catch (BizException be) {
            throw be;
        } catch (Exception e) {
            log.warn("调用 STT 转写异常: err={}", e.getMessage());
            throw new BizException(ErrorCode.BAD_REQUEST, "语音转文字服务暂时不可用，请稍后重试");
        }
    }

    private static void writeFormField(ByteArrayOutputStream out, String boundary, String name, String value) throws Exception {
        String part = "--" + boundary + "\r\n"
                + "Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n"
                + value + "\r\n";
        out.write(part.getBytes(StandardCharsets.UTF_8));
    }

    private static void writeFileField(ByteArrayOutputStream out, String boundary, String name, String fileName,
                                       String contentType, byte[] bytes) throws Exception {
        String safeFileName = (fileName == null ? "voice.webm" : fileName)
                .replaceAll("[\\r\\n\"\\\\]", "_")
                .trim();
        if (safeFileName.isEmpty()) {
            safeFileName = "voice.webm";
        }
        String header = "--" + boundary + "\r\n"
                + "Content-Disposition: form-data; name=\"" + name + "\"; filename=\"" + safeFileName + "\"\r\n"
                + "Content-Type: " + contentType + "\r\n\r\n";
        out.write(header.getBytes(StandardCharsets.UTF_8));
        out.write(bytes);
        out.write("\r\n".getBytes(StandardCharsets.UTF_8));
    }
}
