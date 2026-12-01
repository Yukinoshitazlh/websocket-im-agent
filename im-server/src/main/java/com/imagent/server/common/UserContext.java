package com.imagent.server.common;

/**
 * 当前登录用户上下文（基于 ThreadLocal）
 */
public final class UserContext {

    private static final ThreadLocal<Long> CURRENT_USER_ID = new ThreadLocal<>();
    private static final ThreadLocal<String> CURRENT_DEVICE_ID = new ThreadLocal<>();
    private static final ThreadLocal<String> CURRENT_PLATFORM = new ThreadLocal<>();

    private UserContext() {
    }

    public static void setUserId(Long userId) {
        CURRENT_USER_ID.set(userId);
    }

    public static Long getUserId() {
        return CURRENT_USER_ID.get();
    }

    public static void setDevice(String deviceId, String platform) {
        CURRENT_DEVICE_ID.set(deviceId);
        CURRENT_PLATFORM.set(platform);
    }

    public static String getDeviceId() {
        return CURRENT_DEVICE_ID.get();
    }

    public static String getPlatform() {
        return CURRENT_PLATFORM.get();
    }

    public static void clear() {
        CURRENT_USER_ID.remove();
        CURRENT_DEVICE_ID.remove();
        CURRENT_PLATFORM.remove();
    }
}
