package com.imagent.agent.engine;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.agent.config.AgentProperties;
import com.imagent.agent.entity.AgentApprovalEntity;
import com.imagent.agent.entity.AgentTaskEntity;
import com.imagent.agent.mapper.AgentApprovalMapper;
import com.imagent.agent.mapper.AgentTaskMapper;
import com.imagent.agent.tool.CreateGroupReminderTool;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.model.Result;
import com.imagent.common.mq.AgentControlEvent;
import com.imagent.common.mq.AgentTaskEvent;
import com.imagent.common.protocol.payload.AgentApprovalCardPayload;
import com.imagent.common.protocol.payload.AgentStreamPayload;
import com.imagent.common.protocol.payload.ServerAckPayload;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.reactive.function.client.WebClient;

import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * 手写轻量 ReAct 调度引擎：
 * - 有界步数循环（max_steps 防工具调用死循环）
 * - Redis 短期滑动窗口记忆 + 流式增量缓冲
 * - 实时打断（CANCEL）截断落库
 * - 写工具 Human-in-the-Loop 状态机挂起（WAITING_APPROVAL）与唤醒恢复
 * - TTFT 首字延迟、总耗时、Token 消耗全链路记录
 */
@Slf4j
@Service
public class AgentOrchestrator {

    private static final String SYSTEM_PROMPT = """
            你是内置在即时聊天系统中的智能协作助手（AI 助手）。
            你可以调用 search_chat_history 检索当前会话的历史消息用于总结或查结论，
            也可以调用 create_group_reminder 为当前会话创建日程或会议提醒（创建前会向成员发起确认）。
            请用简洁、自然、准确的中文回复，不要向用户暴露内部系统实现细节或术语。
            """;

    private static final int MAX_CONTEXT_TURNS = 6;
    private static final Duration CONTEXT_TTL = Duration.ofHours(24);
    private static final Duration STREAM_BUFFER_TTL = Duration.ofMinutes(30);
    private static final ZoneId BIZ_ZONE = ZoneId.of("Asia/Shanghai");

    private final AgentProperties properties;
    private final AgentTaskMapper taskMapper;
    private final AgentApprovalMapper approvalMapper;
    private final AgentPushService pushService;
    private final ActiveTaskRegistry activeTaskRegistry;
    private final LlmStreamClient llmStreamClient;
    private final WebClient imServerWebClient;
    private final StringRedisTemplate redisTemplate;
    private final ObjectMapper objectMapper;
    private final Map<String, AgentTool> toolMap;
    private final List<AgentTool> toolList;

    public AgentOrchestrator(AgentProperties properties,
                             AgentTaskMapper taskMapper,
                             AgentApprovalMapper approvalMapper,
                             AgentPushService pushService,
                             ActiveTaskRegistry activeTaskRegistry,
                             LlmStreamClient llmStreamClient,
                             @Qualifier("imServerWebClient") WebClient imServerWebClient,
                             StringRedisTemplate redisTemplate,
                             ObjectMapper objectMapper,
                             List<AgentTool> tools) {
        this.properties = properties;
        this.taskMapper = taskMapper;
        this.approvalMapper = approvalMapper;
        this.pushService = pushService;
        this.activeTaskRegistry = activeTaskRegistry;
        this.llmStreamClient = llmStreamClient;
        this.imServerWebClient = imServerWebClient;
        this.redisTemplate = redisTemplate;
        this.objectMapper = objectMapper;
        this.toolList = tools;
        this.toolMap = tools.stream().collect(Collectors.toMap(AgentTool::name, Function.identity()));
    }

    public void executeTask(AgentTaskEvent event) {
        Long taskId = event.getTaskId();
        Long convId = event.getConversationId();
        long taskStartMs = System.currentTimeMillis();
        // 原子 CAS 抢占 QUEUED 任务，防止 MQ 重复投递导致同一任务重复执行
        if (taskMapper.claimQueuedTask(taskId) != 1) {
            log.info("跳过非 QUEUED 状态的重复 Agent 任务: taskId={}", taskId);
            return;
        }
        activeTaskRegistry.register(taskId);

        try {
            if (activeTaskRegistry.isCancelledWithRedis(taskId)) {
                finalizeAndPersist(taskId, convId, event.getTriggerMsgId(), "已停止生成。", true, null,
                        (int) (System.currentTimeMillis() - taskStartMs), 0, 0, null);
                return;
            }
            pushService.pushStream(convId, AgentStreamPayload.builder()
                    .taskId(taskId).conversationId(convId).stage("thinking").build());

            List<Map<String, Object>> messages = buildInitialMessages(convId, event.getUserPrompt());
            LlmStreamClient.LlmOverride override = resolveLlmOverride(event);
            runReactLoop(taskId, convId, event.getTriggerUserId(), event.getTriggerMsgId(),
                    messages, 0, taskStartMs, event.getUserPrompt(), override);
        } catch (Exception e) {
            log.error("Agent 任务执行失败: taskId={}", taskId, e);
            markTaskFailed(taskId, convId, sanitizeErrorForUser(e), taskStartMs);
        } finally {
            activeTaskRegistry.unregister(taskId);
        }
    }

    public void resumeAfterApproval(AgentControlEvent ctrl) {
        Long taskId = ctrl.getTaskId();
        AgentTaskEntity task = taskMapper.selectById(taskId);
        if (task == null || !"WAITING_APPROVAL".equals(task.getStatus())) {
            log.info("忽略非挂起状态的审批唤醒事件: taskId={}, currentStatus={}",
                    taskId, task == null ? "NULL" : task.getStatus());
            return;
        }

        Long convId = task.getConversationId();
        long resumeStartMs = System.currentTimeMillis();
        activeTaskRegistry.register(taskId);

        try {
            AgentCheckpoint cp = objectMapper.readValue(task.getCheckpointState(), AgentCheckpoint.class);
            if (ctrl.getApprovalId() != null && cp.getApprovalId() != null
                    && !Objects.equals(ctrl.getApprovalId(), cp.getApprovalId())) {
                log.warn("忽略不匹配的过期审批唤醒事件: taskId={}, eventApprovalId={}, cpApprovalId={}",
                        taskId, ctrl.getApprovalId(), cp.getApprovalId());
                return;
            }
            // 原子 CAS 抢占 WAITING_APPROVAL -> RUNNING，彻底杜绝多 Worker 重复执行写工具
            if (taskMapper.claimWaitingTaskForResume(taskId, cp.getCurrentStep()) != 1) {
                log.info("审批唤醒已被其他 Worker 抢占处理，跳过重复执行: taskId={}", taskId);
                return;
            }

            if (activeTaskRegistry.isCancelledWithRedis(taskId)) {
                finalizeAndPersist(taskId, convId, cp.getTriggerMsgId(), "任务已取消，未执行待审批操作。", true, 0,
                        (int) (System.currentTimeMillis() - resumeStartMs), 0, 0, null);
                return;
            }

            if ("RESUME_REJECTED".equals(ctrl.getControlType())) {
                String rejectMsg = "已取消该操作。";
                pushService.pushStream(convId, AgentStreamPayload.builder()
                        .taskId(taskId).conversationId(convId).stage("delta").chunkSeq(1).delta(rejectMsg).build());
                finalizeAndPersist(taskId, convId, cp.getTriggerMsgId(), rejectMsg, false, 0,
                        (int) (System.currentTimeMillis() - resumeStartMs), 0, 0, null);
                return;
            }

            AgentTool tool = toolMap.get(cp.getPendingToolName());
            if (tool == null) {
                throw new IllegalStateException("找不到待恢复的工具: " + cp.getPendingToolName());
            }

            pushService.pushStream(convId, AgentStreamPayload.builder()
                    .taskId(taskId).conversationId(convId).stage("tool_call").toolName(tool.name()).build());

            AgentToolContext toolCtx = AgentToolContext.builder()
                    .taskId(taskId)
                    .conversationId(convId)
                    .triggerUserId(cp.getTriggerUserId())
                    .build();
            String observation = tool.execute(toolCtx, cp.getPendingToolArgsJson());

            List<Map<String, Object>> messages = new ArrayList<>(cp.getMessages());
            appendToolTurn(messages, cp.getPendingToolCallId(), tool.name(), cp.getPendingToolArgsJson(), observation);

            // 若审批刚好触发于第 maxSteps 步，至少保留 1 步用于向用户总结工具执行结果；
            // 同时按需重新拉取触发用户的 BYOK 配置，避免审批恢复后退回平台公共额度或模拟模式
            int resumeStartStep = Math.min(cp.getCurrentStep(), Math.max(0, properties.getMaxSteps() - 1));
            LlmStreamClient.LlmOverride resumeOverride = fetchUserByokFromServer(cp.getTriggerUserId());
            runReactLoop(taskId, convId, cp.getTriggerUserId(), cp.getTriggerMsgId(),
                    messages, resumeStartStep, resumeStartMs, null, resumeOverride);
        } catch (Exception e) {
            log.error("审批唤醒恢复执行失败: taskId={}", taskId, e);
            markTaskFailed(taskId, convId, sanitizeErrorForUser(e), resumeStartMs);
        } finally {
            activeTaskRegistry.unregister(taskId);
        }
    }

    private void runReactLoop(Long taskId,
                              Long convId,
                              Long triggerUserId,
                              Long triggerMsgId,
                              List<Map<String, Object>> messages,
                              int startStep,
                              long startMs,
                              String originalPrompt,
                              LlmStreamClient.LlmOverride llmOverride) throws Exception {
        Integer firstTtftMs = null;
        int totalPromptTokens = 0;
        int totalCompletionTokens = 0;
        StringBuilder streamAccumulator = new StringBuilder();
        StringBuilder pendingBatch = new StringBuilder();
        ReentrantLock deltaLock = new ReentrantLock();
        ReentrantLock pushLock = new ReentrantLock();
        AtomicInteger chunkSeq = new AtomicInteger(0);
        long[] lastFlushMs = new long[]{0L};
        String streamBufKey = RedisKeys.agentStreamBuffer(taskId);

        Runnable flushPendingDelta = () -> {
            pushLock.lock();
            try {
                String batch;
                deltaLock.lock();
                try {
                    if (pendingBatch.isEmpty()) {
                        return;
                    }
                    batch = pendingBatch.toString();
                    pendingBatch.setLength(0);
                    lastFlushMs[0] = System.currentTimeMillis();
                } finally {
                    deltaLock.unlock();
                }
                if (activeTaskRegistry.isCancelled(taskId)) {
                    return;
                }
                int seqNo = chunkSeq.incrementAndGet();
                try {
                    redisTemplate.opsForValue().append(streamBufKey, batch);
                    redisTemplate.expire(streamBufKey, STREAM_BUFFER_TTL);
                } catch (Exception e) {
                    log.debug("写入流式缓存失败（已忽略）: taskId={}, err={}", taskId, e.getMessage());
                }
                pushService.pushStream(convId, AgentStreamPayload.builder()
                        .taskId(taskId)
                        .conversationId(convId)
                        .stage("delta")
                        .chunkSeq(seqNo)
                        .delta(batch)
                        .build());
            } finally {
                pushLock.unlock();
            }
        };

        for (int step = startStep + 1; step <= properties.getMaxSteps(); step++) {
            if (activeTaskRegistry.isCancelledWithRedis(taskId)) {
                String partial = streamAccumulator.isEmpty() ? "已停止生成。" : streamAccumulator + "\n\n*（已停止）*";
                finalizeAndPersist(taskId, convId, triggerMsgId, partial, true, firstTtftMs,
                        (int) (System.currentTimeMillis() - startMs), totalPromptTokens, totalCompletionTokens, null);
                return;
            }

            updateTaskStatus(taskId, "RUNNING", step, null);

            LlmTurnResult turn = llmStreamClient.streamTurn(taskId, messages, toolList, llmOverride, delta -> {
                if (activeTaskRegistry.isCancelled(taskId)) {
                    return;
                }
                boolean shouldFlush;
                deltaLock.lock();
                try {
                    streamAccumulator.append(delta);
                    pendingBatch.append(delta);
                    long now = System.currentTimeMillis();
                    shouldFlush = lastFlushMs[0] == 0L
                            || pendingBatch.length() >= 18
                            || delta.indexOf('\n') >= 0
                            || (now - lastFlushMs[0]) >= 50L;
                } finally {
                    deltaLock.unlock();
                }
                if (shouldFlush) {
                    flushPendingDelta.run();
                }
            });

            if (firstTtftMs == null && turn.getTtftMs() != null) {
                firstTtftMs = turn.getTtftMs();
            }
            totalPromptTokens += turn.getPromptTokens();
            totalCompletionTokens += turn.getCompletionTokens();

            if (turn.isAborted() || activeTaskRegistry.isCancelled(taskId)) {
                String partial;
                deltaLock.lock();
                try {
                    pendingBatch.setLength(0);
                    partial = streamAccumulator.isEmpty() ? "已停止生成。" : streamAccumulator + "\n\n*（已停止）*";
                } finally {
                    deltaLock.unlock();
                }
                finalizeAndPersist(taskId, convId, triggerMsgId, partial, true, firstTtftMs,
                        (int) (System.currentTimeMillis() - startMs), totalPromptTokens, totalCompletionTokens, null);
                return;
            }

            flushPendingDelta.run();

            if (turn.hasToolCall()) {
                AgentTool tool = toolMap.get(turn.getToolCallName());
                if (tool == null) {
                    appendToolTurn(messages, turn.getToolCallId(), turn.getToolCallName(),
                            turn.getToolCallArgumentsJson(), "错误：未知工具 " + turn.getToolCallName());
                    continue;
                }

                // 写操作工具：挂起状态机，持久化 Checkpoint，推送人机审批卡片后释放 Worker 线程
                if (tool.requiresApproval()) {
                    suspendForApproval(taskId, convId, triggerUserId, triggerMsgId, step, messages, tool, turn);
                    return;
                }

                // 读操作工具：直接执行并将 Observation 喂回下一轮 ReAct
                pushService.pushStream(convId, AgentStreamPayload.builder()
                        .taskId(taskId).conversationId(convId).stage("tool_call").toolName(tool.name()).build());
                AgentToolContext toolCtx = AgentToolContext.builder()
                        .taskId(taskId).conversationId(convId).triggerUserId(triggerUserId).build();
                String observation = tool.execute(toolCtx, turn.getToolCallArgumentsJson());
                appendToolTurn(messages, turn.getToolCallId(), tool.name(), turn.getToolCallArgumentsJson(), observation);
                continue;
            }

            // 拿到最终回复，落库并推送 done
            String finalAnswer = streamAccumulator.isEmpty() ? turn.getText() : streamAccumulator.toString();
            if (finalAnswer == null || finalAnswer.isBlank()) {
                finalAnswer = "我暂时没有生成有效内容，请换一种说法再试试。";
            }
            finalizeAndPersist(taskId, convId, triggerMsgId, finalAnswer, false, firstTtftMs,
                    (int) (System.currentTimeMillis() - startMs), totalPromptTokens, totalCompletionTokens, originalPrompt);
            return;
        }

        // 达到 max_steps 熔断保护，防止工具调用死循环
        String fallback = "已达到最大推理步数上限（" + properties.getMaxSteps() + " 步），任务已安全终止。";
        finalizeAndPersist(taskId, convId, triggerMsgId, fallback, false, firstTtftMs,
                (int) (System.currentTimeMillis() - startMs), totalPromptTokens, totalCompletionTokens, null);
    }

    private void suspendForApproval(Long taskId,
                                    Long convId,
                                    Long triggerUserId,
                                    Long triggerMsgId,
                                    int step,
                                    List<Map<String, Object>> messages,
                                    AgentTool tool,
                                    LlmTurnResult turn) throws Exception {
        LocalDateTime expireAt = LocalDateTime.now(BIZ_ZONE).plusMinutes(5);
        String rawArgs = (turn.getToolCallArgumentsJson() == null || turn.getToolCallArgumentsJson().isBlank())
                ? "{}" : turn.getToolCallArgumentsJson();
        String normalizedArgs = (tool instanceof CreateGroupReminderTool reminderTool)
                ? reminderTool.normalizeArgumentsJson(rawArgs)
                : rawArgs;
        String summary = (tool instanceof CreateGroupReminderTool reminderTool)
                ? reminderTool.buildApprovalSummary(normalizedArgs)
                : ("执行写操作工具：" + tool.name());

        AgentApprovalEntity approval = new AgentApprovalEntity();
        approval.setTaskId(taskId);
        approval.setConversationId(convId);
        approval.setRequesterId(triggerUserId);
        approval.setToolName(tool.name());
        approval.setToolArgs(normalizedArgs);
        approval.setSummary(summary);
        approval.setDecision("PENDING");
        approval.setExpireAt(expireAt);
        approvalMapper.insert(approval);

        AgentCheckpoint checkpoint = AgentCheckpoint.builder()
                .taskId(taskId)
                .conversationId(convId)
                .triggerUserId(triggerUserId)
                .triggerMsgId(triggerMsgId)
                .approvalId(approval.getId())
                .currentStep(step)
                .pendingToolCallId(turn.getToolCallId())
                .pendingToolName(tool.name())
                .pendingToolArgsJson(approval.getToolArgs())
                .messages(messages)
                .build();

        AgentTaskEntity update = new AgentTaskEntity();
        update.setId(taskId);
        update.setStatus("WAITING_APPROVAL");
        update.setCurrentStep(step);
        update.setCheckpointState(objectMapper.writeValueAsString(checkpoint));
        taskMapper.updateById(update);

        long expireEpochMs = expireAt.atZone(BIZ_ZONE).toInstant().toEpochMilli();
        pushService.pushApprovalCard(convId, AgentApprovalCardPayload.builder()
                .taskId(taskId)
                .approvalId(approval.getId())
                .conversationId(convId)
                .actionName(tool.name())
                .summary(summary)
                .expireAt(expireEpochMs)
                .build());
        log.info("写操作触发人机协同审批挂起: taskId={}, approvalId={}, tool={}", taskId, approval.getId(), tool.name());
    }

    private void finalizeAndPersist(Long taskId,
                                    Long convId,
                                    Long triggerMsgId,
                                    String finalContent,
                                    boolean aborted,
                                    Integer ttftMs,
                                    int totalMs,
                                    int promptTokens,
                                    int completionTokens,
                                    String originalPrompt) {
        ServerAckPayload persisted = null;
        try {
            persisted = persistReplyViaServer(convId, taskId, triggerMsgId, finalContent);
        } catch (Exception e) {
            log.error("落库 Agent 最终消息失败（仍推送终态帧避免前端卡在中止中）: taskId={}, aborted={}", taskId, aborted, e);
        }

        try {
            taskMapper.finalizeTaskAndClearCheckpoint(
                    taskId,
                    aborted ? "ABORTED" : "DONE",
                    persisted != null ? persisted.getMsgId() : null,
                    ttftMs,
                    totalMs,
                    promptTokens,
                    completionTokens,
                    null
            );
        } catch (Exception e) {
            log.warn("更新 Agent 任务终态失败: taskId={}", taskId, e);
        }

        if (!aborted && originalPrompt != null && !originalPrompt.isBlank()) {
            appendShortTermMemory(convId, originalPrompt, finalContent);
        }

        pushService.pushStream(convId, AgentStreamPayload.builder()
                .taskId(taskId)
                .conversationId(convId)
                .stage(aborted ? "aborted" : "done")
                .fullText(finalContent)
                .msgId(persisted != null ? persisted.getMsgId() : null)
                .seq(persisted != null ? persisted.getSeq() : null)
                .build());
        log.info("Agent 任务结束: taskId={}, status={}, ttftMs={}, totalMs={}, seq={}",
                taskId, aborted ? "ABORTED" : "DONE", ttftMs, totalMs, persisted != null ? persisted.getSeq() : null);
    }

    private ServerAckPayload persistReplyViaServer(Long convId, Long taskId, Long triggerMsgId, String content) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("conversationId", convId);
        body.put("taskId", taskId);
        body.put("content", content);
        body.put("msgType", "AGENT_TEXT");
        if (triggerMsgId != null) {
            body.put("replyToMsgId", triggerMsgId);
        }

        Result<ServerAckPayload> resp = imServerWebClient.post()
                .uri("/internal/messages/agent-reply")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(new ParameterizedTypeReference<Result<ServerAckPayload>>() {})
                .block(Duration.ofSeconds(10));
        if (resp == null || resp.getCode() != ErrorCode.OK.getCode() || resp.getData() == null) {
            String errMsg = resp != null ? resp.getMessage() : "空响应";
            int code = resp != null ? resp.getCode() : -1;
            throw new IllegalStateException("im-server 拒绝落库 Agent 回复: code=" + code + ", msg=" + errMsg);
        }
        return resp.getData();
    }

    private LlmStreamClient.LlmOverride resolveLlmOverride(AgentTaskEvent event) {
        if (event.getCustomLlmApiKey() != null && !event.getCustomLlmApiKey().isBlank()) {
            return new LlmStreamClient.LlmOverride(
                    event.getCustomLlmBaseUrl(), event.getCustomLlmApiKey(), event.getCustomLlmModel());
        }
        return fetchUserByokFromServer(event.getTriggerUserId());
    }

    private LlmStreamClient.LlmOverride fetchUserByokFromServer(Long userId) {
        if (userId == null) {
            return null;
        }
        try {
            Result<Map<String, Object>> resp = imServerWebClient.get()
                    .uri("/internal/agent/byok/{userId}", userId)
                    .retrieve()
                    .bodyToMono(new ParameterizedTypeReference<Result<Map<String, Object>>>() {})
                    .block(Duration.ofSeconds(5));
            if (resp == null || resp.getCode() != ErrorCode.OK.getCode() || resp.getData() == null) {
                return null;
            }
            Map<String, Object> data = resp.getData();
            String apiKey = data.get("apiKey") instanceof String s ? s : null;
            if (apiKey == null || apiKey.isBlank()) {
                return null;
            }
            String baseUrl = data.get("baseUrl") instanceof String s ? s : null;
            String model = data.get("model") instanceof String s ? s : null;
            return new LlmStreamClient.LlmOverride(baseUrl, apiKey, model);
        } catch (Exception e) {
            log.warn("按需拉取用户 BYOK 配置失败，回退公共模型: userId={}, err={}", userId, e.getMessage());
            return null;
        }
    }

    private String sanitizeErrorForUser(Throwable e) {
        String msg = e == null ? "" : Objects.requireNonNullElse(e.getMessage(), "");
        if (msg.contains("SSRF") || msg.contains("超时") || msg.contains("协议")) {
            return msg;
        }
        return "AI 助手服务暂时不可用，请稍后重试或检查模型配置";
    }

    private List<Map<String, Object>> buildInitialMessages(Long convId, String userPrompt) {
        List<Map<String, Object>> messages = new ArrayList<>();
        messages.add(Map.of("role", "system", "content", SYSTEM_PROMPT));

        List<String> recent = redisTemplate.opsForList().range(RedisKeys.agentContext(convId), -MAX_CONTEXT_TURNS, -1);
        if (recent != null) {
            for (String item : recent) {
                try {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> msg = objectMapper.readValue(item, Map.class);
                    messages.add(msg);
                } catch (Exception ignored) {
                }
            }
        }
        messages.add(Map.of("role", "user", "content", userPrompt));
        return messages;
    }

    private void appendShortTermMemory(Long convId, String userPrompt, String assistantReply) {
        String key = RedisKeys.agentContext(convId);
        try {
            redisTemplate.opsForList().rightPush(key, objectMapper.writeValueAsString(Map.of("role", "user", "content", userPrompt)));
            String trimmedReply = assistantReply.length() > 400 ? assistantReply.substring(0, 400) : assistantReply;
            redisTemplate.opsForList().rightPush(key, objectMapper.writeValueAsString(Map.of("role", "assistant", "content", trimmedReply)));
            redisTemplate.opsForList().trim(key, -MAX_CONTEXT_TURNS, -1);
            redisTemplate.expire(key, CONTEXT_TTL);
        } catch (Exception e) {
            log.warn("写入短期记忆失败: convId={}", convId, e);
        }
    }

    private void appendToolTurn(List<Map<String, Object>> messages,
                                String toolCallId,
                                String toolName,
                                String argsJson,
                                String observation) {
        String safeCallId = (toolCallId == null || toolCallId.isBlank()) ? "call_1" : toolCallId;
        Map<String, Object> assistantMsg = new LinkedHashMap<>();
        assistantMsg.put("role", "assistant");
        assistantMsg.put("content", "");
        assistantMsg.put("tool_calls", List.of(Map.of(
                "id", safeCallId,
                "type", "function",
                "function", Map.of("name", toolName, "arguments", argsJson == null ? "{}" : argsJson)
        )));
        messages.add(assistantMsg);

        Map<String, Object> toolMsg = new LinkedHashMap<>();
        toolMsg.put("role", "tool");
        toolMsg.put("tool_call_id", safeCallId);
        toolMsg.put("name", toolName);
        toolMsg.put("content", observation);
        messages.add(toolMsg);
    }

    private void updateTaskStatus(Long taskId, String status, int step, String errorMsg) {
        AgentTaskEntity update = new AgentTaskEntity();
        update.setId(taskId);
        update.setStatus(status);
        update.setCurrentStep(step);
        if (errorMsg != null) {
            update.setErrorMsg(errorMsg.length() > 500 ? errorMsg.substring(0, 500) : errorMsg);
        }
        taskMapper.updateById(update);
    }

    private void markTaskFailed(Long taskId, Long convId, String errMsg, long startMs) {
        String safeErr = errMsg != null && errMsg.length() > 500 ? errMsg.substring(0, 500) : errMsg;
        taskMapper.finalizeTaskAndClearCheckpoint(
                taskId,
                "FAILED",
                null,
                null,
                (int) (System.currentTimeMillis() - startMs),
                0,
                0,
                safeErr
        );

        pushService.pushStream(convId, AgentStreamPayload.builder()
                .taskId(taskId)
                .conversationId(convId)
                .stage("error")
                .errorMessage("AI 助手处理失败：" + (errMsg == null ? "未知错误" : errMsg))
                .build());
    }
}
