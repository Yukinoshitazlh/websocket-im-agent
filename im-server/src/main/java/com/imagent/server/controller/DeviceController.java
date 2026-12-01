package com.imagent.server.controller;

import com.imagent.common.model.Result;
import com.imagent.server.common.UserContext;
import com.imagent.server.dto.DeviceSessionVO;
import com.imagent.server.service.DeviceSessionService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 多端登录设备管理接口：查看全部登录端（PC / Web / 手机）及单独踢下线指定设备
 */
@RestController
@RequestMapping("/api/devices")
@RequiredArgsConstructor
public class DeviceController {

    private final DeviceSessionService deviceSessionService;

    @GetMapping
    public Result<List<DeviceSessionVO>> listMyDevices() {
        return Result.ok(deviceSessionService.listUserDevices(UserContext.getUserId(), UserContext.getDeviceId()));
    }

    @DeleteMapping("/{deviceId}")
    public Result<Void> kickDevice(@PathVariable String deviceId) {
        deviceSessionService.revokeDevice(UserContext.getUserId(), deviceId);
        return Result.ok();
    }
}
