package com.imagent.common.constant;

/**
 * 跨模块共享领域常量（零服务依赖，用于切断上层业务服务间的常量反向引用环）
 */
public final class ImConstants {

    /** 内置 AI 助手系统账号固定 User ID */
    public static final Long AI_ASSISTANT_USER_ID = 10000L;

    private ImConstants() {
    }
}
