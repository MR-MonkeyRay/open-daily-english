package store

import (
	"database/sql/driver"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/go-sql-driver/mysql"
	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
)

const (
	quizVersionSQL = "SELECT version FROM dataset_meta WHERE id = 1"
	quizPinSQL     = "SELECT EXISTS(SELECT 1 FROM daily_quotes)"
)

func quizVersionRows(versions ...int64) sqlStep {
	var rows [][]driver.Value
	for _, version := range versions {
		rows = append(rows, []driver.Value{version})
	}
	return sqlRows(quizVersionSQL, nil, "version", rows...)
}

func quizPinRows() sqlStep {
	return sqlRows(quizPinSQL, nil, "exists", []driver.Value{int64(1)})
}

func scriptedQuizRead(t *testing.T, commit bool, steps ...sqlStep) (*MySQL, *scriptedConn) {
	t.Helper()
	conn := &scriptedConn{checkTransaction: true, steps: steps}
	s := newScriptedMySQL(t, conn)
	t.Cleanup(func() {
		commits, rollbacks := 0, 1
		if commit {
			commits, rollbacks = 1, 0
		}
		if conn.inTransaction || conn.begins != 1 || conn.commits != commits || conn.rollbacks != rollbacks {
			t.Errorf("transaction: active=%t, begins=%d, commits=%d, rollbacks=%d; want inactive, 1 begin, %d commits, %d rollbacks",
				conn.inTransaction, conn.begins, conn.commits, conn.rollbacks, commits, rollbacks)
		}
	})
	return s, conn
}

func TestWithQuizReadResolvesAndHydratesInOneTransaction(t *testing.T) {
	const resolve = "SELECT word, id FROM words WHERE word IN (?,?,?,?,?)"
	args := []driver.Value{int64(8), int64(99), int64(7)}
	// Model the collation returning a padded match, which must not be mapped.
	s, _ := scriptedQuizRead(t, true,
		quizVersionRows(42),
		quizPinRows(),
		sqlRows(resolve, []driver.Value{"May", "may", "MAY", "miss-ing", "padded "}, "word id",
			[]driver.Value{"May", int64(7)}, []driver.Value{"padded", int64(6)}, []driver.Value{"may", int64(8)}),
		wordRows(args, wordRow(7, "May"), wordRow(8, "may")),
		senseRows(args,
			[]driver.Value{int64(8), "v", "可能", "might", "curated"},
			[]driver.Value{int64(99), "n", "孤立的", "orphan", "curated"}),
	)
	err := s.WithQuizRead(t.Context(), 42, func(r quiz.Reader) error {
		resolved, err := r.ResolveHeadwords([]string{"May", "may", "MAY", "miss-ing", "padded "})
		if err != nil {
			return err
		}
		if diff := cmp.Diff(map[string]uint32{"May": 7, "may": 8}, resolved); diff != "" {
			t.Errorf("resolved headwords (-want +got):\n%s", diff)
		}
		got, err := r.FetchWords([]uint32{resolved["may"], 99, resolved["May"], resolved["may"]})
		if err != nil {
			return err
		}
		want := map[uint32]lexicon.Word{
			7: {ID: 7, Word: "May"},
			8: {ID: 8, Word: "may", Senses: []lexicon.Sense{{POS: "v", ZH: "可能", EN: "might", Source: "curated"}}},
		}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("hydrated words (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("WithQuizRead: %v", err)
	}
}

func TestWithQuizReadEmptyBatchesDoNotQueryWords(t *testing.T) {
	s, _ := scriptedQuizRead(t, true, quizVersionRows(42), quizPinRows())
	err := s.WithQuizRead(t.Context(), 42, func(r quiz.Reader) error {
		resolved, err := r.ResolveHeadwords(nil)
		if err != nil || resolved == nil || len(resolved) != 0 {
			t.Errorf("ResolveHeadwords(nil) = (%v, %v), want empty map", resolved, err)
		}
		words, err := r.FetchWords(nil)
		if err != nil || words == nil || len(words) != 0 {
			t.Errorf("FetchWords(nil) = (%v, %v), want empty map", words, err)
		}
		return err
	})
	if err != nil {
		t.Fatalf("WithQuizRead: %v", err)
	}
}

func TestWithQuizReadRejectsUnusableVersions(t *testing.T) {
	for _, tc := range []struct {
		name     string
		snapshot uint64
		step     sqlStep
	}{
		{"missing", 42, quizVersionRows()},
		{"zero", 0, quizVersionRows(0)},
		{"mismatch", 42, quizVersionRows(43)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := scriptedQuizRead(t, false, tc.step)
			err := s.WithQuizRead(t.Context(), tc.snapshot, func(quiz.Reader) error {
				t.Error("callback ran on an unusable dataset version")
				return nil
			})
			if !errors.Is(err, quiz.ErrSnapshotMismatch) {
				t.Errorf("WithQuizRead = %v, want ErrSnapshotMismatch", err)
			}
		})
	}
}

func TestWithQuizReadFallsBackToLegacyCEFRQuery(t *testing.T) {
	args := []driver.Value{int64(7)}
	word := wordRow(7, "May")
	word[4] = "B1"
	legacy := wordRows(args, word)
	legacy.query = "COALESCE(cefr,''), '', COALESCE(ngsl_tier,'')"
	s, _ := scriptedQuizRead(t, true, quizVersionRows(42), quizPinRows(),
		sqlStep{query: "COALESCE(cefr_source,'')", args: args, err: &mysql.MySQLError{
			Number: 1054, Message: "Unknown column 'cefr_source' in 'field list'",
		}},
		legacy, senseRows(args, []driver.Value{int64(7), "n", "五月", "the fifth month", "curated"}),
	)
	err := s.WithQuizRead(t.Context(), 42, func(r quiz.Reader) error {
		got, err := r.FetchWords([]uint32{7})
		if err != nil {
			return err
		}
		want := map[uint32]lexicon.Word{
			7: {ID: 7, Word: "May", CEFR: "B1", Senses: []lexicon.Sense{
				{POS: "n", ZH: "五月", EN: "the fifth month", Source: "curated"},
			}},
		}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("legacy hydration (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("WithQuizRead: %v", err)
	}
}

func TestWithQuizReadClassifiesSQLErrorsWithoutRetry(t *testing.T) {
	const (
		privateWord = "private-review-headword"
		resolve     = "SELECT word, id FROM words WHERE word IN (?)"
		hydrate     = "FROM words WHERE id IN (?)"
	)
	headwordArgs, idArgs := []driver.Value{privateWord}, []driver.Value{int64(7)}
	changed := &mysql.MySQLError{Number: 1412, Message: "Table definition has changed, please retry transaction"}
	denied := &mysql.MySQLError{Number: 1142, Message: "SELECT command denied"}
	badSchema := &mysql.MySQLError{Number: 1146, Message: "Table 'words' doesn't exist"}
	badHeadword := &mysql.MySQLError{Number: 1267, Message: "Cannot compare '" + privateWord + "'"}
	read := func(r quiz.Reader) error {
		if _, err := r.ResolveHeadwords([]string{privateWord}); err != nil {
			return err
		}
		_, err := r.FetchWords([]uint32{7})
		return err
	}
	for _, tc := range []struct {
		name     string
		steps    []sqlStep
		cause    error
		mismatch bool
		callback bool
	}{
		{"version changed", []sqlStep{{query: quizVersionSQL, err: changed}}, changed, true, false},
		{"pin changed", []sqlStep{quizVersionRows(42), {query: quizPinSQL, err: changed}}, changed, true, false},
		{"version denied", []sqlStep{{query: quizVersionSQL, err: denied}}, denied, false, false},
		{"headword changed", []sqlStep{quizVersionRows(42), quizPinRows(),
			{query: resolve, args: headwordArgs, err: fmt.Errorf("server: %w", changed)}}, changed, true, true},
		{"headword diagnostic redacted", []sqlStep{quizVersionRows(42), quizPinRows(),
			{query: resolve, args: headwordArgs, err: badHeadword}}, badHeadword, false, true},
		{"headword iteration changed", []sqlStep{quizVersionRows(42), quizPinRows(),
			rowsWithError(sqlRows(resolve, headwordArgs, "word id", []driver.Value{privateWord, int64(7)}), changed)}, changed, true, true},
		{"headword iteration diagnostic redacted", []sqlStep{quizVersionRows(42), quizPinRows(),
			rowsWithError(sqlRows(resolve, headwordArgs, "word id", []driver.Value{privateWord, int64(7)}), badHeadword)}, badHeadword, false, true},
		{"hydrate schema error is not retried", []sqlStep{quizVersionRows(42), quizPinRows(),
			sqlRows(resolve, headwordArgs, "word id", []driver.Value{privateWord, int64(7)}),
			{query: hydrate, args: idArgs, err: badSchema}}, badSchema, false, true},
		{"sense rows changed", []sqlStep{quizVersionRows(42), quizPinRows(),
			sqlRows(resolve, headwordArgs, "word id", []driver.Value{privateWord, int64(7)}),
			wordRows(idArgs, wordRow(7, privateWord)), rowsWithError(senseRows(idArgs), changed)}, changed, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := scriptedQuizRead(t, false, tc.steps...)
			called := false
			err := s.WithQuizRead(t.Context(), 42, func(r quiz.Reader) error {
				called = true
				return read(r)
			})
			if called != tc.callback {
				t.Errorf("callback called = %t, want %t", called, tc.callback)
			}
			if err == nil || !errors.Is(err, tc.cause) || errors.Is(err, quiz.ErrSnapshotMismatch) != tc.mismatch {
				t.Fatalf("WithQuizRead = %v, want cause %v, mismatch=%t", err, tc.cause, tc.mismatch)
			}
			if strings.Contains(err.Error(), privateWord) {
				t.Errorf("WithQuizRead prints private input: %v", err)
			}
		})
	}
}

func TestWithQuizReadReturnsBeginFailure(t *testing.T) {
	beginErr := errors.New("begin failed")
	conn := &scriptedConn{checkTransaction: true, beginErr: beginErr}
	s := newScriptedMySQL(t, conn)
	called := false
	err := s.WithQuizRead(t.Context(), 42, func(quiz.Reader) error {
		called = true
		return nil
	})
	if called {
		t.Error("callback ran after BeginTx failed")
	}
	if !errors.Is(err, beginErr) || errors.Is(err, quiz.ErrSnapshotMismatch) {
		t.Errorf("WithQuizRead = %v, want ordinary wrapped BeginTx error", err)
	}
	if conn.inTransaction || conn.begins != 0 || conn.commits != 0 || conn.rollbacks != 0 {
		t.Errorf("transaction after BeginTx failure: active=%t, begins=%d, commits=%d, rollbacks=%d; want all zero",
			conn.inTransaction, conn.begins, conn.commits, conn.rollbacks)
	}
}

func TestWithQuizReadReturnsCommitFailure(t *testing.T) {
	s, conn := scriptedQuizRead(t, true, quizVersionRows(42), quizPinRows())
	conn.commitErr = errors.New("commit failed")
	err := s.WithQuizRead(t.Context(), 42, func(quiz.Reader) error { return nil })
	if !errors.Is(err, conn.commitErr) || errors.Is(err, quiz.ErrSnapshotMismatch) {
		t.Errorf("WithQuizRead = %v, want ordinary wrapped commit error", err)
	}
}
