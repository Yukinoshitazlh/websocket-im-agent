package com.imagent.agent.mq;

import com.imagent.agent.engine.ActiveTaskRegistry;
import com.imagent.agent.engine.AgentOrchestrator;
import com.imagent.common.constant.MqConstants;
import com.imagent.common.mq.AgentControlEvent;
import com.imagent.common.mq.AgentTaskEvent;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Agent Worker RabbitMQ 消费者：
 * - 任务队列：提交到 JDK 21 虚拟线程池并发执行，避免单个慢推理阻塞其他会话的 @AI 任务
 * - 控制广播队列：毫秒级响应 CANCEL 打断与 RESUME_APPROVED/REJECTED 唤醒
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AgentMqConsumers {

    private final AgentOrchestrator agentOrchestrator;
    private final ActiveTaskRegistry activeTaskRegistry;
    private final ExecutorService workerExecutor = Executors.newVirtualThreadPerTaskExecutor();

    @RabbitListener(queues = MqConstants.AGENT_TASK_QUEUE)
    public void onAgentTask(AgentTaskEvent event) {
        if (event == null || event.getTaskId() == null) {
            return;
        }
        log.info("收到异步 Agent 任务: taskId={}, convId={}", event.getTaskId(), event.getConversationId());
        workerExecutor.execute(() -> agentOrchestrator.executeTask(event));
    }

    @RabbitListener(queues = MqConstants.AGENT_RESUME_QUEUE)
    public void onAgentResume(AgentControlEvent event) {
        if (event == null || event.getTaskId() == null || event.getControlType() == null) {
            return;
        }
        if ("RESUME_APPROVED".equals(event.getControlType()) || "RESUME_REJECTED".equals(event.getControlType())) {
            log.info("收到审批恢复任务: taskId={}, approvalId={}, type={}",
                    event.getTaskId(), event.getApprovalId(), event.getControlType());
            workerExecutor.execute(() -> agentOrchestrator.resumeAfterApproval(event));
        }
    }

    @RabbitListener(queues = "#{agentCtrlQueue.name}")
    public void onAgentControl(AgentControlEvent event) {
        if (event == null || event.getTaskId() == null || event.getControlType() == null) {
            return;
        }
        if ("CANCEL".equals(event.getControlType())) {
            activeTaskRegistry.cancel(event.getTaskId());
        } else if ("RESUME_APPROVED".equals(event.getControlType()) || "RESUME_REJECTED".equals(event.getControlType())) {
            // 兼容滚动升级期间旧版 im-server 仍向 Fanout 发送恢复信号（下游已由 SQL CAS 兜底单次执行）
            workerExecutor.execute(() -> agentOrchestrator.resumeAfterApproval(event));
        } else {
            log.warn("未知 Agent 控制信号: {}", event.getControlType());
        }
    }

    @PreDestroy
    public void shutdown() {
        workerExecutor.shutdown();
    }
}
