package com.imagent.server.controller;

import com.imagent.common.model.Result;
import com.imagent.server.common.UserContext;
import com.imagent.server.dto.WebPushSubscribeRequest;
import com.imagent.server.service.WebPushService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/push")
@RequiredArgsConstructor
public class WebPushController {

    private final WebPushService webPushService;

    @GetMapping("/vapid-public-key")
    public Result<Map<String, Object>> vapidPublicKey() {
        return Result.ok(Map.of(
                "enabled", webPushService.isEnabled(),
                "publicKey", webPushService.getPublicKey()
        ));
    }

    @PostMapping("/subscribe")
    public Result<Void> subscribe(@Valid @RequestBody WebPushSubscribeRequest req,
                                  HttpServletRequest httpRequest) {
        if (req.getDeviceId() == null || req.getDeviceId().isBlank()) {
            req.setDeviceId(UserContext.getDeviceId());
        }
        webPushService.subscribe(UserContext.getUserId(), req, httpRequest.getHeader("User-Agent"));
        return Result.ok();
    }

    @DeleteMapping("/subscribe")
    public Result<Void> unsubscribe(@RequestParam String endpoint) {
        webPushService.unsubscribe(UserContext.getUserId(), endpoint);
        return Result.ok();
    }
}
