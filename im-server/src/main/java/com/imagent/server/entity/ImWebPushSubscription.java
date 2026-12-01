package com.imagent.server.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("im_web_push_subscription")
public class ImWebPushSubscription {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    private String deviceId;
    private String endpoint;
    private String endpointHash;
    private String p256dh;
    private String authSecret;
    private String userAgent;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
