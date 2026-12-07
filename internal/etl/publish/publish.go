// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
)

const batchSize = 1000

var liveTables = [...]string{"words", "word_senses", "examples", "word_example_map", "daily_quotes"}

func swapNames(suffix string) []string {
	if suffix == "" {
		return append(swapNames("_staging"), swapNames("_old")...)
	}
	names := make([]string, 0, len(liveTables))
	for _, table := range liveTables {
		names = append(names, table+suffix)
	}
	return names
}

// Input carries normalized streams in their import order. Nil streams are
// empty. An empty SourceTag defaults to "mode:" followed by Mode.
type Input struct {
	Mode        string
	Words       corpus.Words
	Examples    corpus.Examples
	Quotes      corpus.Quotes
	LemmaLookup map[string]string
	SourceTag   string
	Fingerprint *string
}

type writtenKeys struct {
	words    map[int64]struct{}
	examples map[string]struct{}
	quotes   map[string]struct{}
}

// Publish copies the live corpus, stages input, and publishes the new snapshot.
// The caller must hold Lock on conn for the surrounding run, including
// migration, the fingerprint decision, and any post-publish verification.
func Publish(ctx context.Context, conn *sql.Conn, input Input) (summary Summary, err error) {
	defer func() {
		if err == nil {
			return
		}
		cleanup, cancel := context.WithTimeout(context.Background(), cleanupTimeout)
		defer cancel()
		_, cleanupErr := conn.ExecContext(cleanup, "ROLLBACK")
		if cleanupErr == nil {
			_, cleanupErr = conn.ExecContext(cleanup, "DROP TABLE IF EXISTS "+strings.Join(swapNames("_staging"), ", "))
		}
		if cleanupErr != nil {
			err = errors.Join(err, fmt.Errorf("could not clean up ETL staging tables: %w", cleanupErr))
		}
		if ctxErr := ctx.Err(); ctxErr != nil && !errors.Is(err, ctxErr) {
			err = errors.Join(err, ctxErr)
		}
	}()
	// Recovery must finish before createStaging can discard any old tables.
	if err := recoverEditions(ctx, conn); err != nil {
		return Summary{}, fmt.Errorf("recover edition references: %w", err)
	}
	if err := createStaging(ctx, conn); err != nil {
		return Summary{}, fmt.Errorf("create staging: %w", err)
	}
	budget, err := sessionBudget(context.WithoutCancel(ctx), conn)
	if err != nil {
		return Summary{}, fmt.Errorf("read session packet limit: %w", err)
	}
	var written writtenKeys
	if input.Mode == "full" {
		written = writtenKeys{make(map[int64]struct{}), make(map[string]struct{}), make(map[string]struct{})}
	}
	words, err := upsertWords(ctx, conn, input.Words, written.words, budget)
	if err != nil {
		return Summary{}, fmt.Errorf("stage words and senses: %w", err)
	}
	examples, links, err := upsertExamples(ctx, conn, input.Examples, input.LemmaLookup, written.examples, budget)
	if err != nil {
		return Summary{}, fmt.Errorf("stage examples and alignments: %w", err)
	}
	quotes, err := upsertQuotes(ctx, conn, input.Quotes, written.quotes, budget)
	if err != nil {
		return Summary{}, fmt.Errorf("stage quotes: %w", err)
	}
	slog.Info(fmt.Sprintf("Staged %d words, %d examples (%d alignments), and %d quotes", words, examples, links, quotes))
	if input.Mode == "full" {
		if err := pruneFull(ctx, conn, written, budget); err != nil {
			return Summary{}, err
		}
	}
	if err := recomputeEligibility(ctx, conn); err != nil {
		return Summary{}, fmt.Errorf("recompute daily eligibility: %w", err)
	}
	if input.SourceTag == "" {
		input.SourceTag = "mode:" + input.Mode
	}
	return atomicPublish(ctx, conn, input.SourceTag, input.Fingerprint)
}

var autoIncrement = regexp.MustCompile(`\bAUTO_INCREMENT=([0-9]+)`)

func createStaging(ctx context.Context, conn *sql.Conn) error {
	sqlCtx := context.WithoutCancel(ctx)
	exec := func(query string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		_, err := conn.ExecContext(sqlCtx, query)
		return err
	}
	if err := exec("DROP TABLE IF EXISTS " + strings.Join(swapNames(""), ", ")); err != nil {
		return err
	}
	for _, live := range liveTables {
		staging := live + "_staging"
		if err := exec("CREATE TABLE " + staging + " LIKE " + live); err != nil {
			return err
		}
		if err := exec("INSERT INTO " + staging + " SELECT * FROM " + live); err != nil {
			return err
		}
		// Commit each copy at once, without a cancellation check in between:
		// with autocommit off, a cancellation here would otherwise leave the
		// whole copy (770k rows for words) for cleanup to ROLLBACK, which can
		// outlast the cleanup timeout and leave the lock-holding session busy.
		if _, err := conn.ExecContext(sqlCtx, "COMMIT"); err != nil {
			return err
		}
		if live == "word_example_map" {
			continue
		}
		var table, ddl string
		if err := conn.QueryRowContext(sqlCtx, "SHOW CREATE TABLE "+live).Scan(&table, &ddl); err != nil {
			return err
		}
		if match := autoIncrement.FindStringSubmatch(ddl); match != nil {
			if err := exec("ALTER TABLE " + staging + " AUTO_INCREMENT = " + match[1]); err != nil {
				return err
			}
		}
	}
	return exec("COMMIT")
}

func restoreEditions(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `INSERT INTO word_senses
		SELECT s.* FROM (SELECT DISTINCT word_id FROM daily_editions) d
		JOIN word_senses_old s ON s.word_id = d.word_id
		LEFT JOIN words w ON w.id = d.word_id WHERE w.id IS NULL`); err != nil {
		return err
	}
	for _, pair := range [][2]string{{"words", "word_id"}, {"daily_quotes", "quote_id"}} {
		table, key := pair[0], pair[1]
		query := fmt.Sprintf(`INSERT INTO %[1]s SELECT prior.*
			FROM (SELECT DISTINCT %[2]s FROM daily_editions) d
			JOIN %[1]s_old prior ON prior.id = d.%[2]s
			LEFT JOIN %[1]s current_row ON current_row.id = d.%[2]s
			WHERE current_row.id IS NULL`, table, key)
		if _, err := tx.ExecContext(ctx, query); err != nil {
			return err
		}
	}
	return nil
}

func recoverEditions(ctx context.Context, conn *sql.Conn) error {
	return batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		var n int
		err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM information_schema.TABLES
			WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('words_old', 'word_senses_old', 'daily_quotes_old')`).Scan(&n)
		if err != nil {
			return err
		}
		if n == 3 {
			return restoreEditions(ctx, tx)
		}
		return nil
	})
}

func renameTables() string {
	parts := make([]string, 0, len(liveTables))
	for _, table := range liveTables {
		parts = append(parts, table+" TO "+table+"_old, "+table+"_staging TO "+table)
	}
	return "RENAME TABLE " + strings.Join(parts, ", ")
}

func atomicPublish(ctx context.Context, conn *sql.Conn, sourceTag string, fingerprint *string) (Summary, error) {
	if err := ctx.Err(); err != nil {
		return Summary{}, err
	}
	sqlCtx := context.WithoutCancel(ctx)
	if _, err := conn.ExecContext(sqlCtx, renameTables()); err != nil {
		return Summary{}, fmt.Errorf("swap corpus tables: %w", err)
	}

	// RENAME implicitly commits. From here on, leave _old on any failure;
	// only the repair and metadata update share a rollback boundary.
	var summary Summary
	err := batch(sqlCtx, conn, func(ctx context.Context, tx *sql.Tx) error {
		if err := restoreEditions(ctx, tx); err != nil {
			return err
		}
		if err := readCounts(ctx, tx, &summary, false); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO dataset_meta (
			id, version, word_count, example_count, quote_count, etl_source_ts, etl_fingerprint
		) VALUES (1, 1, ?, ?, ?, ?, ?)
		ON DUPLICATE KEY UPDATE
			version = version + 1,
			word_count = VALUES(word_count),
			example_count = VALUES(example_count),
			quote_count = VALUES(quote_count),
			etl_source_ts = VALUES(etl_source_ts),
			etl_fingerprint = VALUES(etl_fingerprint)`,
			summary.WordCount, summary.ExampleCount, summary.QuoteCount, sourceTag, fingerprint)
		if err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT version FROM dataset_meta WHERE id = 1").Scan(&summary.Version)
	})
	if err != nil {
		return Summary{}, fmt.Errorf("finish corpus swap: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return Summary{}, err
	}
	if _, err := conn.ExecContext(sqlCtx, "DROP TABLE "+strings.Join(swapNames("_old"), ", ")); err != nil {
		return Summary{}, fmt.Errorf("drop old corpus tables: %w", err)
	}
	return summary, ctx.Err()
}
