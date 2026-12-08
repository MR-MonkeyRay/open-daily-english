// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
)

var migrationProbes = [...]struct{ file, query string }{
	{"001_case_sensitive_headwords.sql", `
            SELECT COLLATION_NAME AS collation_name
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'words' AND COLUMN_NAME = 'word'
              AND COLLATION_NAME <> 'utf8mb4_bin'`},
	{"002_drop_random_buckets.sql", `
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME IN ('word_random_buckets',
                                 'word_random_buckets_staging',
                                 'word_random_buckets_old')
            LIMIT 1`},
	{"003_drop_unused_word_columns.sql", `
            SELECT COLUMN_NAME
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'words' AND COLUMN_NAME = 'rand_key'`},
	{"004_add_cefr_source.sql", `
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'words'
              AND NOT EXISTS (
                  SELECT 1 FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE()
                    AND TABLE_NAME = 'words' AND COLUMN_NAME = 'cefr_source'
              )`},
	{"005_drop_sense_synset_id.sql", `
            SELECT COLUMN_NAME
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'word_senses' AND COLUMN_NAME = 'synset_id'`},
	{"006_add_etl_fingerprint.sql", `
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dataset_meta'
              AND NOT EXISTS (
                  SELECT 1 FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE()
                    AND TABLE_NAME = 'dataset_meta' AND COLUMN_NAME = 'etl_fingerprint'
              )`},
}

// Migrate probes legacy schema versions in order. If initSchema is enabled it
// applies pending migrations and then the idempotent schema. The caller holds
// the same session's ETL lock.
func Migrate(ctx context.Context, conn *sql.Conn, initSchema bool) error {
	sqlCtx := context.WithoutCancel(ctx)
	for i, migration := range migrationProbes {
		if err := ctx.Err(); err != nil {
			return err
		}
		var pending string
		err := conn.QueryRowContext(sqlCtx, migration.query).Scan(&pending)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		file := "migrations/" + migration.file
		if !initSchema {
			reason := ""
			if i == 0 {
				reason = fmt.Sprintf("words.word uses collation '%s'; ", pending)
			}
			return fmt.Errorf("%sapply sql/%s from the release archive (or /usr/local/share/open-daily-english/sql/%s in the API image) to the selected database, or run ode-etl --migrate-only with etl.init_schema=true", reason, file, file)
		}
		slog.Info("Applying migration " + file)
		if err := applySQLFile(ctx, conn, file); err != nil {
			return err
		}
	}
	if initSchema {
		slog.InfoContext(ctx, "Applying idempotent schema from embedded sql/schema.sql")
		return applySQLFile(ctx, conn, "schema.sql")
	}
	return ctx.Err()
}

func applySQLFile(ctx context.Context, conn *sql.Conn, file string) error {
	data, err := sqlFiles.ReadFile("sql/" + file)
	if err != nil {
		return err
	}
	sqlCtx := context.WithoutCancel(ctx)
	for _, statement := range splitSQL(string(data)) {
		if err := ctx.Err(); err != nil {
			return err
		}
		if _, err := conn.ExecContext(sqlCtx, statement); err != nil {
			return fmt.Errorf("apply %s: %w", file, err)
		}
	}
	_, err = conn.ExecContext(sqlCtx, "COMMIT")
	return err
}
