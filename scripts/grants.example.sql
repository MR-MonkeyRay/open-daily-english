-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- MySQL 8.0+ / MariaDB 10.6+ 最小权限双账号授权配置样例
-- 说明：全新部署时请先执行本脚本，再执行 `schema.sql`。本脚本会创建数据库，并预先幂等创建
-- `daily_editions` 表，以便完成单表 INSERT 细粒度授权。执行前请务必替换下方的示例强密码。
-- 若使用自定义库名，请替换下方所有 `open_daily_english` 引用（建库、建表与授权语句）。

CREATE DATABASE IF NOT EXISTS open_daily_english
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS open_daily_english.daily_editions (
    edition_date DATE NOT NULL PRIMARY KEY COMMENT '服务端本地时区日期 YYYY-MM-DD',
    word_id      INT UNSIGNED NOT NULL,
    quote_id     INT UNSIGNED NOT NULL,
    server_tz    VARCHAR(64) NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_word (word_id),
    KEY idx_quote (quote_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 1. 离线批处理专用读写账号（仅供按需运行的 etl-worker 使用，对应 configs/etl.yaml）
CREATE USER IF NOT EXISTS 'ode_etl_rw'@'%' IDENTIFIED BY 'CHANGE_ME_STRONG_ETL_PASSWORD';
-- 迁移 004 查询 information_schema 并执行 ALTER TABLE（MySQL 还要求 CREATE、INSERT）；
-- 原子换表也需要暂存表和旧表上的权限，因此下列授权限定到目标库而非单张表。
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER
  ON open_daily_english.* TO 'ode_etl_rw'@'%';

-- 2. 常驻公共 API 最小权限账号（仅供 7x24 运行的 api-server 使用，对应 configs/api.yaml）
-- 权限范围：全库词条/例句/名言表只读 SELECT + 仅允许向 daily_editions 表幂等写入当日刊期
CREATE USER IF NOT EXISTS 'ode_api_ro'@'%' IDENTIFIED BY 'CHANGE_ME_STRONG_API_PASSWORD';
GRANT SELECT ON open_daily_english.* TO 'ode_api_ro'@'%';
GRANT INSERT ON open_daily_english.daily_editions TO 'ode_api_ro'@'%';

FLUSH PRIVILEGES;
