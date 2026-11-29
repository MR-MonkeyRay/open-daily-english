-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- Least-Privilege MySQL / MariaDB Account Provisioning Template.
-- Safe to run BEFORE or AFTER `schema.sql` (pre-creates `daily_editions` so
-- table-scoped GRANT INSERT succeeds on fresh databases).

CREATE DATABASE IF NOT EXISTS open_daily_english
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS open_daily_english.daily_editions (
    edition_date DATE NOT NULL PRIMARY KEY COMMENT 'Server host local date YYYY-MM-DD',
    word_id      INT UNSIGNED NOT NULL,
    quote_id     INT UNSIGNED NOT NULL,
    server_tz    VARCHAR(64) NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_word (word_id),
    KEY idx_quote (quote_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 1. Dedicated Writer Account for Batch `etl-worker`
CREATE USER IF NOT EXISTS 'ode_etl_rw'@'%' IDENTIFIED BY 'CHANGE_ME_STRONG_ETL_PASSWORD';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER
  ON open_daily_english.* TO 'ode_etl_rw'@'%';

-- 2. Dedicated Least-Privilege Account for 24/7 Public `api-server`
CREATE USER IF NOT EXISTS 'ode_api_ro'@'%' IDENTIFIED BY 'CHANGE_ME_STRONG_API_PASSWORD';
GRANT SELECT ON open_daily_english.* TO 'ode_api_ro'@'%';
GRANT INSERT ON open_daily_english.daily_editions TO 'ode_api_ro'@'%';

FLUSH PRIVILEGES;
