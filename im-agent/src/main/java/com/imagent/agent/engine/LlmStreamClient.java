package com.imagent.agent.engine;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.agent.config.AgentProperties;
import com.imagent.agent.tool.CreateGroupReminderTool;
import com.imagent.common.security.OutboundUrlGuard;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.Disposable;

import java.net.URI;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

/**
 * 双模流式 LLM 客户端：
 * 1. 配置了 LLM_API_KEY：通过 WebClient 对接 OpenAI 兼容流式 SSE 接口（支持 DeepSeek / 通义千问 / OpenAI 等），
 *    完整支持原生 Function Calling、TTFT 首字延迟统计与 Disposable 毫秒级中断；
 * 2. 未配置 LLM_API_KEY：自动启用本地仿真流式模式，仍会真实触发群聊检索工具、人机审批挂起/恢复与流式打断。
 */
@Slf4j
@Component
public class LlmStreamClient {

    private static final DateTimeFormatter REMIND_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final String SSE_END_MARKER = "\0__PULSEIM_SSE_END__";
    private static final int MAX_STREAM_TEXT_CHARS = 65536;
    private static final int MAX_TOOL_ARGS_CHARS = 16384;

    private final WebClient llmWebClient;
    private final AgentProperties properties;
    private final ActiveTaskRegistry activeTaskRegistry;
    private final ObjectMapper objectMapper;

    public LlmStreamClient(@Qualifier("llmWebClient") WebClient llmWebClient,
                           AgentProperties properties,
                           ActiveTaskRegistry activeTaskRegistry,
                           ObjectMapper objectMapper) {
        this.llmWebClient = llmWebClient;
        this.properties = properties;
        this.activeTaskRegistry = activeTaskRegistry;
        this.objectMapper = objectMapper;
    }

    /** 可选的每任务自定义大模型配置（用户 BYOK） */
    public record LlmOverride(String baseUrl, String apiKey, String model) {
        public boolean hasApiKey() {
            return apiKey != null && !apiKey.isBlank();
        }
    }

    public LlmTurnResult streamTurn(Long taskId,
                                    List<Map<String, Object>> messages,
                                    List<AgentTool> tools,
                                    Consumer<String> onDelta) {
        return streamTurn(taskId, messages, tools, null, onDelta);
    }

    public LlmTurnResult streamTurn(Long taskId,
                                    List<Map<String, Object>> messages,
                                    List<AgentTool> tools,
                                    LlmOverride override,
                                    Consumer<String> onDelta) {
        String effectiveApiKey = (override != null && override.hasApiKey())
                ? override.apiKey().trim()
                : properties.getLlmApiKey();
        if (effectiveApiKey == null || effectiveApiKey.isBlank()) {
            return simulateStreamTurn(taskId, messages, onDelta);
        }
        String effectiveBaseUrl = (override != null && override.baseUrl() != null && !override.baseUrl().isBlank())
                ? override.baseUrl().trim()
                : properties.getLlmBaseUrl();
        String effectiveModel = (override != null && override.model() != null && !override.model().isBlank())
                ? override.model().trim()
                : properties.getLlmModel();
        return callOpenAiCompatibleStream(taskId, messages, tools, effectiveBaseUrl, effectiveApiKey, effectiveModel, onDelta);
    }

    private LlmTurnResult callOpenAiCompatibleStream(Long taskId,
                                                     List<Map<String, Object>> messages,
                                                     List<AgentTool> tools,
                                                     String baseUrl,
                                                     String apiKey,
                                                     String model,
                                                     Consumer<String> onDelta) {
        long startNs = System.nanoTime();
        // 强制校验出网地址防 SSRF 与 DNS Rebinding（尤其针对用户自定义 BYOK Base URL）
        boolean isCustomByok = !baseUrl.equals(properties.getLlmBaseUrl());
        if (isCustomByok) {
            OutboundUrlGuard.validateExternalBaseUrl(baseUrl, false, true);
        }

        StringBuilder textBuf = new StringBuilder();
        StringBuilder toolArgsBuf = new StringBuilder();
        AtomicReference<String> toolCallIdRef = new AtomicReference<>();
        AtomicReference<String> toolNameRef = new AtomicReference<>();
        AtomicReference<Integer> ttftRef = new AtomicReference<>();
        AtomicReference<Throwable> errorRef = new AtomicReference<>();
        BlockingQueue<String> chunkQueue = new LinkedBlockingQueue<>(2048);
        AtomicBoolean streamEnded = new AtomicBoolean(false);
        Runnable signalStreamEnd = () -> {
            streamEnded.set(true);
            // 即使有界队列已满导致 offer 返回 false，消费循环也会在排空后通过 streamEnded 无损终止
            chunkQueue.offer(SSE_END_MARKER);
        };

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", model);
        body.put("messages", messages);
        body.put("stream", true);
        if (tools != null && !tools.isEmpty()) {
            body.put("tools", buildOpenAiToolsSpec(tools));
        }

        int baseEnd = baseUrl.length();
        while (baseEnd > 0 && baseUrl.charAt(baseEnd - 1) == '/') {
            baseEnd--;
        }
        URI endpointUri = URI.create(baseUrl.substring(0, baseEnd) + "/chat/completions");

        // Netty NIO 线程仅将 SSE 原始数据入队，所有解析、Redis/DB/MQ 推送全部在当前虚拟工作线程顺序执行：
        // 1. 绝不阻塞 Reactor Netty EventLoop；2. 消除 StringBuilder 跨线程数据竞争。
        Disposable disposable = llmWebClient.post()
                .uri(endpointUri)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.TEXT_EVENT_STREAM)
                .bodyValue(body)
                .retrieve()
                .bodyToFlux(new ParameterizedTypeReference<ServerSentEvent<String>>() {})
                .timeout(Duration.ofSeconds(properties.getStepTimeoutSeconds()))
                .doFinally(signalType -> signalStreamEnd.run())
                .subscribe(
                        sse -> {
                            String data = sse.data();
                            if (data == null || data.isBlank()) {
                                return;
                            }
                            if ("[DONE]".equals(data.trim())) {
                                signalStreamEnd.run();
                                return;
                            }
                            if (!chunkQueue.offer(data)) {
                                log.warn("SSE 接收队列饱和，丢弃过载分片: taskId={}", taskId);
                            }
                        },
                        err -> {
                            errorRef.compareAndSet(null, err);
                            signalStreamEnd.run();
                        },
                        signalStreamEnd
                );

        Disposable cancelHandle = disposableOf(() -> {
            if (!disposable.isDisposed()) {
                disposable.dispose();
            }
            streamEnded.set(true);
            chunkQueue.clear();
            chunkQueue.offer(SSE_END_MARKER);
        });
        activeTaskRegistry.attachStream(taskId, cancelHandle);

        // 区分单块空闲超时（stepTimeoutSeconds）与整轮总上限（至少 180s），避免正常长回答在 35s 被强行腰斩
        long idleTimeoutSec = Math.max(10L, properties.getStepTimeoutSeconds());
        long idleTimeoutMs = TimeUnit.SECONDS.toMillis(idleTimeoutSec);
        long totalDeadlineNs = startNs + TimeUnit.SECONDS.toNanos(Math.max(180L, idleTimeoutSec * 6L));
        long lastDataNs = startNs;
        boolean interrupted = false;

        try {
            while (true) {
                if (activeTaskRegistry.isCancelled(taskId)) {
                    cancelHandle.dispose();
                    break;
                }
                if (streamEnded.get() && chunkQueue.isEmpty()) {
                    break;
                }
                long nowNs = System.nanoTime();
                long remainingNs = totalDeadlineNs - nowNs;
                if (remainingNs <= 0L) {
                    cancelHandle.dispose();
                    throw new RuntimeException("大模型流式响应总耗时超限");
                }
                long remainingIdleMs = idleTimeoutMs - TimeUnit.NANOSECONDS.toMillis(nowNs - lastDataNs);
                if (remainingIdleMs <= 0L) {
                    cancelHandle.dispose();
                    throw new RuntimeException("大模型流式响应超时");
                }
                long waitMs = Math.min(200L, Math.min(remainingIdleMs, TimeUnit.NANOSECONDS.toMillis(remainingNs) + 1L));
                String data = chunkQueue.poll(Math.max(1L, waitMs), TimeUnit.MILLISECONDS);
                if (data == null) {
                    if (streamEnded.get() && chunkQueue.isEmpty()) {
                        break;
                    }
                    continue;
                }
                if (SSE_END_MARKER.equals(data)) {
                    break;
                }
                lastDataNs = System.nanoTime();
                if (activeTaskRegistry.isCancelled(taskId)) {
                    cancelHandle.dispose();
                    break;
                }
                parseSseChunk(data, startNs, ttftRef, textBuf, toolCallIdRef, toolNameRef, toolArgsBuf, errorRef, onDelta);
                if (errorRef.get() != null) {
                    cancelHandle.dispose();
                    break;
                }
                if (textBuf.length() >= MAX_STREAM_TEXT_CHARS) {
                    log.warn("单轮输出超过最大字符上限，已安全截断: taskId={}", taskId);
                    cancelHandle.dispose();
                    break;
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            interrupted = true;
            cancelHandle.dispose();
        } finally {
            activeTaskRegistry.detachStream(taskId, cancelHandle);
            if (!disposable.isDisposed()) {
                disposable.dispose();
            }
        }

        boolean aborted = interrupted || activeTaskRegistry.isCancelled(taskId);
        if (!aborted && errorRef.get() != null) {
            throw new RuntimeException("调用大模型接口失败: " + errorRef.get().getMessage(), errorRef.get());
        }

        String finalText = textBuf.toString();
        return LlmTurnResult.builder()
                .text(finalText)
                .toolCallId(toolCallIdRef.get())
                .toolCallName(toolNameRef.get())
                .toolCallArgumentsJson(toolArgsBuf.toString())
                .aborted(aborted)
                .ttftMs(ttftRef.get())
                .promptTokens(estimateTokens(messages.toString()))
                .completionTokens(estimateTokens(finalText + toolArgsBuf))
                .build();
    }

    private void parseSseChunk(String data,
                               long startNs,
                               AtomicReference<Integer> ttftRef,
                               StringBuilder textBuf,
                               AtomicReference<String> toolCallIdRef,
                               AtomicReference<String> toolNameRef,
                               StringBuilder toolArgsBuf,
                               AtomicReference<Throwable> errorRef,
                               Consumer<String> onDelta) {
        try {
            JsonNode root = objectMapper.readTree(data);
            if (root.has("error") && !root.get("error").isNull()) {
                String upstreamMsg = root.path("error").path("message").asText(root.get("error").toString());
                errorRef.compareAndSet(null, new RuntimeException("上游模型返回错误: " + upstreamMsg));
                return;
            }
            JsonNode choices = root.path("choices");
            if (!choices.isArray() || choices.isEmpty()) {
                return;
            }
            JsonNode delta = choices.get(0).path("delta");
            if (delta.hasNonNull("content")) {
                String chunk = delta.get("content").asText("");
                if (!chunk.isEmpty()) {
                    ttftRef.compareAndSet(null, (int) ((System.nanoTime() - startNs) / 1_000_000L));
                    int remain = MAX_STREAM_TEXT_CHARS - textBuf.length();
                    if (remain > 0) {
                        String safeChunk = chunk.length() > remain ? chunk.substring(0, remain) : chunk;
                        textBuf.append(safeChunk);
                        onDelta.accept(safeChunk);
                    }
                }
            }
            JsonNode toolCalls = delta.path("tool_calls");
            if (toolCalls.isArray() && !toolCalls.isEmpty()) {
                for (JsonNode tc : toolCalls) {
                    // 仅累积 index == 0 的首个工具调用，防止模型返回并行多工具调用时参数被拼接损坏 JSON
                    if (tc.path("index").asInt(0) != 0) {
                        continue;
                    }
                    if (tc.hasNonNull("id") && toolCallIdRef.get() == null) {
                        String id = tc.get("id").asText("").trim();
                        if (!id.isEmpty()) {
                            toolCallIdRef.set(id);
                        }
                    }
                    JsonNode fn = tc.path("function");
                    if (fn.hasNonNull("name") && toolNameRef.get() == null) {
                        String name = fn.get("name").asText("").trim();
                        if (!name.isEmpty()) {
                            toolNameRef.set(name);
                        }
                    }
                    if (fn.hasNonNull("arguments") && toolArgsBuf.length() < MAX_TOOL_ARGS_CHARS) {
                        toolArgsBuf.append(fn.get("arguments").asText(""));
                    }
                }
            }
        } catch (Exception e) {
            log.debug("忽略非标准 SSE 片段: {}", data);
        }
    }

    private List<Map<String, Object>> buildOpenAiToolsSpec(List<AgentTool> tools) {
        List<Map<String, Object>> result = new ArrayList<>();
        for (AgentTool tool : tools) {
            try {
                Map<String, Object> fn = new LinkedHashMap<>();
                fn.put("name", tool.name());
                fn.put("description", tool.description());
                fn.put("parameters", objectMapper.readValue(tool.parametersSchemaJson(), Map.class));
                result.add(Map.of("type", "function", "function", fn));
            } catch (Exception e) {
                log.warn("构建 Tool Schema 失败: {}", tool.name(), e);
            }
        }
        return result;
    }

    /**
     * 无 API Key 时的本地仿真流式推理：完整演练工具调用、权限隔离查库、审批挂起与实时打断
     */
    private LlmTurnResult simulateStreamTurn(Long taskId,
                                             List<Map<String, Object>> messages,
                                             Consumer<String> onDelta) {
        long startNs = System.nanoTime();
        Map<String, Object> lastMsg = messages.get(messages.size() - 1);
        String lastRole = String.valueOf(lastMsg.get("role"));

        // 情况 A：刚刚拿到工具执行结果（role = tool），流式总结输出
        if ("tool".equals(lastRole)) {
            String toolName = String.valueOf(lastMsg.getOrDefault("name", ""));
            String observation = String.valueOf(lastMsg.getOrDefault("content", ""));
            String reply;
            if ("create_group_reminder".equals(toolName)) {
                reply = observation;
            } else {
                reply = "已为你整理本会话相关记录：\n\n" + observation;
            }
            return emitSimulatedChunks(taskId, startNs, reply, onDelta);
        }

        // 情况 B：首次收到用户 Prompt，识别意图决定是否触发 Tool Calling
        String userPrompt = String.valueOf(lastMsg.getOrDefault("content", ""));
        if (userPrompt.startsWith("[SUMMARY_MODE:")) {
            return emitSimulatedChunks(taskId, startNs, buildSimulatedDigest(userPrompt), onDelta);
        }
        if (containsAny(userPrompt, "提醒", "日程", "闹钟", "开会", "通知")) {
            String cleaned = userPrompt
                    .replaceFirst("^\\s*\\d+\\s*(秒|分钟|小时)后\\s*(提醒|通知)?\\s*(大家|我们|所有人|全员|我)?[：:，,\\s]*", "")
                    .trim();
            String baseTitle = cleaned.isEmpty() ? userPrompt.trim() : cleaned;
            String title = baseTitle.length() > 28 ? baseTitle.substring(0, 28) : baseTitle;
            String remindTime = CreateGroupReminderTool.resolveRelativeOrDefault(userPrompt).format(REMIND_FMT);
            String argsJson;
            try {
                argsJson = objectMapper.writeValueAsString(Map.of(
                        "title", title,
                        "content", "",
                        "remindTime", remindTime
                ));
            } catch (Exception e) {
                argsJson = "{\"title\":\"群聊提醒\",\"content\":\"\"}";
            }
            return LlmTurnResult.builder()
                    .toolCallId("call_" + UUID.randomUUID().toString().substring(0, 8))
                    .toolCallName("create_group_reminder")
                    .toolCallArgumentsJson(argsJson)
                    .ttftMs(120)
                    .promptTokens(estimateTokens(userPrompt))
                    .completionTokens(40)
                    .build();
        }

        if (containsAny(userPrompt, "总结", "概括", "历史", "记录", "聊了什么", "刚才", "搜索", "查")) {
            return LlmTurnResult.builder()
                    .toolCallId("call_" + UUID.randomUUID().toString().substring(0, 8))
                    .toolCallName("search_chat_history")
                    .toolCallArgumentsJson("{\"keyword\":\"\",\"limit\":15}")
                    .ttftMs(110)
                    .promptTokens(estimateTokens(userPrompt))
                    .completionTokens(25)
                    .build();
        }

        // 情况 C：未配置大模型 Key 时的简洁引导回复
        String reply = "收到你的消息：「" + userPrompt + "」\n\n"
                + "当前尚未配置大模型 API Key，你可以：\n"
                + "- 在 **个人资料 → AI 模型配置** 中填入自己的 API Key，开启完整智能对话；\n"
                + "- 或直接使用内置指令，如 `@AI 总结刚才聊了什么`、`@AI 15分钟后提醒大家开会`。";
        return emitSimulatedChunks(taskId, startNs, reply, onDelta);
    }

    private LlmTurnResult emitSimulatedChunks(Long taskId, long startNs, String fullText, Consumer<String> onDelta) {
        StringBuilder emitted = new StringBuilder();
        Integer ttftMs = null;
        boolean aborted = false;
        CountDownLatch cancelLatch = new CountDownLatch(1);
        Disposable cancelHandle = disposableOf(cancelLatch::countDown);
        activeTaskRegistry.attachStream(taskId, cancelHandle);
        int chunkSize = 8;
        try {
            for (int i = 0; i < fullText.length(); i += chunkSize) {
                if (activeTaskRegistry.isCancelled(taskId)) {
                    aborted = true;
                    break;
                }
                String chunk = fullText.substring(i, Math.min(fullText.length(), i + chunkSize));
                if (ttftMs == null) {
                    ttftMs = (int) ((System.nanoTime() - startNs) / 1_000_000L);
                }
                emitted.append(chunk);
                onDelta.accept(chunk);
                try {
                    if (cancelLatch.await(55L, TimeUnit.MILLISECONDS)) {
                        aborted = true;
                        break;
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    aborted = true;
                    break;
                }
            }
        } finally {
            activeTaskRegistry.detachStream(taskId, cancelHandle);
        }
        return LlmTurnResult.builder()
                .text(emitted.toString())
                .aborted(aborted)
                .ttftMs(ttftMs)
                .promptTokens(40)
                .completionTokens(estimateTokens(emitted.toString()))
                .build();
    }

    private String buildSimulatedDigest(String prompt) {
        boolean isUnread = prompt.startsWith("[SUMMARY_MODE:UNREAD]");
        String heading = isUnread ? "### ✨ 未读消息省流速览" : "### ✨ 选中消息 AI 提炼纪要";
        String[] lines = prompt.split("\n");
        List<String> items = new ArrayList<>();
        java.util.Set<String> participants = new java.util.LinkedHashSet<>();
        for (String line : lines) {
            if (line.startsWith("- ")) {
                items.add(line.substring(2).trim());
                int idx = line.indexOf(" (#");
                if (idx > 2) {
                    participants.add(line.substring(2, idx).trim());
                }
            }
        }
        StringBuilder out = new StringBuilder();
        out.append(heading).append("\n\n");
        out.append("**覆盖消息数**：`").append(items.size()).append("` 条");
        if (!participants.isEmpty()) {
            out.append(" | **参与成员**：").append(String.join("、", participants));
        }
        out.append("\n\n#### 核心内容摘录\n");
        int shown = Math.min(items.size(), 6);
        for (int i = 0; i < shown; i++) {
            out.append(i + 1).append(". ").append(items.get(i)).append("\n");
        }
        if (items.size() > shown) {
            out.append("- *其余 ").append(items.size() - shown).append(" 条细节已归并省略*\n");
        }
        out.append("\n#### 后续建议\n");
        out.append("- 如需跟进具体结论，可悬停原消息一键「置顶」到群公告栏；\n");
        out.append("- 如需定时间节点，直接发送 `@AI 15分钟后提醒大家...` 即可定时推送群提醒。\n");
        return out.toString();
    }

    private boolean containsAny(String text, String... keywords) {
        for (String kw : keywords) {
            if (text.contains(kw)) {
                return true;
            }
        }
        return false;
    }

    private static Disposable disposableOf(Runnable action) {
        AtomicBoolean disposed = new AtomicBoolean(false);
        return new Disposable() {
            @Override
            public void dispose() {
                if (disposed.compareAndSet(false, true)) {
                    action.run();
                }
            }

            @Override
            public boolean isDisposed() {
                return disposed.get();
            }
        };
    }

    private int estimateTokens(String text) {
        if (text == null || text.isEmpty()) {
            return 0;
        }
        return Math.max(1, text.length() / 2);
    }
}
