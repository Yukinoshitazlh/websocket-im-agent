package com.imagent.server.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.server.entity.ImMessage;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

/**
 * 消息预览、@提及扩展元数据与媒体附件 URL 重签助手（从 MessageService 拆分的单一职责协作者）
 */
public class MessageAttachmentHelper {

    private static final List<String> MEDIA_URL_FIELDS = List.of("url", "thumbnailUrl");
    private static final Pattern LOCAL_UPLOAD_PATH_PATTERN = Pattern.compile("^/uploads/\\d{8}/[A-Za-z0-9._-]+$");

    private final ObjectMapper objectMapper;
    private FileSignService fileSignService;
    private FileStorageService fileStorageService;

    public MessageAttachmentHelper(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    public void setFileSignService(FileSignService fileSignService) {
        this.fileSignService = fileSignService;
    }

    public void setFileStorageService(FileStorageService fileStorageService) {
        this.fileStorageService = fileStorageService;
    }

    public String buildPreview(String msgType, String content) {
        String safe = content == null ? "" : content;
        if ("E2EE_TEXT".equals(msgType)) {
            return "[私密加密消息]";
        }
        if ("IMAGE".equals(msgType)) {
            return "[图片]";
        }
        if ("AUDIO".equals(msgType)) {
            return "[语音]";
        }
        if ("VIDEO".equals(msgType)) {
            return "[视频]";
        }
        if ("FILE".equals(msgType)) {
            return "[文件] " + (safe.length() > 40 ? safe.substring(0, 40) : safe);
        }
        if ("FORWARD_BUNDLE".equals(msgType)) {
            return "[聊天记录] " + (safe.length() > 36 ? safe.substring(0, 36) : safe);
        }
        if ("CALL_RECORD".equals(msgType)) {
            return "[通话] " + safe;
        }
        return safe.length() > 60 ? safe.substring(0, 60) + "..." : safe;
    }

    public String mergeAtUsersIntoExtra(String extra, List<String> atUserIds) {
        if (atUserIds == null || atUserIds.isEmpty()) {
            return extra;
        }
        try {
            ObjectNode root;
            if (extra != null && !extra.isBlank()) {
                JsonNode parsed = objectMapper.readTree(extra);
                root = parsed.isObject() ? (ObjectNode) parsed : objectMapper.createObjectNode();
            } else {
                root = objectMapper.createObjectNode();
            }
            ArrayNode arr = objectMapper.createArrayNode();
            atUserIds.forEach(arr::add);
            root.set("atUserIds", arr);
            return objectMapper.writeValueAsString(root);
        } catch (Exception e) {
            return extra;
        }
    }

    public List<String> extractAtUserIds(String extra) {
        if (extra == null || extra.isBlank()) {
            return Collections.emptyList();
        }
        try {
            JsonNode root = objectMapper.readTree(extra);
            JsonNode arr = root.get("atUserIds");
            if (arr != null && arr.isArray()) {
                List<String> list = new ArrayList<>(arr.size());
                arr.forEach(n -> list.add(n.asText()));
                return list;
            }
        } catch (Exception ignored) {
        }
        return Collections.emptyList();
    }

    public void validateClientMediaUrl(Long senderId, String rawUrl) {
        if (fileStorageService == null || rawUrl == null || rawUrl.isBlank()) {
            return;
        }
        String u = rawUrl.trim();
        if (!fileStorageService.isValidManagedMediaReferenceForSender(senderId, u)) {
            throw new BizException(ErrorCode.FORBIDDEN, "附件路径不存在或无权引用该托管文件");
        }
    }

    public void validateClientExtraAttachments(Long senderId, String extra) {
        if (extra == null || extra.isBlank()) {
            return;
        }
        JsonNode node;
        try {
            node = objectMapper.readTree(extra);
        } catch (Exception e) {
            throw new BizException(ErrorCode.BAD_REQUEST, "消息扩展字段必须是合法 JSON");
        }
        if (fileStorageService == null || !node.isObject()) {
            return;
        }
        for (String field : MEDIA_URL_FIELDS) {
            if (node.hasNonNull(field) && node.get(field).isTextual()) {
                validateClientMediaUrl(senderId, node.get(field).asText());
            }
        }
    }

    public String extractReplyThumbnailUrl(ImMessage replied, String replyPlain) {
        if (replied == null || Integer.valueOf(2).equals(replied.getStatus()) || !"IMAGE".equals(replied.getMsgType())) {
            return null;
        }
        String candidate = null;
        String extra = replied.getExtra();
        if (extra != null && !extra.isBlank()) {
            try {
                JsonNode node = objectMapper.readTree(extra);
                if (node.isObject()) {
                    if (node.hasNonNull("thumbnailUrl") && node.get("thumbnailUrl").isTextual()) {
                        candidate = node.get("thumbnailUrl").asText().trim();
                    }
                    if ((candidate == null || candidate.isBlank()) && node.hasNonNull("url") && node.get("url").isTextual()) {
                        candidate = node.get("url").asText().trim();
                    }
                }
            } catch (Exception ignored) {
            }
        }
        if ((candidate == null || candidate.isBlank()) && replyPlain != null && !replyPlain.isBlank()) {
            candidate = replyPlain.trim();
        }
        return resignSingleMediaUrl(candidate);
    }

    public String resignSingleMediaUrl(String url) {
        if (url == null || url.isBlank()) {
            return null;
        }
        String u = url.trim();
        int qIdx = u.indexOf('?');
        String cleanPath = qIdx >= 0 ? u.substring(0, qIdx) : u;
        if (fileSignService != null && LOCAL_UPLOAD_PATH_PATTERN.matcher(cleanPath).matches()) {
            return fileSignService.signLocalUrl(cleanPath);
        }
        if (fileStorageService != null && (u.startsWith("http://") || u.startsWith("https://"))) {
            String resigned = fileStorageService.resignMinioUrlIfNeeded(u);
            if (resigned != null && !resigned.isBlank()) {
                return resigned;
            }
        }
        return u;
    }

    public String resignExtraLocalUrls(String extra) {
        if ((fileSignService == null && fileStorageService == null) || extra == null || extra.isBlank()) {
            return extra;
        }
        try {
            JsonNode node = objectMapper.readTree(extra);
            if (!node.isObject()) {
                return extra;
            }
            ObjectNode obj = (ObjectNode) node;
            boolean changed = false;
            for (String field : MEDIA_URL_FIELDS) {
                if (obj.hasNonNull(field) && obj.get(field).isTextual()) {
                    String u = obj.get(field).asText().trim();
                    String resigned = resignSingleMediaUrl(u);
                    if (resigned != null && !resigned.equals(u)) {
                        obj.put(field, resigned);
                        changed = true;
                    }
                }
            }
            return changed ? objectMapper.writeValueAsString(obj) : extra;
        } catch (Exception e) {
            return extra;
        }
    }
}
