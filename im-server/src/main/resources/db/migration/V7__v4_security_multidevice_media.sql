-- ============================================================================
-- PulseIM v4.0 增量迁移：多端设备会话与 Refresh Token、单聊 E2EE 公钥、
-- Web Push VAPID 离线推送订阅、附件缩略图与音视频时长元数据
-- ============================================================================

CREATE TABLE IF NOT EXISTS im_user_device_session (
    id                 BIGINT       NOT NULL AUTO_INCREMENT COMMENT '设备会话ID',
    user_id            BIGINT       NOT NULL COMMENT '用户ID',
    device_id          VARCHAR(64)  NOT NULL COMMENT '客户端唯一设备ID',
    platform           VARCHAR(24)  NOT NULL DEFAULT 'WEB' COMMENT 'DESKTOP / WEB / MOBILE',
    device_name        VARCHAR(128) NOT NULL DEFAULT '' COMMENT '设备展示名，如 Windows 桌面端 / Chrome',
    refresh_token_hash CHAR(64)     NOT NULL COMMENT 'Refresh Token SHA-256 摘要',
    client_ip          VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '最近活跃 IP',
    last_active_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at         DATETIME(3)  NOT NULL COMMENT 'Refresh Token 过期时间',
    revoked            TINYINT      NOT NULL DEFAULT 0 COMMENT '0=有效, 1=已注销/被踢',
    created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uk_user_device (user_id, device_id),
    KEY idx_user_platform_revoked (user_id, platform, revoked),
    KEY idx_refresh_hash (refresh_token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='多端设备会话与 Refresh Token 表';

CREATE TABLE IF NOT EXISTS im_user_e2ee_key (
    user_id        BIGINT      NOT NULL COMMENT '用户ID',
    algorithm      VARCHAR(32) NOT NULL DEFAULT 'ECDH-P256' COMMENT '公钥协商算法',
    public_key_jwk TEXT        NOT NULL COMMENT 'WebCrypto 导出的 JWK 公钥 JSON',
    fingerprint    VARCHAR(64) NOT NULL COMMENT '公钥安全指纹（SHA-256 截断）',
    updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='单聊端到端加密(E2EE)用户公钥表';

CREATE TABLE IF NOT EXISTS im_web_push_subscription (
    id            BIGINT       NOT NULL AUTO_INCREMENT COMMENT '订阅ID',
    user_id       BIGINT       NOT NULL COMMENT '用户ID',
    device_id     VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '绑定设备ID',
    endpoint      VARCHAR(512) NOT NULL COMMENT 'Web Push 推送端点',
    endpoint_hash CHAR(64)     NOT NULL COMMENT 'endpoint SHA-256 唯一哈希',
    p256dh        VARCHAR(255) NOT NULL COMMENT '浏览器公钥 p256dh',
    auth_secret   VARCHAR(255) NOT NULL COMMENT '浏览器认证密钥 auth',
    user_agent    VARCHAR(255) NOT NULL DEFAULT '' COMMENT '客户端标识',
    created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uk_endpoint_hash (endpoint_hash),
    KEY idx_push_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Web Push (VAPID) 离线推送订阅表';

ALTER TABLE im_file_object
    ADD COLUMN thumbnail_url VARCHAR(512) DEFAULT NULL COMMENT '图片缩略图访问地址' AFTER url,
    ADD COLUMN duration_sec  INT          DEFAULT NULL COMMENT '音频/视频时长（秒）' AFTER thumbnail_url;
