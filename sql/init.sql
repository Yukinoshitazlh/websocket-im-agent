-- ============================================================================
-- PulseIM 数据库初始化脚本（MySQL 8.0）
-- 说明：
--   自 v2.0 起，全部 18 张业务表结构与预置数据由 im-server 内置的 Flyway
--   （im-server/src/main/resources/db/migration/V1__*.sql ~ V8__*.sql）统一管理。
--   手动导入旧版建表 DDL 会与 Flyway baseline-version=1 / V2 迁移冲突（Duplicate column）。
--
--   首次部署或本地搭建只需执行本脚本创建数据库，随后启动 im-server 即可自动完成全部建表与迁移：
--     mysql --default-character-set=utf8mb4 -u root -p < sql/init.sql
-- ============================================================================

CREATE DATABASE IF NOT EXISTS im_agent_chat
    DEFAULT CHARACTER SET utf8mb4
    DEFAULT COLLATE utf8mb4_unicode_ci;
