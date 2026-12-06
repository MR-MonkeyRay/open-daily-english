-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- Drop the unused SQL sampling table and its former swap tables.
-- 删除已停用的 SQL 随机抽样表及其旧版切换临时表。

DROP TABLE IF EXISTS word_random_buckets, word_random_buckets_staging,
    word_random_buckets_old;
