package com.imagent.server.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GlobalSearchVO {
    private List<UserProfileVO> friends;
    private List<ConversationVO> conversations;
    private List<GlobalMessageHit> messages;
    private List<GlobalMessageHit> files;

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class GlobalMessageHit {
        private String id;
        private String conversationId;
        private String conversationTitle;
        private Integer conversationType;
        private Long seq;
        private String senderNickname;
        private String msgType;
        private String content;
        private String extra;
        private Long createdAt;
    }
}
