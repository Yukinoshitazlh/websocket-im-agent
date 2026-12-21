-- ============================================================================
-- Flyway V8 迁移（v4.2 性能索引与表结构加固）：
-- 1. im_message.content 扩容为 MEDIUMTEXT，防止长 AI 回复/合并转发经静态加密 Base64 膨胀后触发 Data too long
-- 2. 补齐高频查询缺失的复合索引，消除文件排序与全表扫描
-- 3. 升级 im_user_device_session.refresh_token_hash 为 UNIQUE KEY，删除冗余索引 idx_user_type
-- ============================================================================

ALTER TABLE im_message
    MODIFY COLUMN content MEDIUMTEXT NOT NULL COMMENT '消息正文（支持加密膨胀与长文本）';

ALTER TABLE im_agent_task
    ADD INDEX idx_conv_created (conversation_id, created_at);

ALTER TABLE im_group_reminder
    ADD INDEX idx_conv_created (conversation_id, created_at);

ALTER TABLE im_friendship
    ADD INDEX idx_user_status_updated (user_id, status, updated_at);

ALTER TABLE im_user_device_session
    DROP INDEX idx_refresh_hash,
    ADD UNIQUE KEY uk_refresh_hash (refresh_token_hash),
    ADD INDEX idx_user_revoked_expires (user_id, revoked, expires_at),
    ADD INDEX idx_expires_at (expires_at);

ALTER TABLE im_conversation_member
    ADD INDEX idx_user_hidden_conv (user_id, hidden, conversation_id);

ALTER TABLE im_friend_request
    ADD INDEX idx_to_created (to_user_id, created_at),
    ADD INDEX idx_from_created (from_user_id, created_at);

ALTER TABLE im_user_presence_rule
    DROP INDEX idx_user_type;
