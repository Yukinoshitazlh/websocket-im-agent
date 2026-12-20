package com.imagent.server.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

/**
 * WebRTC ICE 服务器配置下发视图（直接兼容浏览器 RTCIceServer[] 规范）
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class RtcIceConfigVO {

    private List<IceServerItem> iceServers;
    private boolean hasTurn;
    private String provider;
    private int ttlSeconds;

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class IceServerItem {
        /** 可以是单个 URL 字符串或字符串列表，严格兼容 RTCIceServer.urls */
        private Object urls;
        private String username;
        private String credential;
    }
}
