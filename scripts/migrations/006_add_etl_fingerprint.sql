-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
ALTER TABLE dataset_meta ADD COLUMN etl_fingerprint CHAR(64) NULL AFTER etl_source_ts;
