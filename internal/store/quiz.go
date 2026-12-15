package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/go-sql-driver/mysql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
)

// WithQuizRead checks the dataset version before any corpus reads and runs read
// in the same read-only transaction. The callback must return read errors;
// its results are usable only if WithQuizRead returns nil.
func (s *MySQL) WithQuizRead(ctx context.Context, snapshotVersion uint64, read func(quiz.Reader) error) error {
	_, err := readCorpus(ctx, s.db, func(tx *sql.Tx) (struct{}, error) {
		return struct{}{}, read(quizReader{ctx: ctx, tx: tx})
	}, func(tx *sql.Tx) error {
		var version uint64
		err := tx.QueryRowContext(ctx, "SELECT version FROM dataset_meta WHERE id = 1").Scan(&version)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			return quiz.ErrSnapshotMismatch
		case err != nil:
			return fmt.Errorf("query quiz dataset version: %w", err)
		case version == 0 || version != snapshotVersion:
			return quiz.ErrSnapshotMismatch
		default:
			return nil
		}
	})
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) && mysqlErr.Number == 1412 { // ER_TABLE_DEF_CHANGED
		return fmt.Errorf("%w: %w", quiz.ErrSnapshotMismatch, err)
	}
	return err
}

type quizReader struct {
	ctx context.Context
	tx  *sql.Tx
}

func (r quizReader) ResolveHeadwords(words []string) (map[string]uint32, error) {
	resolved := make(map[string]uint32, len(words))
	if len(words) == 0 {
		return resolved, nil
	}
	requested := make(map[string]bool, len(words))
	args := make([]any, 0, len(words))
	for _, word := range words {
		requested[word] = true
		args = append(args, word)
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(args)), ",")
	// As in dictionary lookup, the indexed words.word column's utf8mb4_bin
	// collation provides case-sensitive matching. Recheck the verbatim string
	// because this collation can equate headwords with trailing spaces.
	rows, err := r.tx.QueryContext(r.ctx, "SELECT word, id FROM words WHERE word IN ("+placeholders+")", args...)
	if err != nil {
		return nil, quizHeadwordError{op: "resolve quiz headwords", cause: err}
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked after iteration.
	for rows.Next() {
		var word string
		var id uint32
		if err := rows.Scan(&word, &id); err != nil {
			return nil, quizHeadwordError{op: "scan quiz headword", cause: err}
		}
		if requested[word] {
			resolved[word] = id
		}
	}
	if err := rows.Err(); err != nil {
		return nil, quizHeadwordError{op: "iterate quiz headwords", cause: err}
	}
	return resolved, nil
}

// Keep potentially input-bearing server diagnostics out of the printable
// error while preserving the cause for errors.Is and errors.As.
type quizHeadwordError struct {
	op    string
	cause error
}

func (e quizHeadwordError) Error() string { return e.op }
func (e quizHeadwordError) Unwrap() error { return e.cause }

func (r quizReader) FetchWords(ids []uint32) (map[uint32]lexicon.Word, error) {
	words, err := fetchWordsByIDs(r.ctx, r.tx, ids, false)
	if err != nil {
		return nil, err
	}
	byID := make(map[uint32]lexicon.Word, len(words))
	for _, word := range words {
		byID[word.ID] = word
	}
	return byID, nil
}
