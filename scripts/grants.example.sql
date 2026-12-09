-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- MySQL 8.0+ / MariaDB 10.6+ 最小权限双账号授权配置样例
-- 说明：全新部署时请先执行本脚本，再启动挂载了 `etl.yaml` 的 API 容器。本脚本会创建数据库，并预先幂等创建
-- `daily_editions` 表，以便完成单表 INSERT 细粒度授权。执行前请务必替换下方的示例强密码。
-- 若使用自定义库名，请替换下方所有 `open_daily_english` 引用（建库、建表与授权语句）。

CREATE DATABASE IF NOT EXISTS open_daily_english
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS open_daily_english.daily_editions (
    edition_date DATE NOT NULL PRIMARY KEY COMMENT '配置时区（server.timezone）下的刊期日期 YYYY-MM-DD',
    word_id      INT UNSIGNED NOT NULL,
    quote_id     INT UNSIGNED NOT NULL,
    server_tz    VARCHAR(64) NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_word (word_id),
    KEY idx_quote (quote_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 1. 导入专用读写账号（仅供 ode-etl 使用，对应 configs/etl.yaml）
CREATE USER IF NOT EXISTS 'ode_etl_rw'@'%' IDENTIFIED BY 'CHANGE_ME_STRONG_ETL_PASSWORD';
-- 增量迁移查询 information_schema 并执行 ALTER TABLE（MySQL 还要求 CREATE、INSERT）；
-- 原子换表也需要暂存表和旧表上的权限，因此下列授权限定到目标库而非单张表。
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER
  ON open_daily_english.* TO 'ode_etl_rw'@'%';

-- 2. 常驻公共 API 账号（对应 configs/api.yaml）：目标库只读，另授 daily_editions INSERT 权限。
CREATE USER IF NOT EXISTS 'ode_api_ro'@'%' IDENTIFIED BY 'CHANGE_ME_STRONG_API_PASSWORD';
GRANT SELECT ON open_daily_english.* TO 'ode_api_ro'@'%';
GRANT INSERT ON open_daily_english.daily_editions TO 'ode_api_ro'@'%';

FLUSH PRIVILEGES;

-- 可将上方 CREATE USER 与 GRANT 中的每一处 @'%' 替换为数据库实际看到的来源地址，
-- 例如默认宿主机网络且数据库位于同一宿主机时用 @'127.0.0.1'。已有的 @'%' 账号须另行迁移并显式 DROP USER 删除。
