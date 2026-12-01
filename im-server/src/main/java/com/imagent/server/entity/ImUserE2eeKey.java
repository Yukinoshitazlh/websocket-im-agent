package com.imagent.server.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("im_user_e2ee_key")
public class ImUserE2eeKey {
    @TableId(type = IdType.INPUT)
    private Long userId;
    private String algorithm;
    private String publicKeyJwk;
    private String fingerprint;
    private LocalDateTime updatedAt;
}
