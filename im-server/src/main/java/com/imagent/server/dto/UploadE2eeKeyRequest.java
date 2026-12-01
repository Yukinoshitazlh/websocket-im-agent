package com.imagent.server.dto;

import jakarta.validation.constraints.NotBlank;
import lombok.Data;

@Data
public class UploadE2eeKeyRequest {
    private String algorithm;
    @NotBlank(message = "公钥 JWK 不能为空")
    private String publicKeyJwk;
}
