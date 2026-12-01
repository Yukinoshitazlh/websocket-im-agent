package com.imagent.server.controller;

import com.imagent.server.service.FileSignService;
import com.imagent.server.service.FileStorageService;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.file.Path;

/**
 * 本地文件安全下载/预览端点（v4.0 HMAC-SHA256 短期签名防盗链加固）：
 * 强制添加 nosniff + sandbox CSP，支持图片/音频/视频安全内联播放与 HMAC 签名过期校验。
 */
@RestController
@RequestMapping("/uploads")
@RequiredArgsConstructor
public class FileDownloadController {

    private final FileStorageService fileStorageService;
    private final FileSignService fileSignService;

    @GetMapping("/{dateDir}/{fileName:.+}")
    public ResponseEntity<Resource> serveFile(@PathVariable String dateDir,
                                              @PathVariable String fileName,
                                              @RequestParam(required = false) Long exp,
                                              @RequestParam(required = false) String sig) {
        fileSignService.verifyLocalDownload(dateDir, fileName, exp, sig);
        Path filePath = fileStorageService.resolveLocalFile(dateDir, fileName);
        String contentType = fileStorageService.resolveSafeContentType(fileName);
        boolean inline = fileStorageService.isSafeInlineMedia(fileName);

        ContentDisposition disposition = (inline
                ? ContentDisposition.inline()
                : ContentDisposition.attachment())
                .filename(fileName, java.nio.charset.StandardCharsets.UTF_8)
                .build();

        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_TYPE, contentType)
                .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; media-src 'self'; img-src 'self'; sandbox")
                .header(HttpHeaders.CACHE_CONTROL, "private, max-age=86400")
                .body(new FileSystemResource(filePath));
    }
}
