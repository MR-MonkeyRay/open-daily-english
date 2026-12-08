-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- Leave existing provenance unknown until reimport. If a previous swap was
-- interrupted, keep its recovery table compatible before upgrading live words.
-- 现有词条的来源在重新导入前保留为空；若上次换表中断，先同步旧表结构以便恢复。

SET @ode_cefr_source_column =
    'ADD COLUMN cefr_source ENUM(''cefrj'',''octanove'',''curated'',''inferred'') DEFAULT NULL COMMENT ''Origin of CEFR level'' AFTER cefr';

SET @ode_cefr_source_ddl = IF(
    EXISTS (
        SELECT 1 FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'words_old'
    ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'words_old' AND COLUMN_NAME = 'cefr_source'
    ),
    CONCAT('ALTER TABLE words_old ', @ode_cefr_source_column),
    'DO 0'
);
PREPARE ode_cefr_source_stmt FROM @ode_cefr_source_ddl;
EXECUTE ode_cefr_source_stmt;
DEALLOCATE PREPARE ode_cefr_source_stmt;

SET @ode_cefr_source_ddl = IF(
    EXISTS (
        SELECT 1 FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'words'
    ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'words' AND COLUMN_NAME = 'cefr_source'
    ),
    CONCAT('ALTER TABLE words ', @ode_cefr_source_column),
    'DO 0'
);
PREPARE ode_cefr_source_stmt FROM @ode_cefr_source_ddl;
EXECUTE ode_cefr_source_stmt;
DEALLOCATE PREPARE ode_cefr_source_stmt;
