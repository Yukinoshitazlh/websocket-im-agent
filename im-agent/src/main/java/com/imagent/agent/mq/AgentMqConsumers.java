package com.imagent.agent.mq;

import com.imagent.agent.engine.ActiveTaskRegistry;
import com.imagent.agent.engine.AgentOrchestrator;
import com.imagent.common.constant.MqConstants;
import com.imagent.common.mq.AgentControlEvent;
import com.imagent.common.mq.AgentTaskEvent;
import com.rabbitmq.client.Channel;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.amqp.support.AmqpHeaders;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/**
 * Agent Worker RabbitMQ 消费者：
 * - 任务/审批恢复队列：采用 MANUAL ACK + 有界并发信号量（最多 16 并发）+ JDK 21 虚拟线程，
 *   执行完毕后确认 ACK，不可恢复异常 NACK(requeue=false) 自动投递死信队列（DLQ）；
 * - 控制广播队列：毫秒级响应 CANCEL 打断信号。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AgentMqConsumers {

    private static final int MAX_CONCURRENT_TASKS = 16;

    private final AgentOrchestrator agentOrchestrator;
    private final ActiveTaskRegistry activeTaskRegistry;
    private final ExecutorService workerExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private final Semaphore concurrencyLimit = new Semaphore(MAX_CONCURRENT_TASKS);

    @RabbitListener(queues = MqConstants.AGENT_TASK_QUEUE, containerFactory = "agentManualAckContainerFactory")
    public void onAgentTask(AgentTaskEvent event,
                            Channel channel,
                            @Header(AmqpHeaders.DELIVERY_TAG) long deliveryTag) {
        if (event == null || event.getTaskId() == null) {
            safeAck(channel, deliveryTag);
            return;
        }
        log.info("收到异步 Agent 任务: taskId={}, convId={}", event.getTaskId(), event.getConversationId());
        dispatchWithManualAck(channel, deliveryTag, "taskId=" + event.getTaskId(),
                () -> agentOrchestrator.executeTask(event));
    }

    @RabbitListener(queues = MqConstants.AGENT_RESUME_QUEUE, containerFactory = "agentManualAckContainerFactory")
    public void onAgentResume(AgentControlEvent event,
                              Channel channel,
                              @Header(AmqpHeaders.DELIVERY_TAG) long deliveryTag) {
        if (event == null || event.getTaskId() == null || event.getControlType() == null) {
            safeAck(channel, deliveryTag);
            return;
        }
        if ("RESUME_APPROVED".equals(event.getControlType()) || "RESUME_REJECTED".equals(event.getControlType())) {
            log.info("收到审批恢复任务: taskId={}, approvalId={}, type={}",
                    event.getTaskId(), event.getApprovalId(), event.getControlType());
            dispatchWithManualAck(channel, deliveryTag, "resumeTaskId=" + event.getTaskId(),
                    () -> agentOrchestrator.resumeAfterApproval(event));
        } else {
            safeAck(channel, deliveryTag);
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

    private void dispatchWithManualAck(Channel channel, long deliveryTag, String label, Runnable task) {
        boolean acquired = false;
        try {
            concurrencyLimit.acquire();
            acquired = true;
            workerExecutor.execute(() -> {
                try {
                    task.run();
                    safeAck(channel, deliveryTag);
                } catch (Throwable t) {
                    log.error("Agent 任务处理发生未捕获异常，拒绝入死信队列: {}", label, t);
                    safeNackToDlq(channel, deliveryTag);
                } finally {
                    concurrencyLimit.release();
                }
            });
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            if (acquired) {
                concurrencyLimit.release();
            }
            safeNackRequeue(channel, deliveryTag);
        } catch (Exception e) {
            if (acquired) {
                concurrencyLimit.release();
            }
            log.error("提交 Agent 任务到虚拟线程池失败: {}", label, e);
            safeNackRequeue(channel, deliveryTag);
        }
    }

    private void safeAck(Channel channel, long deliveryTag) {
        if (channel == null) {
            return;
        }
        try {
            synchronized (channel) {
                if (channel.isOpen()) {
                    channel.basicAck(deliveryTag, false);
                }
            }
        } catch (Exception e) {
            log.debug("MQ basicAck 异常（通道可能已关闭）: tag={}, err={}", deliveryTag, e.getMessage());
        }
    }

    private void safeNackToDlq(Channel channel, long deliveryTag) {
        if (channel == null) {
            return;
        }
        try {
            synchronized (channel) {
                if (channel.isOpen()) {
                    channel.basicNack(deliveryTag, false, false);
                }
            }
        } catch (Exception e) {
            log.debug("MQ basicNack(DLQ) 异常: tag={}, err={}", deliveryTag, e.getMessage());
        }
    }

    private void safeNackRequeue(Channel channel, long deliveryTag) {
        if (channel == null) {
            return;
        }
        try {
            synchronized (channel) {
                if (channel.isOpen()) {
                    channel.basicNack(deliveryTag, false, true);
                }
            }
        } catch (Exception e) {
            log.debug("MQ basicNack(requeue) 异常: tag={}, err={}", deliveryTag, e.getMessage());
        }
    }

    @PreDestroy
    public void shutdown() {
        workerExecutor.shutdown();
        try {
            if (!workerExecutor.awaitTermination(15, TimeUnit.SECONDS)) {
                workerExecutor.shutdownNow();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            workerExecutor.shutdownNow();
        }
    }
}
