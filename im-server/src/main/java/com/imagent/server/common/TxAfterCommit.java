package com.imagent.server.common;

import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 事务提交后执行辅助工具：
 * 避免在 @Transactional 方法内提前删除缓存或推送 WebSocket 事件导致脏缓存回填与事务回滚误推；
 * 在无事务上下文（如单元测试或只读方法）中立即执行，保持行为一致。
 */
public final class TxAfterCommit {

    private TxAfterCommit() {
    }

    public static void run(Runnable action) {
        if (action == null) {
            return;
        }
        if (TransactionSynchronizationManager.isActualTransactionActive()
                && TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    action.run();
                }
            });
        } else {
            action.run();
        }
    }
}
