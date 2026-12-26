package com.imagent.server.service;

import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 富媒体文件安全与格式校验器（纯无状态、零存储/DB 依赖）：
 * 负责扩展名白名单、安全 MIME 映射、文件头魔数校验、HTML/SVG 嗅探拦截与安全文件名规范化。
 */
public final class FileMediaValidator {

    /** 仅允许安全位图内联预览，严禁 SVG/HTML 等脚本格式 */
    public static final Set<String> SAFE_INLINE_IMAGE_EXTS = Set.of(
            ".jpg", ".jpeg", ".png", ".gif", ".webp"
    );

    /** 安全音频/视频内联播放格式 */
    public static final Set<String> SAFE_INLINE_AV_EXTS = Set.of(
            ".webm", ".ogg", ".mp3", ".wav", ".m4a", ".mp4", ".mov"
    );

    /** 允许上传的媒体/文档/压缩包后缀白名单 */
    public static final Set<String> ALLOWED_EXTENSIONS = Set.of(
            ".jpg", ".jpeg", ".png", ".gif", ".webp",
            ".webm", ".ogg", ".mp3", ".wav", ".m4a", ".mp4", ".mov",
            ".pdf", ".txt", ".md", ".csv",
            ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
            ".zip"
    );

    private static final Map<String, String> SAFE_MIME_TYPES = Map.ofEntries(
            Map.entry(".jpg", "image/jpeg"),
            Map.entry(".jpeg", "image/jpeg"),
            Map.entry(".png", "image/png"),
            Map.entry(".gif", "image/gif"),
            Map.entry(".webp", "image/webp"),
            Map.entry(".webm", "video/webm"),
            Map.entry(".ogg", "audio/ogg"),
            Map.entry(".mp3", "audio/mpeg"),
            Map.entry(".wav", "audio/wav"),
            Map.entry(".m4a", "audio/mp4"),
            Map.entry(".mp4", "video/mp4"),
            Map.entry(".mov", "video/quicktime"),
            Map.entry(".pdf", "application/pdf"),
            Map.entry(".txt", "text/plain; charset=UTF-8"),
            Map.entry(".md", "text/plain; charset=UTF-8"),
            Map.entry(".csv", "text/csv; charset=UTF-8"),
            Map.entry(".doc", "application/msword"),
            Map.entry(".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            Map.entry(".xls", "application/vnd.ms-excel"),
            Map.entry(".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            Map.entry(".ppt", "application/vnd.ms-powerpoint"),
            Map.entry(".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
            Map.entry(".zip", "application/zip")
    );

    private FileMediaValidator() {
    }

    public static void assertAllowedExtension(String ext) {
        if (!ALLOWED_EXTENSIONS.contains(ext)) {
            throw new BizException(ErrorCode.BAD_REQUEST,
                    "不支持的文件类型（已拦截高危扩展名）: " + (ext == null || ext.isEmpty() ? "未知" : ext));
        }
    }

    public static String resolveSafeContentType(String fileName) {
        return SAFE_MIME_TYPES.getOrDefault(extractExtension(fileName), "application/octet-stream");
    }

    public static String resolveSafeContentTypeByExt(String ext, String clientContentType) {
        String contentType = SAFE_MIME_TYPES.getOrDefault(ext, "application/octet-stream");
        if (".webm".equals(ext) && clientContentType != null && clientContentType.toLowerCase().startsWith("audio/")) {
            return "audio/webm";
        }
        return contentType;
    }

    public static boolean isSafeInlineImage(String fileName) {
        return SAFE_INLINE_IMAGE_EXTS.contains(extractExtension(fileName));
    }

    public static boolean isSafeInlineMedia(String fileName) {
        String ext = extractExtension(fileName);
        return SAFE_INLINE_IMAGE_EXTS.contains(ext) || SAFE_INLINE_AV_EXTS.contains(ext);
    }

    /**
     * 文件头魔数校验，防止通过修改后缀名绕过白名单
     */
    public static void validateMagicBytes(String ext, byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            throw new BizException(ErrorCode.BAD_REQUEST, "文件内容为空");
        }
        boolean valid = switch (ext) {
            case ".jpg", ".jpeg" -> bytes.length >= 3
                    && (bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8 && (bytes[2] & 0xFF) == 0xFF;
            case ".png" -> bytes.length >= 8
                    && (bytes[0] & 0xFF) == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47
                    && bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A;
            case ".gif" -> bytes.length >= 6
                    && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == '8'
                    && (bytes[4] == '7' || bytes[4] == '9') && bytes[5] == 'a';
            case ".webp" -> bytes.length >= 12
                    && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                    && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P';
            case ".webm" -> bytes.length >= 4
                    && (bytes[0] & 0xFF) == 0x1A && (bytes[1] & 0xFF) == 0x45
                    && (bytes[2] & 0xFF) == 0xDF && (bytes[3] & 0xFF) == 0xA3;
            case ".ogg" -> bytes.length >= 4
                    && bytes[0] == 'O' && bytes[1] == 'g' && bytes[2] == 'g' && bytes[3] == 'S';
            case ".wav" -> bytes.length >= 12
                    && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                    && bytes[8] == 'W' && bytes[9] == 'A' && bytes[10] == 'V' && bytes[11] == 'E';
            case ".mp3" -> bytes.length >= 3
                    && ((bytes[0] == 'I' && bytes[1] == 'D' && bytes[2] == '3')
                    || ((bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xE0) == 0xE0));
            case ".mp4", ".m4a", ".mov" -> bytes.length >= 8
                    && ((bytes[4] == 'f' && bytes[5] == 't' && bytes[6] == 'y' && bytes[7] == 'p')
                    || (bytes[4] == 'm' && bytes[5] == 'o' && bytes[6] == 'o' && bytes[7] == 'v')
                    || (bytes[4] == 'w' && bytes[5] == 'i' && bytes[6] == 'd' && bytes[7] == 'e')
                    || (bytes[4] == 'm' && bytes[5] == 'd' && bytes[6] == 'a' && bytes[7] == 't'));
            case ".pdf" -> bytes.length >= 4
                    && bytes[0] == '%' && bytes[1] == 'P' && bytes[2] == 'D' && bytes[3] == 'F';
            case ".zip", ".docx", ".xlsx", ".pptx" -> bytes.length >= 4
                    && bytes[0] == 'P' && bytes[1] == 'K'
                    && (bytes[2] == 0x03 || bytes[2] == 0x05 || bytes[2] == 0x07);
            case ".doc", ".xls", ".ppt" -> bytes.length >= 8
                    && (bytes[0] & 0xFF) == 0xD0 && (bytes[1] & 0xFF) == 0xCF
                    && (bytes[2] & 0xFF) == 0x11 && (bytes[3] & 0xFF) == 0xE0;
            case ".txt", ".md", ".csv" -> !looksLikeHtmlScript(bytes);
            default -> false;
        };
        if (!valid) {
            throw new BizException(ErrorCode.BAD_REQUEST, "文件内容与扩展名不匹配或包含不安全内容");
        }
    }

    static boolean looksLikeHtmlScript(byte[] bytes) {
        int probeLen = Math.min(bytes.length, 1024);
        String head = new String(bytes, 0, probeLen, StandardCharsets.UTF_8);
        // 剥离 UTF-8 BOM、前导空白、XML 声明与 HTML 注释，彻底杜绝 MIME 嗅探绕过
        int pos = 0;
        int len = head.length();
        while (pos < len) {
            char ch = head.charAt(pos);
            if (ch == '\uFEFF' || Character.isWhitespace(ch) || ch == '\0') {
                pos++;
                continue;
            }
            if (head.startsWith("<!--", pos)) {
                int end = head.indexOf("-->", pos + 4);
                if (end < 0) {
                    break;
                }
                pos = end + 3;
                continue;
            }
            if (head.startsWith("<?", pos)) {
                int end = head.indexOf("?>", pos + 2);
                if (end < 0) {
                    break;
                }
                pos = end + 2;
                continue;
            }
            break;
        }
        String normalized = head.substring(pos).toLowerCase(Locale.ROOT);
        return normalized.startsWith("<!doctype html")
                || normalized.startsWith("<html")
                || normalized.startsWith("<script")
                || normalized.startsWith("<svg")
                || normalized.startsWith("<iframe")
                || normalized.startsWith("<object")
                || normalized.startsWith("<embed")
                || normalized.startsWith("<body");
    }

    public static String sanitizeFileName(String raw) {
        if (raw == null || raw.isBlank()) {
            return "file_" + System.currentTimeMillis();
        }
        // 纯字符串扫描提取基名并替换控制字符/非法文件名字符（零正则编译、避免 Windows Path.of 异常）
        int lastSlash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
        int start = lastSlash >= 0 ? lastSlash + 1 : 0;
        int len = raw.length();
        StringBuilder sb = new StringBuilder(len - start);
        for (int i = start; i < len; i++) {
            char c = raw.charAt(i);
            if (c < 0x20 || c == 0x7F || c == '\\' || c == '/' || c == ':'
                    || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|') {
                sb.append('_');
            } else {
                sb.append(c);
            }
        }
        String cleaned = sb.toString().trim();
        if (cleaned.isEmpty() || ".".equals(cleaned) || "..".equals(cleaned)) {
            return "file_" + System.currentTimeMillis();
        }
        return cleaned;
    }

    public static String extractExtension(String fileName) {
        if (fileName == null || fileName.isEmpty()) {
            return "";
        }
        int idx = fileName.lastIndexOf('.');
        int len = fileName.length();
        if (idx > 0 && idx < len - 1 && (len - idx) <= 10) {
            boolean needsLower = false;
            for (int i = idx + 1; i < len; i++) {
                char c = fileName.charAt(i);
                if (c >= 'A' && c <= 'Z') {
                    needsLower = true;
                } else if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))) {
                    return "";
                }
            }
            String ext = fileName.substring(idx);
            return needsLower ? ext.toLowerCase(Locale.ROOT) : ext;
        }
        return "";
    }
}
