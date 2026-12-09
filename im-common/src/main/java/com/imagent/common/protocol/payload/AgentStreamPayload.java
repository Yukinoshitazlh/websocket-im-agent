package com.imagent.common.protocol.payload;

import com.fasterxml.jackson.annotation.JsonFormat;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * AI Agent 全双工流式下行帧载荷（AGENT_STREAM）
 * stage: thinking | tool_call | delta | done | aborted | error
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AgentStreamPayload {
    @JsonFormat(shape = JsonFormat.Shape.STRING)
    private Long taskId;
    @JsonFormat(shape = JsonFormat.Shape.STRING)
    private Long conversationId;
    private String stage;
    private String delta;
    /** 同一任务内严格单调递增的流式分片序号（从 1 开始），用于前端防乱序与去重 */
    private Integer chunkSeq;
    /** done / aborted 终态帧携带的权威完整文本，确保最终展示与落库内容严格一致 */
    private String fullText;
    private String toolName;
    @JsonFormat(shape = JsonFormat.Shape.STRING)
    private Long msgId;
    private Long seq;
    private String errorMessage;
}
