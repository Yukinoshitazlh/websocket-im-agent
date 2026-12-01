package com.imagent.server.common;

import com.imagent.common.model.BizException;
import com.imagent.common.model.ErrorCode;
import com.imagent.common.security.JwtTokenUtil;
import com.imagent.server.service.DeviceSessionService;
import com.imagent.server.service.TokenVersionService;
import io.jsonwebtoken.Claims;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpMethod;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

/**
 * HTTP 接口 JWT + TokenVersion + 单设备吊销鉴权拦截器
 */
@Component
public class JwtAuthInterceptor implements HandlerInterceptor {

    private static final String BEARER_PREFIX = "Bearer ";
    private final JwtTokenUtil jwtTokenUtil;
    private final TokenVersionService tokenVersionService;
    private DeviceSessionService deviceSessionService;

    public JwtAuthInterceptor(JwtTokenUtil jwtTokenUtil, TokenVersionService tokenVersionService) {
        this.jwtTokenUtil = jwtTokenUtil;
        this.tokenVersionService = tokenVersionService;
    }

    @Autowired(required = false)
    public void setDeviceSessionService(DeviceSessionService deviceSessionService) {
        this.deviceSessionService = deviceSessionService;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (HttpMethod.OPTIONS.matches(request.getMethod())) {
            return true;
        }
        String authHeader = request.getHeader("Authorization");
        if (authHeader == null || !authHeader.startsWith(BEARER_PREFIX)) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "缺少有效的 Authorization Token");
        }
        String token = authHeader.substring(BEARER_PREFIX.length()).trim();
        Long userId;
        int tokenVersion;
        String deviceId;
        String platform;
        try {
            Claims claims = jwtTokenUtil.parseAndValidate(token);
            userId = Long.valueOf(claims.getSubject());
            tokenVersion = jwtTokenUtil.extractTokenVersion(claims);
            deviceId = jwtTokenUtil.extractDeviceId(claims);
            platform = jwtTokenUtil.extractPlatform(claims);
        } catch (Exception e) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "Token 无效或已过期");
        }

        tokenVersionService.assertValidToken(userId, tokenVersion);
        if (deviceSessionService != null && deviceId != null && deviceSessionService.isDeviceRevoked(userId, deviceId)) {
            throw new BizException(ErrorCode.UNAUTHORIZED, "当前设备登录态已失效，请重新登录");
        }
        UserContext.setUserId(userId);
        UserContext.setDevice(deviceId, platform);
        return true;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception ex) {
        UserContext.clear();
    }
}
