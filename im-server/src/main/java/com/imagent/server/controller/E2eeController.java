package com.imagent.server.controller;

import com.imagent.common.model.Result;
import com.imagent.server.common.UserContext;
import com.imagent.server.dto.E2eeKeyVO;
import com.imagent.server.dto.UploadE2eeKeyRequest;
import com.imagent.server.service.E2eeKeyService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/e2ee")
@RequiredArgsConstructor
public class E2eeController {

    private final E2eeKeyService e2eeKeyService;

    @PutMapping("/keys/me")
    public Result<E2eeKeyVO> uploadMyKey(@Valid @RequestBody UploadE2eeKeyRequest req) {
        return Result.ok(e2eeKeyService.uploadMyKey(UserContext.getUserId(), req));
    }

    @GetMapping("/keys/{userId}")
    public Result<E2eeKeyVO> getUserKey(@PathVariable Long userId) {
        return Result.ok(e2eeKeyService.getUserKey(userId));
    }
}
