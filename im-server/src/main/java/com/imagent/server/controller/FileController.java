package com.imagent.server.controller;

import com.imagent.common.model.Result;
import com.imagent.server.common.UserContext;
import com.imagent.server.dto.FileUploadVO;
import com.imagent.server.service.FileStorageService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.Map;

/**
 * 富媒体上传、SHA-256 秒传与大文件分片上传接口
 */
@RestController
@RequestMapping("/api/files")
@RequiredArgsConstructor
public class FileController {

    private final FileStorageService fileStorageService;

    @GetMapping("/instant-check")
    public Result<FileUploadVO> instantCheck(@RequestParam String sha256) {
        return Result.ok(fileStorageService.checkInstantUpload(UserContext.getUserId(), sha256));
    }

    @PostMapping("/upload")
    public Result<FileUploadVO> upload(@RequestParam("file") MultipartFile file,
                                       @RequestParam(value = "durationSec", required = false) Integer durationSec) {
        return Result.ok(fileStorageService.upload(UserContext.getUserId(), file, durationSec));
    }

    @PostMapping("/chunk/init")
    public Result<Map<String, Object>> initChunk(@RequestBody Map<String, Object> body) {
        String fileName = String.valueOf(body.getOrDefault("fileName", "file.bin"));
        long fileSize = body.get("fileSize") instanceof Number n ? n.longValue() : 0L;
        String sha256 = body.get("sha256") == null ? null : String.valueOf(body.get("sha256"));
        int totalChunks = body.get("totalChunks") instanceof Number n ? n.intValue() : 0;
        Integer durationSec = body.get("durationSec") instanceof Number n ? n.intValue() : null;
        return Result.ok(fileStorageService.initChunkUpload(
                UserContext.getUserId(), fileName, fileSize, sha256, totalChunks, durationSec));
    }

    @PostMapping("/chunk/upload")
    public Result<Map<String, Object>> uploadChunk(@RequestParam("uploadId") String uploadId,
                                                   @RequestParam("chunkIndex") int chunkIndex,
                                                   @RequestParam("chunk") MultipartFile chunk) {
        return Result.ok(fileStorageService.uploadChunkPart(UserContext.getUserId(), uploadId, chunkIndex, chunk));
    }

    @PostMapping("/chunk/complete")
    public Result<FileUploadVO> completeChunk(@RequestBody Map<String, String> body) {
        return Result.ok(fileStorageService.completeChunkUpload(UserContext.getUserId(), body.get("uploadId")));
    }
}
