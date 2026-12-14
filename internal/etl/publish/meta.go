// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// Summary reports the version and actual row counts of a published snapshot.
type Summary struct {
	Version      int64 `json:"version"`
	WordCount    int64 `json:"word_count"`
	ExampleCount int64 `json:"example_count"`
	QuoteCount   int64 `json:"quote_count"`
}

// Meta holds the stored version, counts and nullable source and fingerprint.
type Meta struct {
	Summary
	SourceTag   *string `json:"etl_source_ts"`
	Fingerprint *string `json:"etl_fingerprint"`
}

// DatasetMeta reads the version beacon, or returns zero values if it has no row.
func DatasetMeta(ctx context.Context, conn *sql.Conn) (Meta, error) {
	var meta Meta
	err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		meta, err = readMeta(ctx, tx)
		return err
	})
	return meta, err
}

func readMeta(ctx context.Context, tx *sql.Tx) (Meta, error) {
	var meta Meta
	err := tx.QueryRowContext(ctx, `SELECT version, word_count, example_count, quote_count,
		etl_source_ts, etl_fingerprint FROM dataset_meta WHERE id = 1`).Scan(&meta.Version,
		&meta.WordCount, &meta.ExampleCount, &meta.QuoteCount, &meta.SourceTag, &meta.Fingerprint)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return meta, err
}

func leftoverSwap(ctx context.Context, tx *sql.Tx, names []string) (string, error) {
	args := make([]any, 0, len(names))
	for _, name := range names {
		args = append(args, name)
	}
	var name string
	err := tx.QueryRowContext(ctx, `SELECT TABLE_NAME FROM information_schema.TABLES
		WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (`+placeholders(len(args))+") LIMIT 1", args...).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return name, err
}

// UnchangedDataset reports a skip only for the stored fingerprint and a clean
// swap state. It does not verify actual counts or mutate the version beacon.
func UnchangedDataset(ctx context.Context, conn *sql.Conn, fingerprint string) (Summary, bool, error) {
	var summary Summary
	var unchanged bool
	err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		meta, err := readMeta(ctx, tx)
		if err != nil {
			return err
		}
		if meta.Version < 1 || meta.Fingerprint == nil || *meta.Fingerprint != fingerprint {
			return nil
		}
		leftover, err := leftoverSwap(ctx, tx, swapNames(""))
		if err != nil {
			return err
		}
		if leftover == "" {
			summary, unchanged = meta.Summary, true
		}
		return nil
	})
	return summary, unchanged, err
}

// Verification is the verify-only result on success.
type Verification struct {
	Status         string `json:"status"`
	DatasetVersion int64  `json:"dataset_version"`
	WordCount      int64  `json:"word_count"`
	ExampleCount   int64  `json:"example_count"`
	QuoteCount     int64  `json:"quote_count"`
}

// VerificationError identifies a failed snapshot integrity check.
type VerificationError struct{ message string }

func (e *VerificationError) Error() string { return e.message }

// Verify checks the published snapshot without taking the ETL advisory lock.
func Verify(ctx context.Context, conn *sql.Conn) (Verification, error) {
	var result Verification
	err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		var version int64
		err := tx.QueryRowContext(ctx, "SELECT version FROM dataset_meta WHERE id = 1").Scan(&version)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if version < 1 {
			return &VerificationError{"dataset_meta row missing or version < 1"}
		}
		for _, table := range []string{"examples", "daily_quotes"} {
			found, err := exists(ctx, tx, "SELECT 1 FROM "+table+" WHERE attribution IS NULL OR attribution = '' OR license IS NULL OR license = '' LIMIT 1")
			if err != nil {
				return err
			}
			if found {
				return &VerificationError{table + " contains rows missing attribution/license"}
			}
		}
		counts := Summary{}
		if err := readCounts(ctx, tx, &counts, true); err != nil {
			return err
		}
		eligible, err := exists(ctx, tx, "SELECT 1 FROM words WHERE is_daily_eligible = 1 LIMIT 1")
		if err != nil {
			return err
		}
		if !eligible {
			return &VerificationError{"no daily-eligible word"}
		}
		if err := verifyEditions(ctx, tx); err != nil {
			return err
		}
		names := append(swapNames(""), "word_random_buckets_staging", "word_random_buckets_old")
		leftover, err := leftoverSwap(ctx, tx, names)
		if err != nil {
			return err
		}
		if leftover != "" {
			return &VerificationError{"leftover corpus swap table: " + leftover}
		}
		result = Verification{"OK", version, counts.WordCount, counts.ExampleCount, counts.QuoteCount}
		return nil
	})
	return result, err
}

func verifyEditions(ctx context.Context, tx *sql.Tx) error {
	var edition string
	err := tx.QueryRowContext(ctx, `SELECT d.edition_date FROM daily_editions d
		LEFT JOIN words w ON w.id = d.word_id
		LEFT JOIN daily_quotes q ON q.id = d.quote_id
		WHERE w.id IS NULL OR q.id IS NULL LIMIT 1`).Scan(&edition)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return &VerificationError{fmt.Sprintf("daily_editions has a missing word or quote on %s", edition)}
}

func readCounts(ctx context.Context, tx *sql.Tx, summary *Summary, verify bool) error {
	for _, entry := range []struct {
		table string
		count *int64
	}{
		{"words", &summary.WordCount}, {"examples", &summary.ExampleCount}, {"daily_quotes", &summary.QuoteCount},
	} {
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+entry.table).Scan(entry.count); err != nil {
			return err
		}
		if verify && entry.table != "examples" && *entry.count == 0 {
			return &VerificationError{entry.table + " is empty"}
		}
	}
	return nil
}
