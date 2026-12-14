package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

func TestBuildUint32InClause(t *testing.T) {
	placeholders, args := buildUint32InClause([]uint32{4, 2, 4, 1, 2})
	if placeholders != "?,?,?" || !slices.Equal(args, []any{uint32(4), uint32(2), uint32(1)}) {
		t.Errorf("buildUint32InClause = (%q, %v), want three placeholders and IDs 4, 2, 1", placeholders, args)
	}
}

func TestResolveDailyEditionPropagatesDBErrors(t *testing.T) {
	dbErr := errors.New("daily editions operation denied")
	snap := sampler.NewSnapshot(
		1, 1, 0, 1, "",
		[]sampler.WordEntry{{ID: 1, DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 1}},
	)
	for _, tc := range []struct {
		name, target, wantOperation string
		initialErr                  error
		wantQueries                 int
	}{
		{"initial query", "2026-11-29", "query daily_editions", dbErr, 1},
		{"fallback", "2026-11-28", "query fallback daily edition", nil, 2},
		{"insert", "2026-11-29", "insert daily edition", nil, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn := &editionErrorConn{err: dbErr, initialErr: tc.initialErr}
			db := sql.OpenDB(editionErrorConnector{conn: conn})
			t.Cleanup(func() {
				if err := db.Close(); err != nil {
					t.Errorf("db.Close() failed: %v", err)
				}
			})
			s := &MySQL{db: db}

			resolved, err := s.ResolveDailyEdition(t.Context(), tc.target, "2026-11-29", "UTC", "test-salt", snap, false)
			if resolved.Edition.Date != "" || resolved.Persisted || resolved.FallbackFrom != "" || !errors.Is(err, dbErr) || !strings.HasPrefix(err.Error(), tc.wantOperation+":") {
				t.Errorf("ResolveDailyEdition = (%+v, %v); want wrapped %s error", resolved, err, tc.wantOperation)
			}
			if conn.queries != tc.wantQueries {
				t.Errorf("queries = %d, want %d (stop on error without reading an edition)", conn.queries, tc.wantQueries)
			}
		})
	}
}

func TestFetchWordByHeadwordErrorOmitsLookupValue(t *testing.T) {
	const query = "private-user-input"
	dbErr := errors.New("word lookup unavailable")
	db := sql.OpenDB(editionErrorConnector{conn: &editionErrorConn{err: dbErr}})
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Errorf("db.Close() failed: %v", err)
		}
	})

	s := &MySQL{db: db}
	_, err := s.FetchWordByHeadword(t.Context(), query, false)
	if !errors.Is(err, dbErr) || strings.Contains(err.Error(), query) {
		t.Errorf("FetchWordByHeadword error = %v; want database error without the lookup value", err)
	}
}

// A connector keeps these error-path tests local to database/sql with no live server.
type editionErrorConnector struct{ conn *editionErrorConn }

func (c editionErrorConnector) Connect(context.Context) (driver.Conn, error) { return c.conn, nil }
func (c editionErrorConnector) Driver() driver.Driver                        { return c }
func (c editionErrorConnector) Open(string) (driver.Conn, error)             { return c.conn, nil }

type editionErrorConn struct {
	err        error
	initialErr error
	queries    int
}

func (*editionErrorConn) Close() error { return nil }
func (*editionErrorConn) Prepare(query string) (driver.Stmt, error) {
	return nil, fmt.Errorf("unexpected prepare: %s", query)
}
func (*editionErrorConn) Begin() (driver.Tx, error) { return nil, errors.New("unexpected transaction") }

type stubCorpusTx struct{}

func (stubCorpusTx) Commit() error   { return nil }
func (stubCorpusTx) Rollback() error { return nil }
func (*editionErrorConn) BeginTx(_ context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if !opts.ReadOnly || opts.Isolation != driver.IsolationLevel(sql.LevelRepeatableRead) {
		return nil, fmt.Errorf("unexpected transaction options: %+v", opts)
	}
	return stubCorpusTx{}, nil
}

func (c *editionErrorConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	if query == "SELECT EXISTS(SELECT 1 FROM daily_quotes)" || strings.HasPrefix(query, "SELECT GET_LOCK(") || strings.HasPrefix(query, "SELECT RELEASE_LOCK(") {
		return editionRows([]string{"result"}, []driver.Value{int64(1)}), nil
	}
	c.queries++
	switch {
	case strings.Contains(query, "WHERE edition_date = ?") && c.queries == 1:
		if c.initialErr != nil {
			return nil, c.initialErr
		}
		return emptyEditionRows{"edition_date", "word_id", "quote_id", "server_tz"}, nil
	case strings.Contains(query, "WHERE edition_date <= ?"), strings.Contains(query, "FROM words WHERE word = ?"):
		return nil, c.err
	case strings.Contains(query, "WHERE edition_date < ?"):
		return emptyEditionRows{"edition_date", "word_id", "quote_id"}, nil
	default:
		return nil, fmt.Errorf("unexpected query: %s", query)
	}
}

func (c *editionErrorConn) ExecContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Result, error) {
	if !strings.HasPrefix(query, "INSERT IGNORE INTO daily_editions ") {
		return nil, fmt.Errorf("unexpected exec: %s", query)
	}
	return nil, c.err
}

type emptyEditionRows []string

func (r emptyEditionRows) Columns() []string       { return r }
func (emptyEditionRows) Close() error              { return nil }
func (emptyEditionRows) Next([]driver.Value) error { return io.EOF }

func TestResolveDailyEditionWithPrunedSnapshot(t *testing.T) {
	const today = "2026-11-29"
	for _, tc := range []struct {
		name       string
		liveWordID int64
		wantPicks  [][2]int64
	}{
		{"pair present", 1, [][2]int64{{1, 11}}},
		{"retry pruned pair", 2, [][2]int64{{1, 11}, {2, 12}}},
		{"both pairs pruned", 0, [][2]int64{{1, 11}, {2, 12}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			snap := sampler.NewSnapshot(
				1, 1, 0, 1, "",
				[]sampler.WordEntry{{ID: 1, DailyEligible: true}},
				[]sampler.QuoteEntry{{ID: 11}},
			)
			conn := &editionPublishConn{
				liveWordID: tc.liveWordID,
				date:       time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC),
			}
			db := sql.OpenDB(editionPublishConnector{conn})
			t.Cleanup(func() {
				if err := db.Close(); err != nil {
					t.Errorf("db.Close() failed: %v", err)
				}
			})

			resolved, err := (&MySQL{db: db}).ResolveDailyEdition(
				t.Context(), today, today, "UTC", "test-salt", snap, false,
			)
			edition := resolved.Edition
			if tc.liveWordID == 0 {
				if resolved.Persisted || edition.Date != "" || !errors.Is(err, sql.ErrNoRows) {
					t.Fatalf("ResolveDailyEdition = (%+v, %v), want no edition and ErrNoRows", edition, err)
				}
			} else if err != nil || resolved.FallbackFrom != "" || !resolved.Persisted ||
				int64(edition.Word.ID) != tc.liveWordID || int64(edition.Quote.ID) != tc.liveWordID+10 ||
				edition.Date != today || edition.ServerTZ != "UTC" {
				t.Fatalf("ResolveDailyEdition = (%+v, %q, %v), want live pair for %s", edition, resolved.FallbackFrom, err, today)
			}
			if !slices.Equal(conn.picks, tc.wantPicks) || conn.reloads != len(tc.wantPicks)-1 || conn.recentReads != 1 {
				t.Fatalf("picks = %v, snapshot loads = %d, recent reads = %d; want %v, %d, 1",
					conn.picks, conn.reloads, conn.recentReads, tc.wantPicks, len(tc.wantPicks)-1)
			}
		})
	}
}

func TestFetchWordsByIDsCEFRSource(t *testing.T) {
	dbErr := errors.New("no access to word details")
	for _, tc := range []struct {
		name        string
		source      string
		queryErr    error
		wantQueries int
	}{
		{name: "migrated", source: "cefrj", wantQueries: 1},
		{name: "legacy null row", wantQueries: 1},
		{name: "before migration", queryErr: &mysql.MySQLError{Number: 1054}, wantQueries: 2},
		{name: "unrelated error", queryErr: dbErr, wantQueries: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn := &editionPublishConn{liveWordID: 1, cefrSource: tc.source, wordQueryErr: tc.queryErr}
			db := sql.OpenDB(editionPublishConnector{conn})
			t.Cleanup(func() {
				if err := db.Close(); err != nil {
					t.Errorf("db.Close() failed: %v", err)
				}
			})

			words, err := (&MySQL{db: db}).FetchWordsByIDs(t.Context(), []uint32{1}, false)
			if errors.Is(tc.queryErr, dbErr) {
				if !errors.Is(err, dbErr) {
					t.Fatalf("FetchWordsByIDs error = %v, want %v", err, dbErr)
				}
			} else if err != nil || len(words) != 1 || words[0].CEFR != "B1" || words[0].CEFRSource != tc.source {
				t.Fatalf("FetchWordsByIDs = (%+v, %v), want one B1 word with source %q", words, err, tc.source)
			}
			if conn.wordQueries != tc.wantQueries {
				t.Errorf("word detail queries = %d, want %d", conn.wordQueries, tc.wantQueries)
			}
		})
	}
}

type editionPublishConnector struct{ conn *editionPublishConn }

func (c editionPublishConnector) Connect(context.Context) (driver.Conn, error) { return c.conn, nil }
func (c editionPublishConnector) Driver() driver.Driver                        { return c }
func (c editionPublishConnector) Open(string) (driver.Conn, error)             { return c.conn, nil }

type editionPublishConn struct {
	editionErrorConn
	liveWordID   int64
	date         time.Time
	inserted     bool
	picks        [][2]int64
	reloads      int
	recentReads  int
	cefrSource   string
	wordQueryErr error
	wordQueries  int
}

func (c *editionPublishConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	if query == "SELECT EXISTS(SELECT 1 FROM daily_quotes)" || strings.HasPrefix(query, "SELECT GET_LOCK(") || strings.HasPrefix(query, "SELECT RELEASE_LOCK(") {
		return editionRows([]string{"result"}, []driver.Value{int64(1)}), nil
	}
	switch {
	case strings.Contains(query, "WHERE edition_date = ?"):
		columns := []string{"edition_date", "word_id", "quote_id", "server_tz"}
		if !c.inserted {
			return emptyEditionRows(columns), nil
		}
		return editionRows(columns, []driver.Value{c.date, c.liveWordID, c.liveWordID + 10, "UTC"}), nil
	case strings.Contains(query, "WHERE edition_date < ?"):
		c.recentReads++
		return editionRows([]string{"edition_date", "word_id", "quote_id"}, []driver.Value{c.date.AddDate(0, 0, -1), int64(3), int64(13)}), nil
	case strings.Contains(query, "FROM dataset_meta"):
		c.reloads++
		return editionRows(
			[]string{"version", "word_count", "example_count", "quote_count", "updated_at"},
			[]driver.Value{int64(2), int64(2), int64(0), int64(2), c.date},
		), nil
	case strings.Contains(query, "FROM words ORDER BY id ASC"):
		return editionRows(
			[]string{"id", "word", "word_len", "collins", "cefr", "ngsl_tier", "pos_mask", "tag_csv", "is_daily_eligible"},
			[]driver.Value{int64(2), "live", int64(4), int64(4), "B1", "", int64(1), "", int64(1)},
			[]driver.Value{int64(3), "backup", int64(6), int64(4), "B1", "", int64(1), "", int64(1)},
		), nil
	case strings.Contains(query, "FROM daily_quotes ORDER BY id ASC"):
		return editionRows(
			[]string{"id", "category", "char_len"},
			[]driver.Value{int64(12), "wisdom", int64(10)},
			[]driver.Value{int64(13), "wisdom", int64(11)},
		), nil
	case strings.Contains(query, "FROM words WHERE id IN"):
		c.wordQueries++
		var source string
		if strings.Contains(query, "COALESCE(cefr_source,'')") {
			if c.wordQueryErr != nil {
				return nil, c.wordQueryErr
			}
			source = c.cefrSource
		} else if !strings.Contains(query, "COALESCE(cefr,''), '',") {
			return nil, fmt.Errorf("missing CEFR source expression in %s", query)
		}
		return editionRows(
			[]string{"id", "word", "ipa_uk", "ipa_us", "cefr", "cefr_source", "ngsl_tier", "collins", "oxford_3000", "tag_csv", "exchange_json"},
			[]driver.Value{c.liveWordID, "live", "", "", "B1", source, "", int64(4), int64(0), "", ""},
		), nil
	case strings.Contains(query, "FROM word_senses"):
		return emptyEditionRows{"word_id", "pos", "zh_def", "en_def", "source"}, nil
	case strings.Contains(query, "FROM daily_quotes WHERE id IN"):
		return editionRows(
			[]string{"id", "en_quote", "zh_quote", "author", "category", "source", "attribution", "license"},
			[]driver.Value{c.liveWordID + 10, "A live quote.", "名言", "", "wisdom", "curated", "ODE", "CC0-1.0"},
		), nil
	default:
		return nil, fmt.Errorf("unexpected query: %s", query)
	}
}

func (c *editionPublishConn) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	if !strings.HasPrefix(query, "INSERT IGNORE INTO daily_editions ") ||
		!strings.Contains(query, "FROM words w JOIN daily_quotes q ON q.id = ?") ||
		!strings.Contains(query, "WHERE w.id = ?") {
		return nil, fmt.Errorf("expected an insert guarded by live corpus IDs, got %s", query)
	}
	w, q := args[3].Value.(int64), args[2].Value.(int64)
	c.picks = append(c.picks, [2]int64{w, q})
	if w != c.liveWordID || q != c.liveWordID+10 {
		return driver.RowsAffected(0), nil
	}
	c.inserted = true
	return driver.RowsAffected(1), nil
}

type editionValueRows struct {
	columns []string
	rows    [][]driver.Value
	endErr  error
}

func editionRows(columns []string, rows ...[]driver.Value) *editionValueRows {
	return &editionValueRows{columns: columns, rows: rows}
}

func (r *editionValueRows) Columns() []string { return r.columns }
func (r *editionValueRows) Close() error      { return nil }
func (r *editionValueRows) Next(dest []driver.Value) error {
	if len(r.rows) == 0 {
		if r.endErr != nil {
			return r.endErr
		}
		return io.EOF
	}
	copy(dest, r.rows[0])
	r.rows = r.rows[1:]
	return nil
}
