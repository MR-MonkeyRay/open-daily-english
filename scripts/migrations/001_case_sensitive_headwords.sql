-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- Back up the selected database and run this migration during a maintenance window.
-- Reimport the affected corpora to restore senses dropped by the previous collation.
-- 请先备份所选数据库，并在维护窗口执行此迁移。
-- 请重新导入受影响的语料，以恢复旧排序规则下丢失的释义。

ALTER TABLE words MODIFY COLUMN word
    VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL
    COMMENT 'Canonical headword (case-preserved)';
