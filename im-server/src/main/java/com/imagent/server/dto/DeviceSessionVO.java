package com.imagent.server.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class DeviceSessionVO {
    private String deviceId;
    private String platform;
    private String deviceName;
    private String clientIp;
    private boolean online;
    private boolean current;
    private Long lastActiveAt;
    private Long createdAt;
}
