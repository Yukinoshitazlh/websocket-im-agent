package com.imagent.server.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class E2eeKeyVO {
    private String userId;
    private String algorithm;
    private String publicKeyJwk;
    private String fingerprint;
    private Long updatedAt;
}
