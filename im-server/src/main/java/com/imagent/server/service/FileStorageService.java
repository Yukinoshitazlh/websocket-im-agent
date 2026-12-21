package com.imagent.server.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.imagent.common.constant.RedisKeys;
import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.server.config.StorageProperties;
import com.imagent.server.dto.FileUploadVO;
import com.imagent.server.entity.ImFileObject;
import com.imagent.server.mapper.ImFileObjectMapper;
import io.minio.BucketExistsArgs;
import io.minio.GetObjectArgs;
import io.minio.GetPresignedObjectUrlArgs;
import io.minio.MakeBucketArgs;
import io.minio.MinioClient;
import io.minio.PutObjectArgs;
import io.minio.SetBucketPolicyArgs;
import io.minio.http.Method;
import lombok.extern.slf4j.Slf4j;
import net.coobird.thumbnailator.Thumbnails;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 富媒体与文件存储服务（v4.0 产品化升级）：
 * 1. 严格扩展名白名单 + 文件头魔数校验（新增安全音频/视频格式支持）；
 * 2. SHA-256 唯一索引秒传 + 大文件分片上传（最大 100MB）合并；
 * 3. 复用成熟库 Thumbnailator 自动生成图片缩略图（max 480px，大幅降低聊天流流量）；
 * 4. 支持 MinIO 私有桶预签名与本地 HMAC-SHA256 防盗链签名 URL。
 */
@Slf4j
@Service
public class FileStorageService {

    private static final long MAX_BYTES = 20L * 1024 * 1024;
    private static final long MAX_CHUNKED_BYTES = 100L * 1024 * 1024;
    private static final long MAX_SINGLE_CHUNK_BYTES = 10L * 1024 * 1024;
    private static final long MAX_STT_READ_BYTES = 25L * 1024 * 1024;
    private static final long THUMB_THRESHOLD_BYTES = 35L * 1024;
    private static final DateTimeFormatter DATE_FMT = DateTimeFormatter.ofPattern("yyyyMMdd");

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

    private final ImFileObjectMapper fileObjectMapper;
    private final StorageProperties properties;
    private final MinioClient minioClient;
    private final AtomicBoolean bucketReady = new AtomicBoolean(false);
    private FileSignService fileSignService;
    private StringRedisTemplate redisTemplate;
    private ObjectMapper objectMapper = new ObjectMapper();

    public FileStorageService(ImFileObjectMapper fileObjectMapper, StorageProperties properties) {
        this.fileObjectMapper = fileObjectMapper;
        this.properties = properties;
        this.minioClient = MinioClient.builder()
                .endpoint(properties.getMinioEndpoint())
                .credentials(properties.getMinioAccessKey(), properties.getMinioSecretKey())
                .build();
    }

    @Autowired(required = false)
    public void setFileSignService(FileSignService fileSignService) {
        this.fileSignService = fileSignService;
    }

    @Autowired(required = false)
    public void setRedisTemplate(StringRedisTemplate redisTemplate) {
        this.redisTemplate = redisTemplate;
    }

    @Autowired(required = false)
    public void setObjectMapper(ObjectMapper objectMapper) {
        if (objectMapper != null) {
            this.objectMapper = objectMapper;
        }
    }

    public FileUploadVO checkInstantUpload(Long uploaderId, String sha256) {
        if (uploaderId == null || sha256 == null || sha256.length() != 64) {
            return null;
        }
        ImFileObject existing = fileObjectMapper.selectOne(new LambdaQueryWrapper<ImFileObject>()
                .eq(ImFileObject::getSha256, sha256.toLowerCase())
                .eq(ImFileObject::getUploaderId, uploaderId)
                .last("LIMIT 1"));
        return existing == null ? null : toVO(existing, true);
    }

    /**
     * 校验消息 extra 中引用的本地 /uploads/{dateDir}/{fileName} 路径确实存在且归属合法上传记录，
     * 防止客户端伪造任意本地路径借由消息重签接口绕过附件签名与跨用户隔离。
     */
    public boolean isValidLocalUploadPathForSender(Long senderId, String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return true;
        }
        String trimmed = rawUrl.trim();
        int qIdx = trimmed.indexOf('?');
        String clean = qIdx >= 0 ? trimmed.substring(0, qIdx) : trimmed;
        if (!clean.startsWith("/uploads/")) {
            return true;
        }
        if (!clean.matches("^/uploads/\\d{8}/[A-Za-z0-9._-]+$")) {
            return false;
        }
        String relKey = clean.substring("/uploads/".length());
        // 缩略图（thumb_xxx.jpg）可能对应原图记录中的 thumbnailUrl，允许按 objectKey / url / thumbnailUrl 匹配
        Long matched = fileObjectMapper.selectCount(new LambdaQueryWrapper<ImFileObject>()
                .eq(senderId != null, ImFileObject::getUploaderId, senderId)
                .and(w -> w.eq(ImFileObject::getObjectKey, relKey)
                        .or().eq(ImFileObject::getUrl, clean)
                        .or().eq(ImFileObject::getThumbnailUrl, clean)));
        return matched != null && matched > 0;
    }

    public FileUploadVO upload(Long uploaderId, MultipartFile file) {
        return upload(uploaderId, file, null);
    }

    public FileUploadVO upload(Long uploaderId, MultipartFile file, Integer durationSec) {
        if (file == null || file.isEmpty()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "上传文件不能为空");
        }
        if (file.getSize() > MAX_BYTES) {
            throw new BizException(ErrorCode.BAD_REQUEST, "单次直传不能超过 20MB，大文件请使用分片上传");
        }

        String originalName = sanitizeFileName(file.getOriginalFilename());
        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "读取文件失败");
        }
        return persistValidatedBytes(uploaderId, originalName, bytes, durationSec, file.getContentType());
    }

    /**
     * 大文件分片上传 1/3：初始化上传会话（支持 SHA-256 秒传直接命中）
     */
    public Map<String, Object> initChunkUpload(Long uploaderId,
                                               String rawFileName,
                                               long fileSize,
                                               String sha256,
                                               int totalChunks,
                                               Integer durationSec) {
        if (fileSize <= 0 || fileSize > MAX_CHUNKED_BYTES) {
            throw new BizException(ErrorCode.BAD_REQUEST, "分片上传文件大小需在 1B ~ 100MB 之间");
        }
        if (totalChunks < 1 || totalChunks > 200) {
            throw new BizException(ErrorCode.BAD_REQUEST, "分片数量不合法（1~200）");
        }
        String originalName = sanitizeFileName(rawFileName);
        String ext = extractExtension(originalName);
        if (!ALLOWED_EXTENSIONS.contains(ext)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "不支持的文件类型（已拦截高危扩展名）: " + (ext.isEmpty() ? "未知" : ext));
        }

        FileUploadVO instant = checkInstantUpload(uploaderId, sha256);
        if (instant != null) {
            instant.setFileName(originalName);
            Map<String, Object> res = new LinkedHashMap<>();
            res.put("instantHit", true);
            res.put("file", instant);
            return res;
        }

        String uploadId = UUID.randomUUID().toString().replace("-", "");
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("uploaderId", uploaderId);
        meta.put("fileName", originalName);
        meta.put("fileSize", fileSize);
        meta.put("totalChunks", totalChunks);
        meta.put("durationSec", durationSec == null ? 0 : durationSec);

        try {
            Path dir = chunkDir(uploadId);
            Files.createDirectories(dir);
            if (redisTemplate != null) {
                redisTemplate.opsForValue().set(
                        RedisKeys.chunkUploadMeta(uploadId),
                        objectMapper.writeValueAsString(meta),
                        Duration.ofHours(1)
                );
            } else {
                Files.writeString(dir.resolve("meta.json"), objectMapper.writeValueAsString(meta));
            }
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "初始化分片上传失败: " + e.getMessage());
        }

        Map<String, Object> res = new LinkedHashMap<>();
        res.put("instantHit", false);
        res.put("uploadId", uploadId);
        res.put("uploadedChunks", List.of());
        return res;
    }

    /**
     * 大文件分片上传 2/3：接收单个分片
     */
    public Map<String, Object> uploadChunkPart(Long uploaderId, String uploadId, int chunkIndex, MultipartFile chunk) {
        Map<String, Object> meta = loadChunkMeta(uploadId);
        long owner = ((Number) meta.get("uploaderId")).longValue();
        int totalChunks = ((Number) meta.get("totalChunks")).intValue();
        if (owner != uploaderId) {
            throw new BizException(ErrorCode.FORBIDDEN, "无权操作该分片上传会话");
        }
        if (chunkIndex < 0 || chunkIndex >= totalChunks || chunk == null || chunk.isEmpty()) {
            throw new BizException(ErrorCode.BAD_REQUEST, "分片序号或内容不合法");
        }
        if (chunk.getSize() > MAX_SINGLE_CHUNK_BYTES) {
            throw new BizException(ErrorCode.BAD_REQUEST, "单个文件分片不能超过 10MB");
        }
        try {
            Path partPath = chunkDir(uploadId).resolve("part_" + chunkIndex + ".bin");
            Files.createDirectories(partPath.getParent());
            try (InputStream in = chunk.getInputStream()) {
                Files.copy(in, partPath, StandardCopyOption.REPLACE_EXISTING);
            }
            return Map.of("uploadId", uploadId, "chunkIndex", chunkIndex, "received", true);
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "写入文件分片失败: " + e.getMessage());
        }
    }

    /**
     * 大文件分片上传 3/3：流式合并到临时文件、增量计算 SHA-256 并校验魔数（避免 100MB 全量读入堆内存引发 OOM）
     */
    public FileUploadVO completeChunkUpload(Long uploaderId, String uploadId) {
        Map<String, Object> meta = loadChunkMeta(uploadId);
        long owner = ((Number) meta.get("uploaderId")).longValue();
        int totalChunks = ((Number) meta.get("totalChunks")).intValue();
        String fileName = String.valueOf(meta.get("fileName"));
        int dur = meta.get("durationSec") instanceof Number n ? n.intValue() : 0;
        Integer durationSec = dur > 0 ? dur : null;
        if (owner != uploaderId) {
            throw new BizException(ErrorCode.FORBIDDEN, "无权合并该分片上传会话");
        }

        Path dir = chunkDir(uploadId);
        Path mergedFile = dir.resolve("merged.tmp");
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            ByteArrayOutputStream headerBuf = new ByteArrayOutputStream(512);
            long totalSize = 0L;
            byte[] buf = new byte[64 * 1024];
            try (OutputStream out = Files.newOutputStream(mergedFile)) {
                for (int i = 0; i < totalChunks; i++) {
                    Path partPath = dir.resolve("part_" + i + ".bin");
                    if (!Files.exists(partPath)) {
                        throw new BizException(ErrorCode.BAD_REQUEST, "缺少第 " + i + " 个文件分片，请重试");
                    }
                    try (InputStream in = Files.newInputStream(partPath)) {
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            totalSize += n;
                            if (totalSize > MAX_CHUNKED_BYTES) {
                                throw new BizException(ErrorCode.BAD_REQUEST, "合并后文件超过 100MB 限制");
                            }
                            out.write(buf, 0, n);
                            md.update(buf, 0, n);
                            if (headerBuf.size() < 512) {
                                headerBuf.write(buf, 0, Math.min(n, 512 - headerBuf.size()));
                            }
                        }
                    }
                }
            }
            String sha256 = HexFormat.of().formatHex(md.digest());
            return persistValidatedFile(uploaderId, fileName, mergedFile, totalSize, headerBuf.toByteArray(), sha256, durationSec);
        } catch (BizException e) {
            throw e;
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "合并分片文件失败: " + e.getMessage());
        } finally {
            cleanupChunkDir(dir, uploadId);
        }
    }

    private FileUploadVO persistValidatedFile(Long uploaderId,
                                              String originalName,
                                              Path sourceFile,
                                              long fileSize,
                                              byte[] headerBytes,
                                              String sha256,
                                              Integer durationSec) throws Exception {
        String ext = extractExtension(originalName);
        if (!ALLOWED_EXTENSIONS.contains(ext)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "不支持的文件类型（已拦截高危扩展名）: " + (ext.isEmpty() ? "未知" : ext));
        }
        validateMagicBytes(ext, headerBytes);

        ImFileObject existing = fileObjectMapper.selectOne(new LambdaQueryWrapper<ImFileObject>()
                .eq(ImFileObject::getSha256, sha256));
        if (existing != null) {
            log.info("分片上传命中 SHA-256 秒传: sha256={}, fileName={}", sha256, existing.getFileName());
            FileUploadVO vo = toVO(existing, true);
            vo.setFileName(originalName);
            if (vo.getDurationSec() == null && durationSec != null) {
                vo.setDurationSec(durationSec);
            }
            return vo;
        }

        String contentType = SAFE_MIME_TYPES.getOrDefault(ext, "application/octet-stream");
        String dateDir = LocalDate.now().format(DATE_FMT);
        String baseUuid = UUID.randomUUID().toString().replace("-", "");
        String objectKey = dateDir + "/" + baseUuid + ext;

        String storageType;
        String url;
        if ("LOCAL".equalsIgnoreCase(properties.getMode())) {
            storageType = "LOCAL";
            url = saveLocalFromFile(objectKey, sourceFile);
        } else {
            String minioUrl = tryUploadMinioFromFile(objectKey, sourceFile, fileSize, contentType);
            if (minioUrl != null) {
                storageType = "MINIO";
                url = minioUrl;
            } else if ("MINIO".equalsIgnoreCase(properties.getMode())) {
                throw new BizException(ErrorCode.INTERNAL_ERROR, "MinIO 对象存储不可用，请确认服务已启动");
            } else {
                storageType = "LOCAL";
                url = saveLocalFromFile(objectKey, sourceFile);
            }
        }

        String thumbnailUrl = null;
        if (fileSize >= THUMB_THRESHOLD_BYTES && fileSize <= MAX_BYTES
                && (".jpg".equals(ext) || ".jpeg".equals(ext) || ".png".equals(ext))) {
            thumbnailUrl = tryGenerateThumbnail(ext, Files.readAllBytes(sourceFile), dateDir, baseUuid, storageType);
        }

        ImFileObject entity = new ImFileObject();
        entity.setSha256(sha256);
        entity.setFileName(originalName);
        entity.setContentType(contentType);
        entity.setFileSize(fileSize);
        entity.setStorageType(storageType);
        entity.setObjectKey(objectKey);
        entity.setUrl(url);
        entity.setThumbnailUrl(thumbnailUrl);
        entity.setDurationSec(durationSec);
        entity.setUploaderId(uploaderId);

        try {
            fileObjectMapper.insert(entity);
            return toVO(entity, false);
        } catch (DuplicateKeyException e) {
            ImFileObject raceExisting = fileObjectMapper.selectOne(new LambdaQueryWrapper<ImFileObject>()
                    .eq(ImFileObject::getSha256, sha256));
            return raceExisting != null ? toVO(raceExisting, true) : toVO(entity, false);
        }
    }

    /**
     * 定期清理超过 2 小时未合并完成的残留分片目录，防止磁盘空间泄漏
     */
    @Scheduled(fixedDelay = 1_800_000L)
    public void cleanupStaleChunkDirs() {
        try {
            Path chunksRoot = Path.of(properties.getLocalDir()).toAbsolutePath().normalize().resolve(".chunks");
            if (!Files.isDirectory(chunksRoot)) {
                return;
            }
            Instant cutoff = Instant.now().minus(Duration.ofHours(2));
            try (var dirs = Files.list(chunksRoot)) {
                dirs.filter(Files::isDirectory).forEach(d -> {
                    try {
                        if (Files.getLastModifiedTime(d).toInstant().isBefore(cutoff)) {
                            cleanupChunkDir(d, d.getFileName().toString());
                        }
                    } catch (Exception ignored) {
                    }
                });
            }
        } catch (Exception e) {
            log.debug("清理残留分片目录跳过异常: {}", e.getMessage());
        }
    }

    /**
     * 为历史消息中的 MinIO 对象链接重新签发有效预签名 URL（解决 1 小时过期后历史图片/缩略图失效）
     */
    public String resignMinioUrlIfNeeded(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank() || !properties.isMinioPresignedEnabled()) {
            return rawUrl;
        }
        String objectKey = extractMinioObjectKey(rawUrl);
        if (objectKey == null) {
            return rawUrl;
        }
        try {
            return resolveMinioAccessUrl(objectKey);
        } catch (Exception e) {
            log.debug("重签 MinIO 预签名链接失败（保留原链）: key={}, err={}", objectKey, e.getMessage());
            return rawUrl;
        }
    }

    /**
     * 读取本地或 MinIO 中的音频/媒体文件字节（供语音转文字在 LOCAL 与 MINIO 两种存储模式下通用）
     */
    public byte[] loadMediaBytesByUrl(String url) {
        if (url == null || url.isBlank()) {
            return null;
        }
        try {
            String pathPart = url.trim();
            int qIdx = pathPart.indexOf('?');
            if (qIdx >= 0) {
                pathPart = pathPart.substring(0, qIdx);
            }
            if (pathPart.startsWith("/uploads/")) {
                String rel = pathPart.substring("/uploads/".length());
                String[] parts = rel.split("/", 2);
                if (parts.length == 2) {
                    Path local = resolveLocalFile(parts[0], parts[1]);
                    if (Files.exists(local) && Files.size(local) <= MAX_STT_READ_BYTES) {
                        return Files.readAllBytes(local);
                    }
                }
                return null;
            }
            String objectKey = extractMinioObjectKey(url);
            if (objectKey != null) {
                try (InputStream in = minioClient.getObject(GetObjectArgs.builder()
                        .bucket(properties.getMinioBucket())
                        .object(objectKey)
                        .build())) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] buf = new byte[16 * 1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (out.size() + n > MAX_STT_READ_BYTES) {
                            return null;
                        }
                        out.write(buf, 0, n);
                    }
                    return out.toByteArray();
                }
            }
        } catch (Exception e) {
            log.warn("读取媒体文件字节失败: url={}, err={}", url, e.getMessage());
        }
        return null;
    }

    private String extractMinioObjectKey(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return null;
        }
        String clean = rawUrl.trim();
        int qIdx = clean.indexOf('?');
        if (qIdx >= 0) {
            clean = clean.substring(0, qIdx);
        }
        String bucketSeg = "/" + properties.getMinioBucket() + "/";
        int idx = clean.indexOf(bucketSeg);
        if (idx >= 0) {
            String candidate = clean.substring(idx + bucketSeg.length());
            if (candidate.matches("^\\d{8}/[A-Za-z0-9._-]+$")) {
                return candidate;
            }
        }
        return null;
    }

    private FileUploadVO persistValidatedBytes(Long uploaderId,
                                               String originalName,
                                               byte[] bytes,
                                               Integer durationSec,
                                               String clientContentType) {
        String ext = extractExtension(originalName);
        if (!ALLOWED_EXTENSIONS.contains(ext)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "不支持的文件类型（已拦截高危扩展名）: " + (ext.isEmpty() ? "未知" : ext));
        }

        String sha256;
        try {
            validateMagicBytes(ext, bytes);
            sha256 = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (BizException e) {
            throw e;
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "读取文件或计算 SHA-256 失败");
        }

        ImFileObject existing = fileObjectMapper.selectOne(new LambdaQueryWrapper<ImFileObject>()
                .eq(ImFileObject::getSha256, sha256));
        if (existing != null) {
            log.info("文件上传命中 SHA-256 秒传: sha256={}, fileName={}", sha256, existing.getFileName());
            FileUploadVO vo = toVO(existing, true);
            vo.setFileName(originalName);
            if (vo.getDurationSec() == null && durationSec != null) {
                vo.setDurationSec(durationSec);
            }
            return vo;
        }

        String contentType = SAFE_MIME_TYPES.getOrDefault(ext, "application/octet-stream");
        if (".webm".equals(ext) && clientContentType != null && clientContentType.toLowerCase().startsWith("audio/")) {
            contentType = "audio/webm";
        }
        String dateDir = LocalDate.now().format(DATE_FMT);
        String baseUuid = UUID.randomUUID().toString().replace("-", "");
        String objectKey = dateDir + "/" + baseUuid + ext;

        String storageType;
        String url;
        if ("LOCAL".equalsIgnoreCase(properties.getMode())) {
            storageType = "LOCAL";
            url = saveLocally(objectKey, bytes);
        } else {
            String minioUrl = tryUploadMinio(objectKey, bytes, contentType);
            if (minioUrl != null) {
                storageType = "MINIO";
                url = minioUrl;
            } else if ("MINIO".equalsIgnoreCase(properties.getMode())) {
                throw new BizException(ErrorCode.INTERNAL_ERROR, "MinIO 对象存储不可用，请确认服务已启动");
            } else {
                storageType = "LOCAL";
                url = saveLocally(objectKey, bytes);
            }
        }

        // 使用成熟库 Thumbnailator 自动为大图生成轻量化 JPEG 缩略图
        String thumbnailUrl = tryGenerateThumbnail(ext, bytes, dateDir, baseUuid, storageType);

        ImFileObject entity = new ImFileObject();
        entity.setSha256(sha256);
        entity.setFileName(originalName);
        entity.setContentType(contentType);
        entity.setFileSize((long) bytes.length);
        entity.setStorageType(storageType);
        entity.setObjectKey(objectKey);
        entity.setUrl(url);
        entity.setThumbnailUrl(thumbnailUrl);
        entity.setDurationSec(durationSec);
        entity.setUploaderId(uploaderId);

        try {
            fileObjectMapper.insert(entity);
            return toVO(entity, false);
        } catch (DuplicateKeyException e) {
            ImFileObject raceExisting = fileObjectMapper.selectOne(new LambdaQueryWrapper<ImFileObject>()
                    .eq(ImFileObject::getSha256, sha256));
            return raceExisting != null ? toVO(raceExisting, true) : toVO(entity, false);
        }
    }

    private String tryGenerateThumbnail(String ext, byte[] bytes, String dateDir, String baseUuid, String storageType) {
        if (bytes.length < THUMB_THRESHOLD_BYTES) {
            return null;
        }
        if (!".jpg".equals(ext) && !".jpeg".equals(ext) && !".png".equals(ext)) {
            return null;
        }
        try (ByteArrayInputStream in = new ByteArrayInputStream(bytes);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            Thumbnails.of(in)
                    .size(480, 480)
                    .outputFormat("jpg")
                    .outputQuality(0.78)
                    .toOutputStream(out);
            byte[] thumbBytes = out.toByteArray();
            if (thumbBytes.length == 0 || thumbBytes.length >= bytes.length) {
                return null;
            }
            String thumbKey = dateDir + "/thumb_" + baseUuid + ".jpg";
            if ("MINIO".equalsIgnoreCase(storageType)) {
                String minioThumb = tryUploadMinio(thumbKey, thumbBytes, "image/jpeg");
                if (minioThumb != null) {
                    return minioThumb;
                }
            }
            return saveLocally(thumbKey, thumbBytes);
        } catch (Exception e) {
            log.debug("跳过生成图片缩略图: ext={}, err={}", ext, e.getMessage());
            return null;
        }
    }

    public Path resolveLocalFile(String dateDir, String fileName) {
        if (dateDir == null || !dateDir.matches("\\d{8}")
                || fileName == null || !fileName.matches("[a-zA-Z0-9._-]+")) {
            throw new BizException(ErrorCode.BAD_REQUEST, "非法文件路径");
        }
        String ext = extractExtension(fileName);
        if (!ALLOWED_EXTENSIONS.contains(ext)) {
            throw new BizException(ErrorCode.FORBIDDEN, "禁止访问该类型文件");
        }
        Path root = Path.of(properties.getLocalDir()).toAbsolutePath().normalize();
        Path target = root.resolve(dateDir).resolve(fileName).normalize();
        if (!target.startsWith(root) || !Files.exists(target) || !Files.isRegularFile(target)) {
            throw new BizException(ErrorCode.NOT_FOUND, "文件不存在");
        }
        return target;
    }

    public String resolveSafeContentType(String fileName) {
        return SAFE_MIME_TYPES.getOrDefault(extractExtension(fileName), "application/octet-stream");
    }

    public boolean isSafeInlineImage(String fileName) {
        return SAFE_INLINE_IMAGE_EXTS.contains(extractExtension(fileName));
    }

    public boolean isSafeInlineMedia(String fileName) {
        String ext = extractExtension(fileName);
        return SAFE_INLINE_IMAGE_EXTS.contains(ext) || SAFE_INLINE_AV_EXTS.contains(ext);
    }

    /**
     * 文件头魔数校验，防止通过修改后缀名绕过白名单
     */
    void validateMagicBytes(String ext, byte[] bytes) {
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

    private Path chunkDir(String uploadId) {
        if (uploadId == null || !uploadId.matches("[a-zA-Z0-9_-]{8,64}")) {
            throw new BizException(ErrorCode.BAD_REQUEST, "非法 uploadId");
        }
        return Path.of(properties.getLocalDir()).toAbsolutePath().normalize().resolve(".chunks").resolve(uploadId);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> loadChunkMeta(String uploadId) {
        try {
            String raw = redisTemplate != null ? redisTemplate.opsForValue().get(RedisKeys.chunkUploadMeta(uploadId)) : null;
            if (raw == null || raw.isBlank()) {
                Path metaFile = chunkDir(uploadId).resolve("meta.json");
                if (Files.exists(metaFile)) {
                    raw = Files.readString(metaFile);
                }
            }
            if (raw == null || raw.isBlank()) {
                throw new BizException(ErrorCode.NOT_FOUND, "分片上传会话已过期或不存在");
            }
            return objectMapper.readValue(raw, Map.class);
        } catch (BizException e) {
            throw e;
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "读取分片会话信息失败");
        }
    }

    private void cleanupChunkDir(Path dir, String uploadId) {
        try {
            if (redisTemplate != null) {
                redisTemplate.delete(RedisKeys.chunkUploadMeta(uploadId));
            }
            if (Files.exists(dir)) {
                List<Path> paths = new ArrayList<>();
                try (var stream = Files.walk(dir)) {
                    stream.sorted(Comparator.reverseOrder()).forEach(paths::add);
                }
                for (Path p : paths) {
                    Files.deleteIfExists(p);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private boolean looksLikeHtmlScript(byte[] bytes) {
        int probeLen = Math.min(bytes.length, 512);
        String head = new String(bytes, 0, probeLen).trim().toLowerCase();
        return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<script") || head.startsWith("<svg");
    }

    private String tryUploadMinioFromFile(String objectKey, Path sourceFile, long fileSize, String contentType) {
        try {
            ensureBucketExists();
            try (InputStream in = Files.newInputStream(sourceFile)) {
                minioClient.putObject(PutObjectArgs.builder()
                        .bucket(properties.getMinioBucket())
                        .object(objectKey)
                        .stream(in, fileSize, -1)
                        .contentType(contentType)
                        .build());
            }
            return resolveMinioAccessUrl(objectKey);
        } catch (Exception e) {
            log.warn("MinIO 流式上传不可用，自动降级为本地文件存储: {}", e.getMessage());
            return null;
        }
    }

    private String saveLocalFromFile(String objectKey, Path sourceFile) {
        try {
            Path target = Path.of(properties.getLocalDir()).toAbsolutePath().normalize().resolve(objectKey);
            Files.createDirectories(target.getParent());
            Files.move(sourceFile, target, StandardCopyOption.REPLACE_EXISTING);
            return "/uploads/" + objectKey;
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "移动本地分片文件失败: " + e.getMessage());
        }
    }

    private String tryUploadMinio(String objectKey, byte[] bytes, String contentType) {
        try {
            ensureBucketExists();
            minioClient.putObject(PutObjectArgs.builder()
                    .bucket(properties.getMinioBucket())
                    .object(objectKey)
                    .stream(new ByteArrayInputStream(bytes), bytes.length, -1)
                    .contentType(contentType)
                    .build());
            return resolveMinioAccessUrl(objectKey);
        } catch (Exception e) {
            log.warn("MinIO 上传不可用，自动降级为本地文件存储: {}", e.getMessage());
            return null;
        }
    }

    private String resolveMinioAccessUrl(String objectKey) throws Exception {
        if (properties.isMinioPresignedEnabled()) {
            return minioClient.getPresignedObjectUrl(GetPresignedObjectUrlArgs.builder()
                    .method(Method.GET)
                    .bucket(properties.getMinioBucket())
                    .object(objectKey)
                    .expiry(properties.getMinioPresignedExpirySeconds(), TimeUnit.SECONDS)
                    .build());
        }
        String base = (properties.getMinioPublicBaseUrl() != null && !properties.getMinioPublicBaseUrl().isBlank())
                ? properties.getMinioPublicBaseUrl()
                : properties.getMinioEndpoint();
        return base.replaceAll("/+$", "") + "/" + properties.getMinioBucket() + "/" + objectKey;
    }

    private void ensureBucketExists() throws Exception {
        if (bucketReady.get()) {
            return;
        }
        String bucket = properties.getMinioBucket();
        if (!minioClient.bucketExists(BucketExistsArgs.builder().bucket(bucket).build())) {
            minioClient.makeBucket(MakeBucketArgs.builder().bucket(bucket).build());
            if (!properties.isMinioPresignedEnabled()) {
                String publicReadPolicy = """
                        {
                          "Version": "2012-10-17",
                          "Statement": [{
                            "Effect": "Allow",
                            "Principal": {"AWS": ["*"]},
                            "Action": ["s3:GetObject"],
                            "Resource": ["arn:aws:s3:::%s/*"]
                          }]
                        }
                        """.formatted(bucket);
                minioClient.setBucketPolicy(SetBucketPolicyArgs.builder()
                        .bucket(bucket)
                        .config(publicReadPolicy)
                        .build());
            }
        }
        bucketReady.set(true);
    }

    private String saveLocally(String objectKey, byte[] bytes) {
        try {
            Path target = Path.of(properties.getLocalDir()).toAbsolutePath().normalize().resolve(objectKey);
            Files.createDirectories(target.getParent());
            Files.write(target, bytes);
            return "/uploads/" + objectKey;
        } catch (Exception e) {
            throw new BizException(ErrorCode.INTERNAL_ERROR, "写入本地文件失败: " + e.getMessage());
        }
    }

    private String sanitizeFileName(String raw) {
        if (raw == null || raw.isBlank()) {
            return "file_" + System.currentTimeMillis();
        }
        String name = Path.of(raw).getFileName().toString();
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    public String extractExtension(String fileName) {
        int idx = fileName.lastIndexOf('.');
        if (idx > 0 && idx < fileName.length() - 1) {
            String ext = fileName.substring(idx).toLowerCase();
            if (ext.length() <= 10 && ext.matches("\\.[a-z0-9]+")) {
                return ext;
            }
        }
        return "";
    }

    private FileUploadVO toVO(ImFileObject obj, boolean instantHit) {
        String accessUrl = obj.getUrl();
        String thumbUrl = obj.getThumbnailUrl();
        if ("MINIO".equalsIgnoreCase(obj.getStorageType()) && properties.isMinioPresignedEnabled()) {
            try {
                accessUrl = resolveMinioAccessUrl(obj.getObjectKey());
            } catch (Exception e) {
                log.warn("生成 MinIO 预签名链接失败，回退原始 URL: key={}", obj.getObjectKey(), e);
            }
            if (thumbUrl != null && !thumbUrl.isBlank()) {
                thumbUrl = resignMinioUrlIfNeeded(thumbUrl);
            }
        } else if (fileSignService != null) {
            accessUrl = fileSignService.signLocalUrl(accessUrl);
            if (thumbUrl != null && !thumbUrl.isBlank()) {
                thumbUrl = fileSignService.signLocalUrl(thumbUrl);
            }
        }
        return FileUploadVO.builder()
                .id(obj.getId())
                .sha256(obj.getSha256())
                .fileName(obj.getFileName())
                .contentType(obj.getContentType())
                .fileSize(obj.getFileSize())
                .storageType(obj.getStorageType())
                .url(accessUrl)
                .thumbnailUrl(thumbUrl)
                .durationSec(obj.getDurationSec())
                .instantHit(instantHit)
                .build();
    }
}
