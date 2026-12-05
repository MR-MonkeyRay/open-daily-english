package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

func TestResolveDailyEditionPropagatesDBErrors(t *testing.T) {
	dbErr := errors.New("daily editions operation denied")
	snap := sampler.NewSnapshot(
		1, 1, 0, 1, "",
		[]sampler.WordEntry{{ID: 1, DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 1}},
	)
	for _, tc := range []struct {
		name, target, wantOperation string
	}{
		{"fallback", "2026-11-28", "query fallback daily edition"},
		{"insert", "2026-11-29", "insert daily edition"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn := &editionErrorConn{err: dbErr}
			db := sql.OpenDB(editionErrorConnector{conn: conn})
			defer db.Close()
			s := &MySQL{db: db}

			ed, fallbackFrom, err := s.ResolveDailyEdition(t.Context(), tc.target, "2026-11-29", "UTC", "test-salt", snap, false)
			if ed != nil || fallbackFrom != "" || !errors.Is(err, dbErr) || !strings.HasPrefix(err.Error(), tc.wantOperation+":") {
				t.Errorf("ResolveDailyEdition = (%+v, %q, %v); want wrapped %s error", ed, fallbackFrom, err, tc.wantOperation)
			}
			if conn.queries != 2 {
				t.Errorf("queries = %d, want 2 (stop on error without reading an edition)", conn.queries)
			}
		})
	}
}

func TestFetchWordByHeadwordErrorOmitsLookupValue(t *testing.T) {
	const query = "private-user-input"
	dbErr := errors.New("word lookup unavailable")
	db := sql.OpenDB(editionErrorConnector{conn: &editionErrorConn{err: dbErr}})
	defer db.Close()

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
	err     error
	queries int
}

func (*editionErrorConn) Close() error { return nil }
func (*editionErrorConn) Prepare(query string) (driver.Stmt, error) {
	return nil, fmt.Errorf("unexpected prepare: %s", query)
}
func (*editionErrorConn) Begin() (driver.Tx, error) { return nil, errors.New("unexpected transaction") }

func (c *editionErrorConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	c.queries++
	switch {
	case strings.Contains(query, "WHERE edition_date = ?") && c.queries == 1:
		return emptyEditionRows{"edition_date", "word_id", "quote_id", "server_tz"}, nil
	case strings.Contains(query, "WHERE edition_date <= ?"), strings.Contains(query, "FROM words WHERE word = ?"):
		return nil, c.err
	case strings.Contains(query, "WHERE edition_date < ?"):
		return emptyEditionRows{"word_id", "quote_id"}, nil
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
