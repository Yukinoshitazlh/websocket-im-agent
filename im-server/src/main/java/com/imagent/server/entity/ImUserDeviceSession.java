package com.imagent.server.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("im_user_device_session")
public class ImUserDeviceSession {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    private String deviceId;
    private String platform;
    private String deviceName;
    private String refreshTokenHash;
    private String clientIp;
    private LocalDateTime lastActiveAt;
    private LocalDateTime expiresAt;
    private Integer revoked;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
