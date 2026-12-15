package store

import (
	"context"
	"database/sql"
	"fmt"
)

type corpusQueryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

// readCorpus runs optional checks before pinning the corpus tables, in the
// same read-only transaction as the corpus queries.
func readCorpus[T any](ctx context.Context, db *sql.DB, read func(*sql.Tx) (T, error), beforePin ...func(*sql.Tx) error) (T, error) {
	var zero T
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return zero, fmt.Errorf("begin read-only corpus transaction: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // The transaction is committed explicitly on success.

	for _, check := range beforePin {
		if err := check(tx); err != nil {
			return zero, err
		}
	}

	// Atomic publishing locks table names lexicographically. Pin the first renamed
	// corpus table (see ETL publish.liveTables) before touching words or examples so RENAME waits before
	// it can take a lock needed by a later hydration query.
	var hasQuotes bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM daily_quotes)").Scan(&hasQuotes); err != nil {
		return zero, fmt.Errorf("pin corpus tables: %w", err)
	}
	out, err := read(tx)
	if err != nil {
		return zero, err
	}
	if err := tx.Commit(); err != nil {
		return zero, fmt.Errorf("commit read-only corpus transaction: %w", err)
	}
	return out, nil
}
