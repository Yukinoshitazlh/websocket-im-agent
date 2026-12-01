package com.imagent.common.protocol.payload;

import com.fasterxml.jackson.annotation.JsonFormat;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * WebRTC 1v1 音视频通话与屏幕共享信令载体（复用现有 Netty 长连接网关，不重复造信令服务）
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class RtcSignalPayload {
    /** 通话唯一标识 */
    private String callId;
    /** 关联单聊会话 ID（必须序列化为字符串，避免 JS 53-bit 精度截断 19 位雪花 ID） */
    @JsonFormat(shape = JsonFormat.Shape.STRING)
    private Long conversationId;
    /** 发起/发送信令方用户 ID（由服务端强绑定当前登录用户，防伪造） */
    @JsonFormat(shape = JsonFormat.Shape.STRING)
    private Long fromUserId;
    private String fromNickname;
    private String fromAvatar;
    /** 目标接收方用户 ID */
    @JsonFormat(shape = JsonFormat.Shape.STRING)
    private Long toUserId;
    /** OFFER / ANSWER / ICE / HANGUP / REJECT / BUSY / RENEGOTIATE / MEDIA_STATE */
    private String signalType;
    /** AUDIO / VIDEO / SCREEN */
    private String mediaType;
    /** SDP 内容（OFFER / ANSWER / RENEGOTIATE 时携带） */
    private String sdp;
    /** ICE Candidate JSON（ICE 时携带） */
    private String candidate;
    /** 可选原因（如拒接、忙线、超时、SCREEN_START / SCREEN_STOP） */
    private String reason;
}
