-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- Back up the selected database before dropping unused sampling and rank columns.
-- 删除已停用的抽样和词频排名字段前，请先备份所选数据库。

ALTER TABLE words
    DROP INDEX idx_cefr_rand,
    DROP COLUMN rand_key,
    DROP COLUMN bnc_rank,
    DROP COLUMN frq_rank;
