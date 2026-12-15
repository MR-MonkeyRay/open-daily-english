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
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store/dblock"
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
	AllowShrink bool
	Words       corpus.Words
	Examples    corpus.Examples
	Quotes      corpus.Quotes
	LemmaLookup map[string]string
	SourceTag   string
	Fingerprint *string
}

type writtenKeys struct {
	words           *wordIDs
	examples        map[string]struct{}
	quotes          map[string]struct{}
	alignedEditions map[int64]struct{}
}

func logStage(ctx context.Context, start time.Time, message string) {
	slog.InfoContext(ctx, fmt.Sprintf("%s (elapsed %s)", message, time.Since(start).Round(time.Millisecond)))
}

// Publish copies the live corpus, stages input, and publishes the new snapshot.
// The caller must hold Lock on conn for the surrounding run, including
// migration, the fingerprint decision, and any post-publish verification.
func Publish(ctx context.Context, conn *sql.Conn, input Input) (summary Summary, err error) {
	start := time.Now()
	defer func() {
		if err == nil || summary.Version != 0 {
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
	if err := RecoverSwap(ctx, conn); err != nil {
		return Summary{}, err
	}
	var copied copiedRows
	if err := createStaging(ctx, conn, input.Mode == "full", &copied, start); err != nil {
		return Summary{}, fmt.Errorf("create staging: %w", err)
	}
	budget, err := sessionBudget(context.WithoutCancel(ctx), conn)
	if err != nil {
		return Summary{}, fmt.Errorf("read session packet limit: %w", err)
	}
	var written writtenKeys
	if input.Mode == "full" {
		written = writtenKeys{
			words:           &wordIDs{pages: make(map[int64]*[1 << (wordIDPageShift - 6)]uint64)},
			examples:        make(map[string]struct{}),
			quotes:          make(map[string]struct{}),
			alignedEditions: make(map[int64]struct{}),
		}
	}
	logStage(ctx, start, "Staging words and senses")
	words, err := upsertWords(ctx, conn, input.Words, written.words, budget, start)
	if err != nil {
		return Summary{}, fmt.Errorf("stage words and senses: %w", err)
	}
	logStage(ctx, start, "Staging examples and alignments")
	examples, links, err := upsertExamples(ctx, conn, input.Examples, input.LemmaLookup, written, budget)
	if err != nil {
		return Summary{}, fmt.Errorf("stage examples and alignments: %w", err)
	}
	logStage(ctx, start, "Staging quotes")
	quotes, err := upsertQuotes(ctx, conn, input.Quotes, written.quotes, budget)
	if err != nil {
		return Summary{}, fmt.Errorf("stage quotes: %w", err)
	}
	slog.Info(fmt.Sprintf("Staged %d words, %d examples (%d alignments), and %d quotes", words, examples, links, quotes))
	if input.Mode == "full" {
		logStage(ctx, start, "Pruning staging tables")
		if !input.AllowShrink {
			if err := guardShrink(ctx, conn, written, copied); err != nil {
				return Summary{}, err
			}
		}
		if err := pruneFull(ctx, conn, written, budget); err != nil {
			return Summary{}, err
		}
	}
	logStage(ctx, start, "Recomputing daily eligibility")
	if err := recomputeEligibility(ctx, conn); err != nil {
		return Summary{}, fmt.Errorf("recompute daily eligibility: %w", err)
	}
	if input.SourceTag == "" {
		input.SourceTag = "mode:" + input.Mode
	}
	return atomicPublish(ctx, conn, input.SourceTag, input.Fingerprint, written, start)
}

var autoIncrement = regexp.MustCompile(`\bAUTO_INCREMENT=([0-9]+)`)

type copiedRows struct{ words, examples, quotes int64 }

func createStaging(ctx context.Context, conn *sql.Conn, rebuildSenses bool, copied *copiedRows, start time.Time) error {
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
		if rebuildSenses && live == "word_senses" {
			logStage(ctx, start, "Creating empty "+staging)
		} else {
			logStage(ctx, start, "Copying "+live+" into "+staging)
		}
		if err := exec("CREATE TABLE " + staging + " LIKE " + live); err != nil {
			return err
		}
		if !rebuildSenses || live != "word_senses" {
			if err := ctx.Err(); err != nil {
				return err
			}
			result, err := conn.ExecContext(sqlCtx, "INSERT INTO "+staging+" SELECT * FROM "+live)
			if err != nil {
				return err
			}
			// Commit each copy at once, without a cancellation check in between:
			// with autocommit off, a cancellation here would otherwise leave the
			// whole copy (770k rows for words) for cleanup to ROLLBACK, which can
			// outlast the cleanup timeout and leave the lock-holding session busy.
			if _, err := conn.ExecContext(sqlCtx, "COMMIT"); err != nil {
				return err
			}
			switch live {
			case "words":
				copied.words, err = result.RowsAffected()
			case "examples":
				copied.examples, err = result.RowsAffected()
			case "daily_quotes":
				copied.quotes, err = result.RowsAffected()
			}
			if err != nil {
				return err
			}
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

// editionColumns returns explicit target and source column lists. Columns
// dropped from the live schema may still exist in a recovered _old table.
func editionColumns(ctx context.Context, tx *sql.Tx, table string) (string, string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT live.COLUMN_NAME FROM information_schema.COLUMNS live
		JOIN information_schema.COLUMNS old ON old.TABLE_SCHEMA = live.TABLE_SCHEMA
			AND old.TABLE_NAME = ? AND old.COLUMN_NAME = live.COLUMN_NAME
		WHERE live.TABLE_SCHEMA = DATABASE() AND live.TABLE_NAME = ?
		ORDER BY live.ORDINAL_POSITION`, table+"_old", table)
	if err != nil {
		return "", "", err
	}
	var target, source []string
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			break
		}
		name = "`" + strings.ReplaceAll(name, "`", "``") + "`"
		target = append(target, name)
		source = append(source, "prior."+name)
	}
	return strings.Join(target, ", "), strings.Join(source, ", "), errors.Join(err, rows.Close(), rows.Err())
}

func restoreEditions(ctx context.Context, tx *sql.Tx, words, quotes bool) error {
	restore := func(table, join string) error {
		target, source, err := editionColumns(ctx, tx, table)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO "+table+" ("+target+") SELECT "+source+join)
		return err
	}
	if words {
		// Restore senses first, while the missing words can still be identified.
		if err := restore("word_senses", `
			FROM (SELECT DISTINCT word_id FROM daily_editions) d
			JOIN word_senses_old prior ON prior.word_id = d.word_id
			LEFT JOIN words w ON w.id = d.word_id WHERE w.id IS NULL`); err != nil {
			return err
		}
		if err := restore("words", `
			FROM (SELECT DISTINCT word_id FROM daily_editions) d
			JOIN words_old prior ON prior.id = d.word_id
			LEFT JOIN words w ON w.id = d.word_id WHERE w.id IS NULL`); err != nil {
			return err
		}
	}
	if quotes {
		if err := restore("daily_quotes", `
			FROM (SELECT DISTINCT quote_id FROM daily_editions) d
			JOIN daily_quotes_old prior ON prior.id = d.quote_id
			LEFT JOIN daily_quotes q ON q.id = d.quote_id WHERE q.id IS NULL`); err != nil {
			return err
		}
	}
	// A partial set of old tables is safe to drop only if every edition resolves.
	return verifyEditions(ctx, tx)
}

// UnconfirmedSourceTag marks a recovered first snapshot whose provenance
// never committed. A non-seed bootstrap should still schedule upstream import.
const UnconfirmedSourceTag = "recovery:unconfirmed"

// RecoverSwap completes a swap left behind by a previous process. The caller
// must hold the ETL lock on conn and have migrated the schema.
func RecoverSwap(ctx context.Context, conn *sql.Conn) error {
	var found bool
	err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		old, err := leftoverSwap(ctx, tx, swapNames("_old"))
		if err != nil || old == "" {
			return err
		}
		found = true
		if err := recoverEditions(ctx, tx); err != nil {
			return err
		}
		var summary Summary
		if err := readCounts(ctx, tx, &summary, false); err != nil {
			return err
		}
		// We cannot infer the interrupted import's provenance. Preserve the
		// last committed tag, but invalidate its fingerprint for the next run.
		_, err = tx.ExecContext(ctx, `INSERT INTO dataset_meta
			(id, version, word_count, example_count, quote_count, etl_source_ts)
			VALUES (1, 1, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE
				etl_source_ts = IF(version = 0, VALUES(etl_source_ts), etl_source_ts),
				version = version + 1,
				word_count = VALUES(word_count), example_count = VALUES(example_count),
				quote_count = VALUES(quote_count), etl_fingerprint = NULL`,
			summary.WordCount, summary.ExampleCount, summary.QuoteCount, UnconfirmedSourceTag)
		return err
	})
	if err != nil {
		return fmt.Errorf("recover corpus swap: %w", err)
	}
	if !found {
		return nil
	}
	cleanup, cancel := context.WithTimeout(context.Background(), cleanupTimeout)
	defer cancel()
	if _, err := conn.ExecContext(cleanup, "DROP TABLE IF EXISTS "+strings.Join(swapNames("_old"), ", ")); err != nil {
		return fmt.Errorf("recovered corpus metadata but could not remove old tables: %w", err)
	}
	slog.InfoContext(ctx, "Recovered interrupted corpus swap")
	return nil
}

func recoverEditions(ctx context.Context, tx *sql.Tx) error {
	var words, quotes bool
	err := tx.QueryRowContext(ctx, `SELECT
		COUNT(CASE WHEN TABLE_NAME IN ('words_old', 'word_senses_old') THEN 1 END) = 2,
		COUNT(CASE WHEN TABLE_NAME = 'daily_quotes_old' THEN 1 END) = 1
		FROM information_schema.TABLES
		WHERE TABLE_SCHEMA = DATABASE()
			AND TABLE_NAME IN ('words_old', 'word_senses_old', 'daily_quotes_old')`).Scan(&words, &quotes)
	if err != nil {
		return err
	}
	return restoreEditions(ctx, tx, words, quotes)
}

func renameTables() string {
	parts := make([]string, 0, len(liveTables))
	for _, table := range liveTables {
		parts = append(parts, table+" TO "+table+"_old, "+table+"_staging TO "+table)
	}
	return "RENAME TABLE " + strings.Join(parts, ", ")
}

func swapCorpus(ctx context.Context, conn *sql.Conn, written writtenKeys, start time.Time) (err error) {
	if len(written.examples) > 0 {
		// Keep API inserts out between the last edition check and the implicit
		// commit at RENAME. Do not hold this lock during staging or counting.
		var release func() error
		release, err = dblock.Edition(context.WithoutCancel(ctx), conn)
		if err != nil {
			return err
		}
		defer func() { err = errors.Join(err, release()) }()
		if err := batch(ctx, conn, written.verifyAlignment); err != nil {
			return err
		}
	}
	logStage(ctx, start, "Swapping corpus tables")
	if err := ctx.Err(); err != nil {
		return err
	}
	_, err = conn.ExecContext(context.WithoutCancel(ctx), renameTables())
	return err
}

func atomicPublish(ctx context.Context, conn *sql.Conn, sourceTag string, fingerprint *string, written writtenKeys, start time.Time) (Summary, error) {
	if err := swapCorpus(ctx, conn, written, start); err != nil {
		return Summary{}, fmt.Errorf("swap corpus tables: %w", err)
	}
	sqlCtx := context.WithoutCancel(ctx)

	// RENAME implicitly commits. From here on, leave _old on any failure;
	// only the repair and metadata update share a rollback boundary.
	var summary Summary
	err := batch(sqlCtx, conn, func(ctx context.Context, tx *sql.Tx) error {
		if err := restoreEditions(ctx, tx, true, true); err != nil {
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
	logStage(ctx, start, "Cleaning up old corpus tables")
	cleanup, cancel := context.WithTimeout(context.Background(), cleanupTimeout)
	defer cancel()
	if _, err := conn.ExecContext(cleanup, "DROP TABLE "+strings.Join(swapNames("_old"), ", ")); err != nil {
		return summary, fmt.Errorf("snapshot was published but old corpus tables (_old) remain: %w", err)
	}
	return summary, nil
}
