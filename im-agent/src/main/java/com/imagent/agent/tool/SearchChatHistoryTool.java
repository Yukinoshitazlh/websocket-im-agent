package com.imagent.agent.tool;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.agent.engine.AgentTool;
import com.imagent.agent.engine.AgentToolContext;
import com.imagent.agent.entity.ChatHistorySnippet;
import com.imagent.agent.mapper.ConversationReadMapper;
import com.imagent.common.security.SecretCryptoUtil;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;

/**
 * 权限隔离群聊记忆检索工具（只读工具，无需审批）
 * 安全关键点：
 * 1. 查询范围强制取自可信上下文 context.getConversationId()，绝不采信 Prompt 传入的 conversationId；
 * 2. 自动透明解密服务端静态加密消息（ENC1:...），并严格跳过端到端加密消息（E2EE_TEXT）。
 */
@Component
public class SearchChatHistoryTool implements AgentTool {

    private final ConversationReadMapper conversationReadMapper;
    private final ObjectMapper objectMapper;
    private String messageEncryptionKey = "";

    public SearchChatHistoryTool(ConversationReadMapper conversationReadMapper, ObjectMapper objectMapper) {
        this.conversationReadMapper = conversationReadMapper;
        this.objectMapper = objectMapper;
    }

    @Autowired(required = false)
    public void configureEncryptionKey(
            @Value("${IM_MSG_ENC_KEY:}") String encKey,
            @Value("${JWT_SECRET:im-agent-local-dev-jwt-secret-key-32bytes!}") String jwtSecret) {
        this.messageEncryptionKey = (encKey != null && !encKey.isBlank()) ? encKey.trim() : jwtSecret;
    }

    @Override
    public String name() {
        return "search_chat_history";
    }

    @Override
    public String description() {
        return "检索当前会话的历史聊天记录，用于回答历史讨论结论或总结群聊内容（仅限当前会话权限范围）。";
    }

    @Override
    public String parametersSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "keyword": {
                      "type": "string",
                      "description": "可选检索关键词；留空则返回当前会话最近聊天记录用于总结"
                    },
                    "limit": {
                      "type": "integer",
                      "description": "返回消息条数上限，默认 15，最大 30"
                    }
                  }
                }
                """;
    }

    @Override
    public String execute(AgentToolContext context, String argumentsJson) {
        String keyword = "";
        int limit = 15;
        try {
            if (argumentsJson != null && !argumentsJson.isBlank()) {
                JsonNode node = objectMapper.readTree(argumentsJson);
                if (node.hasNonNull("keyword")) {
                    keyword = node.get("keyword").asText("").trim();
                }
                if (node.hasNonNull("limit")) {
                    limit = Math.min(Math.max(node.get("limit").asInt(15), 1), 30);
                }
            }
        } catch (Exception ignored) {
        }

        // 强制绑定当前会话 ID 进行权限隔离检索：
        // 统一拉取近期消息并在内存透明解密（支持 ENC2+AAD 与历史 ENC1），彻底避免 SQL LIKE 误命中密文 Base64 字符或通配符
        Long convId = context.getConversationId();
        List<ChatHistorySnippet> rows;
        if (keyword.isEmpty()) {
            rows = conversationReadMapper.selectRecentMessages(convId, limit);
        } else {
            List<ChatHistorySnippet> recent = conversationReadMapper.selectRecentMessages(convId, 200);
            if (recent != null && !recent.isEmpty()) {
                String kwLower = keyword.toLowerCase(Locale.ROOT);
                rows = recent.stream()
                        .filter(r -> !"E2EE_TEXT".equals(r.getMsgType()))
                        .filter(r -> decryptContent(r, convId).toLowerCase(Locale.ROOT).contains(kwLower))
                        .limit(limit)
                        .collect(Collectors.toList());
            } else {
                rows = Collections.emptyList();
            }
        }

        if (rows == null || rows.isEmpty()) {
            return keyword.isEmpty() ? "当前会话暂无历史消息。" : ("在当前会话中未检索到包含「" + keyword + "」的历史消息。");
        }
        Collections.reverse(rows);
        return rows.stream()
                .map(r -> {
                    String display = "E2EE_TEXT".equals(r.getMsgType())
                            ? "[端到端加密消息，AI 不可见]"
                            : truncateSnippet(decryptContent(r, convId));
                    return String.format("[#%d %s]: %s", r.getSeq(), r.getSenderNickname(), display);
                })
                .collect(Collectors.joining("\n"));
    }

    private String decryptContent(ChatHistorySnippet snippet, Long convId) {
        String raw = snippet.getContent() == null ? "" : snippet.getContent();
        if (messageEncryptionKey == null || messageEncryptionKey.isBlank()) {
            return raw;
        }
        String aad = convId == null ? null : "conv:" + convId;
        return SecretCryptoUtil.decryptAtRest(raw, messageEncryptionKey, aad);
    }

    private static String truncateSnippet(String text) {
        if (text == null) {
            return "";
        }
        String singleLine = text.replace('\r', ' ').replace('\n', ' ').trim();
        return singleLine.length() > 300 ? singleLine.substring(0, 300) + "..." : singleLine;
    }
}
