package com.imagent.agent.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.imagent.agent.entity.AgentTaskEntity;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

@Mapper
public interface AgentTaskMapper extends BaseMapper<AgentTaskEntity> {

    /**
     * 原子 CAS 抢占 QUEUED 任务，防重复 MQ 投递导致同一任务重复执行
     */
    @Update("UPDATE im_agent_task SET status = 'RUNNING', current_step = 0, updated_at = NOW(3) "
            + "WHERE id = #{taskId} AND status = 'QUEUED'")
    int claimQueuedTask(@Param("taskId") Long taskId);

    /**
     * 原子 CAS 抢占 WAITING_APPROVAL 任务，彻底杜绝多 Worker 并发唤醒重复执行写工具
     */
    @Update("UPDATE im_agent_task SET status = 'RUNNING', current_step = #{step}, checkpoint_state = NULL, updated_at = NOW(3) "
            + "WHERE id = #{taskId} AND status = 'WAITING_APPROVAL'")
    int claimWaitingTaskForResume(@Param("taskId") Long taskId, @Param("step") int step);

    /**
     * 终态落盘并强制清空 checkpoint_state，避免敏感上下文长期滞留数据库
     */
    @Update("UPDATE im_agent_task SET status = #{status}, reply_msg_id = #{replyMsgId}, "
            + "ttft_ms = #{ttftMs}, total_ms = #{totalMs}, prompt_tokens = #{promptTokens}, "
            + "completion_tokens = #{completionTokens}, error_msg = #{errorMsg}, "
            + "checkpoint_state = NULL, updated_at = NOW(3) WHERE id = #{taskId}")
    int finalizeTaskAndClearCheckpoint(@Param("taskId") Long taskId,
                                       @Param("status") String status,
                                       @Param("replyMsgId") Long replyMsgId,
                                       @Param("ttftMs") Integer ttftMs,
                                       @Param("totalMs") Integer totalMs,
                                       @Param("promptTokens") Integer promptTokens,
                                       @Param("completionTokens") Integer completionTokens,
                                       @Param("errorMsg") String errorMsg);
}
