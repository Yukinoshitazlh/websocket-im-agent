package com.imagent.server.service;

import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.security.SecretCryptoUtil;
import com.imagent.server.dto.E2eeKeyVO;
import com.imagent.server.dto.UploadE2eeKeyRequest;
import com.imagent.server.entity.ImUserE2eeKey;
import com.imagent.server.mapper.ImUserE2eeKeyMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.time.ZoneId;

/**
 * 单聊端到端加密（E2EE）公钥交换服务：
 * - 服务端仅托管每个用户的 ECDH P-256 公钥 JWK 与安全指纹，绝不触碰任何私钥；
 * - 双方客户端使用 WebCrypto ECDH + HKDF + AES-256-GCM 自行派生会话密钥完成端到端加解密。
 */
@Service
@RequiredArgsConstructor
public class E2eeKeyService {

    private final ImUserE2eeKeyMapper keyMapper;

    public E2eeKeyVO uploadMyKey(Long userId, UploadE2eeKeyRequest req) {
        String jwk = req.getPublicKeyJwk().trim();
        if (jwk.length() > 4096 || !jwk.startsWith("{") || !jwk.contains("\"kty\"")) {
            throw new BizException(ErrorCode.BAD_REQUEST, "E2EE 公钥 JWK 格式不合法");
        }
        String algorithm = (req.getAlgorithm() == null || req.getAlgorithm().isBlank())
                ? "ECDH-P256"
                : req.getAlgorithm().trim();
        String fingerprint = formatFingerprint(SecretCryptoUtil.sha256Hex(jwk));

        ImUserE2eeKey existing = keyMapper.selectById(userId);
        ImUserE2eeKey entity = existing == null ? new ImUserE2eeKey() : existing;
        entity.setUserId(userId);
        entity.setAlgorithm(algorithm);
        entity.setPublicKeyJwk(jwk);
        entity.setFingerprint(fingerprint);
        entity.setUpdatedAt(LocalDateTime.now());

        if (existing == null) {
            keyMapper.insert(entity);
        } else {
            keyMapper.updateById(entity);
        }
        return toVO(entity);
    }

    public E2eeKeyVO getUserKey(Long targetUserId) {
        ImUserE2eeKey entity = keyMapper.selectById(targetUserId);
        if (entity == null) {
            return null;
        }
        return toVO(entity);
    }

    private E2eeKeyVO toVO(ImUserE2eeKey e) {
        long ts = e.getUpdatedAt() == null
                ? System.currentTimeMillis()
                : e.getUpdatedAt().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        return E2eeKeyVO.builder()
                .userId(String.valueOf(e.getUserId()))
                .algorithm(e.getAlgorithm())
                .publicKeyJwk(e.getPublicKeyJwk())
                .fingerprint(e.getFingerprint())
                .updatedAt(ts)
                .build();
    }

    private String formatFingerprint(String sha256Hex) {
        String upper = sha256Hex.substring(0, 16).toUpperCase();
        return upper.substring(0, 4) + "-" + upper.substring(4, 8) + "-"
                + upper.substring(8, 12) + "-" + upper.substring(12, 16);
    }
}
