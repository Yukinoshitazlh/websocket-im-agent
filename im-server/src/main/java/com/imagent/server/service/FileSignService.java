package com.imagent.server.service;

import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.security.SecretCryptoUtil;
import com.imagent.server.config.ServerSecurityProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.time.Instant;

/**
 * 本地附件 HMAC-SHA256 短期签名防盗链服务：
 * - 生成 /uploads/{dateDir}/{fileName}?exp={epochSec}&sig={hmacHex}
 * - 校验签名篡改与过期时间，杜绝链接泄露后无限期盗链访问。
 */
@Service
@RequiredArgsConstructor
public class FileSignService {

    private static final String LOCAL_PREFIX = "/uploads/";

    private final ServerSecurityProperties securityProperties;

    public String signLocalUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return rawUrl;
        }
        String trimmed = rawUrl.trim();
        if (!trimmed.startsWith(LOCAL_PREFIX)) {
            return trimmed;
        }
        int qIdx = trimmed.indexOf('?');
        String cleanPath = qIdx >= 0 ? trimmed.substring(0, qIdx) : trimmed;
        String relKey = cleanPath.substring(LOCAL_PREFIX.length());
        long exp = Instant.now().getEpochSecond() + Math.max(60L, securityProperties.getFileSignTtlSeconds());
        String sig = computeSignature(relKey, exp);
        return cleanPath + "?exp=" + exp + "&sig=" + sig;
    }

    public void verifyLocalDownload(String dateDir, String fileName, Long exp, String sig) {
        boolean hasParams = (exp != null) || (sig != null && !sig.isBlank());
        if (!hasParams) {
            if (securityProperties.isFileSignRequired()) {
                throw new BizException(ErrorCode.FORBIDDEN, "附件访问缺少有效签名");
            }
            return;
        }
        if (exp == null || sig == null || sig.isBlank()) {
            throw new BizException(ErrorCode.FORBIDDEN, "附件签名参数不完整");
        }
        long nowSec = Instant.now().getEpochSecond();
        if (exp < nowSec) {
            throw new BizException(ErrorCode.FORBIDDEN, "附件访问链接已过期，请刷新消息重试");
        }
        String relKey = dateDir + "/" + fileName;
        String expected = computeSignature(relKey, exp);
        if (!SecretCryptoUtil.constantTimeEquals(expected, sig.trim().toLowerCase())) {
            throw new BizException(ErrorCode.FORBIDDEN, "附件访问签名无效");
        }
    }

    private String computeSignature(String relKey, long exp) {
        String payload = relKey + "|" + exp;
        String secret = "pulseim-file-sign:" + securityProperties.getJwtSecret();
        return SecretCryptoUtil.hmacSha256Hex(payload, secret).substring(0, 32);
    }
}
