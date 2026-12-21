package com.imagent.server.controller;

import com.imagent.common.model.Result;
import com.imagent.server.dto.InternalAgentApprovalRequest;
import com.imagent.server.dto.InternalAgentCancelRequest;
import com.imagent.server.service.AgentBridgeService;
import com.imagent.server.service.UserLlmConfigService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 供 im-gateway / im-agent 调用的内部 Agent 控制与配置接口（实时打断、审批决策与按需拉取 BYOK）
 */
@RestController
@RequestMapping("/internal/agent")
@RequiredArgsConstructor
public class InternalAgentController {

    private final AgentBridgeService agentBridgeService;
    private final UserLlmConfigService userLlmConfigService;

    @PostMapping("/cancel")
    public Result<Void> cancel(@Valid @RequestBody InternalAgentCancelRequest request) {
        agentBridgeService.requestCancel(request.getUserId(), request.getTaskId(), request.getConversationId());
        return Result.ok();
    }

    @PostMapping("/approval")
    public Result<Void> approval(@Valid @RequestBody InternalAgentApprovalRequest request) {
        agentBridgeService.handleApprovalDecision(
                request.getUserId(),
                request.getTaskId(),
                request.getApprovalId(),
                Boolean.TRUE.equals(request.getApproved()),
                request.getComment()
        );
        return Result.ok();
    }

    /**
     * 供 im-agent 在执行与审批恢复时按需拉取用户 BYOK 配置，避免明文 API Key 落入 RabbitMQ 持久化队列或 DLQ
     */
    @GetMapping("/byok/{userId}")
    public Result<UserLlmConfigService.ResolvedLlmConfig> resolveUserByok(@PathVariable Long userId) {
        return Result.ok(userLlmConfigService.resolveActiveConfig(userId));
    }
}
