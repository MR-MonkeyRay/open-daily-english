-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- Back up the selected database first, then drop the unused sense synset_id column.
-- 请先备份所选数据库，再删除释义表中未使用的 synset_id 字段。

-- Upgrade the recovery table first so both tables match when the live probe clears.
SET @ode_synset_id_ddl = IF(
    EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'word_senses_old' AND COLUMN_NAME = 'synset_id'
    ),
    'ALTER TABLE word_senses_old DROP COLUMN synset_id',
    'DO 0'
);
PREPARE ode_synset_id_stmt FROM @ode_synset_id_ddl;
EXECUTE ode_synset_id_stmt;
DEALLOCATE PREPARE ode_synset_id_stmt;

SET @ode_synset_id_ddl = IF(
    EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'word_senses' AND COLUMN_NAME = 'synset_id'
    ),
    'ALTER TABLE word_senses DROP COLUMN synset_id',
    'DO 0'
);
PREPARE ode_synset_id_stmt FROM @ode_synset_id_ddl;
EXECUTE ode_synset_id_stmt;
DEALLOCATE PREPARE ode_synset_id_stmt;
