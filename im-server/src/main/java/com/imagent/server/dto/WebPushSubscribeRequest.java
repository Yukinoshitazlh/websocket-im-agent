package com.imagent.server.dto;

import jakarta.validation.constraints.NotBlank;
import lombok.Data;

@Data
public class WebPushSubscribeRequest {
    @NotBlank(message = "endpoint 不能为空")
    private String endpoint;
    @NotBlank(message = "p256dh 不能为空")
    private String p256dh;
    @NotBlank(message = "auth 不能为空")
    private String auth;
    private String deviceId;
}
