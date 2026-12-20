package com.imagent.server.controller;

import com.imagent.common.model.Result;
import com.imagent.server.common.UserContext;
import com.imagent.server.dto.RtcIceConfigVO;
import com.imagent.server.service.RtcIceConfigService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * WebRTC 音视频通话配置接口（需要 JWT 登录态，避免 TURN 临时凭证暴露给未登录公网调用）
 */
@RestController
@RequestMapping("/api/rtc")
@RequiredArgsConstructor
public class RtcController {

    private final RtcIceConfigService rtcIceConfigService;

    @GetMapping("/ice-servers")
    public Result<RtcIceConfigVO> getIceServers() {
        return Result.ok(rtcIceConfigService.resolveIceConfig(UserContext.getUserId()));
    }
}
