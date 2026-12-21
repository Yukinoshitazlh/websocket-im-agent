package com.imagent.server.service;

import com.imagent.common.security.SecretCryptoUtil;
import com.imagent.server.config.ServerSecurityProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 服务端消息静态落盘加密服务（AES-256-GCM）：
 * - 普通消息（TEXT / IMAGE / FILE / AUDIO / VIDEO / AGENT_TEXT 等）在落盘 MySQL 时自动加密为 ENC1:... 密文，
 *   读取返回或检索时透明解密；
 * - 单聊 E2EE_TEXT 消息由客户端端到端加密，服务端直接原样透传落库，绝不重复加密也不尝试解密。
 */
@Service
@RequiredArgsConstructor
public class MessageCryptoService {

    public static final String MSG_TYPE_E2EE = "E2EE_TEXT";

    private final ServerSecurityProperties securityProperties;

    public String encryptForStorage(String msgType, String content) {
        return encryptForStorage(msgType, content, null);
    }

    public String encryptForStorage(String msgType, String content, Long conversationId) {
        if (content == null || content.isEmpty()) {
            return "";
        }
        if (MSG_TYPE_E2EE.equals(msgType) || !securityProperties.isMessageEncryptionEnabled()) {
            return content;
        }
        String aad = conversationId == null ? null : "conv:" + conversationId;
        return SecretCryptoUtil.encryptAtRest(content, securityProperties.resolveMessageEncryptionKey(), aad);
    }

    public String decryptFromStorage(String msgType, String stored) {
        return decryptFromStorage(msgType, stored, null);
    }

    public String decryptFromStorage(String msgType, String stored, Long conversationId) {
        if (stored == null || stored.isEmpty()) {
            return "";
        }
        if (MSG_TYPE_E2EE.equals(msgType)) {
            return stored;
        }
        String aad = conversationId == null ? null : "conv:" + conversationId;
        return SecretCryptoUtil.decryptAtRest(stored, securityProperties.resolveMessageEncryptionKey(), aad);
    }
}
