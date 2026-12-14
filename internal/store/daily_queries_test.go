package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store/dblock"
)

const (
	editionColumns     = "edition_date word_id quote_id server_tz"
	editionSQL         = "FROM daily_editions WHERE edition_date = ?"
	boundedEditionSQL  = "FROM daily_editions WHERE edition_date <= ? ORDER BY edition_date DESC LIMIT "
	fallbackSQL        = boundedEditionSQL + "1"
	historySQL         = boundedEditionSQL + "?"
	recentSQL          = "FROM daily_editions WHERE edition_date < ? AND edition_date >= DATE_SUB(?, INTERVAL 365 DAY) ORDER BY edition_date DESC"
	editionsSummarySQL = "SELECT summary.total, summary.first_date, summary.latest_date, recent.edition_date, recent.word, recent.cefr FROM ( SELECT COUNT(*) AS total"
)

func TestResolveDailyEditionStoredAndFallback(t *testing.T) {
	const today = "2026-11-29"
	saved := time.Date(2026, 11, 27, 0, 0, 0, 0, time.UTC)
	snap := sampler.NewSnapshot(1, 1, 0, 1, "", []sampler.WordEntry{{ID: 1, DailyEligible: true}}, []sampler.QuoteEntry{{ID: 2}})
	for _, tc := range []struct {
		name, target, date, tz, fallbackFrom string
		persisted                            bool
		steps                                []sqlStep
	}{
		{
			name: "existing", target: "2026-11-27", date: "2026-11-27", tz: "Asia/Shanghai", persisted: true,
			steps: []sqlStep{sqlRows(editionSQL, []driver.Value{"2026-11-27"}, editionColumns, editionRow(saved, 1, 2, "Asia/Shanghai"))},
		},
		{
			name: "concurrent materialization before fallback read", target: "2026-11-27", date: "2026-11-27", tz: "Asia/Shanghai", persisted: true,
			steps: []sqlStep{
				sqlRows(editionSQL, []driver.Value{"2026-11-27"}, editionColumns),
				sqlRows(fallbackSQL, []driver.Value{"2026-11-27"}, editionColumns, editionRow(saved, 1, 2, "Asia/Shanghai")),
			},
		},
		{
			name: "nearest earlier edition", target: "2026-11-28", date: "2026-11-27", tz: "Asia/Shanghai", fallbackFrom: "2026-11-28", persisted: true,
			steps: []sqlStep{
				sqlRows(editionSQL, []driver.Value{"2026-11-28"}, editionColumns),
				sqlRows(fallbackSQL, []driver.Value{"2026-11-28"}, editionColumns, editionRow(saved, 1, 2, "Asia/Shanghai")),
			},
		},
		{
			name: "synthesize before history", target: "2026-11-26", date: "2026-11-26", tz: "UTC",
			steps: []sqlStep{
				sqlRows(editionSQL, []driver.Value{"2026-11-26"}, editionColumns),
				sqlRows(fallbackSQL, []driver.Value{"2026-11-26"}, editionColumns),
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			steps := append(tc.steps, dailyWordSteps(true)...)
			steps = append(steps, quoteRows([]driver.Value{int64(2)}, quoteRow(2)))
			got, err := scriptedMySQL(t, steps...).ResolveDailyEdition(t.Context(), tc.target, today, "UTC", "salt", snap, true)
			want := lexicon.DailyResolution{Edition: wantEdition(tc.date, tc.tz), Persisted: tc.persisted, FallbackFrom: tc.fallbackFrom}
			if diff := cmp.Diff(want, got); err != nil || diff != "" {
				t.Errorf("ResolveDailyEdition(%q) = %v, want expected edition (-want +got):\n%s", tc.target, err, diff)
			}
		})
	}
}

func TestResolveDailyEditionRemainingErrors(t *testing.T) {
	const today = "2026-11-29"
	const yesterday = "2026-11-28"
	dbErr := errors.New("daily operation unavailable")
	snap := sampler.NewSnapshot(1, 1, 0, 1, "", []sampler.WordEntry{{ID: 1, DailyEligible: true}}, []sampler.QuoteEntry{{ID: 2}})
	empty := sampler.NewSnapshot(1, 0, 0, 0, "", nil, nil)
	lookup := func() sqlStep { return sqlRows(editionSQL, []driver.Value{today}, editionColumns) }
	recent := func() sqlStep {
		return sqlRows(recentSQL, []driver.Value{today, today}, "edition_date word_id quote_id")
	}
	lock := func() sqlStep { return idRows("SELECT GET_LOCK(", []driver.Value{int64(5)}, int64(1)) }
	unlock := func() sqlStep { return idRows("SELECT RELEASE_LOCK(", nil, int64(1)) }
	insert := sqlStep{query: "INSERT IGNORE INTO daily_editions", args: []driver.Value{today, "UTC", int64(2), int64(1)}}
	stored := func() sqlStep {
		return sqlRows(editionSQL, []driver.Value{today}, editionColumns, editionRow(time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC), 1, 2, "UTC"))
	}
	wordArgs, quoteArgs := []driver.Value{int64(1)}, []driver.Value{int64(2)}
	for _, tc := range []struct {
		name, target, operation string
		snapshot                *sampler.Snapshot
		cause                   error
		steps                   []sqlStep
	}{
		{"recent query", today, "query recent daily ids", snap, dbErr, []sqlStep{lookup(), {query: recentSQL, args: []driver.Value{today, today}, err: dbErr}}},
		{"recent scan", today, "scan recent daily id", snap, errScanConversion, []sqlStep{
			lookup(), sqlRows(recentSQL, []driver.Value{today, today}, "edition_date word_id quote_id", []driver.Value{time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC), invalidID, int64(2)}),
		}},
		{"recent iteration", today, "iterate recent daily ids", snap, dbErr, []sqlStep{lookup(), rowsWithError(recent(), dbErr)}},
		{"empty pool today", today, "lexicon or quote pool is empty", empty, nil, []sqlStep{lookup(), recent()}},
		{"empty pool before history", yesterday, "lexicon or quote pool is empty", empty, nil, []sqlStep{
			sqlRows(editionSQL, []driver.Value{yesterday}, editionColumns), sqlRows(fallbackSQL, []driver.Value{yesterday}, editionColumns),
		}},
		{"materialization readback", today, "read materialized daily edition", snap, dbErr, []sqlStep{
			lookup(), recent(), lock(), insert, unlock(), {query: editionSQL, args: []driver.Value{today}, err: dbErr},
		}},
		{"snapshot refresh after ineffective insert", today, "reload snapshot for daily edition", snap, dbErr, []sqlStep{
			lookup(), recent(), lock(), insert, unlock(), lookup(), {query: "FROM dataset_meta WHERE id = 1", err: dbErr},
		}},
		{"word hydration", today, "query words by id", snap, dbErr, []sqlStep{stored(), {query: "FROM words WHERE id IN (?)", args: wordArgs, err: dbErr}}},
		{"quote hydration", today, "query daily_quotes", snap, dbErr, append([]sqlStep{stored()}, append(dailyWordSteps(false),
			sqlStep{query: "FROM daily_quotes WHERE id IN (?)", args: quoteArgs, err: dbErr})...)},
		{"missing hydrated record", today, "daily word or quote record missing", snap, nil, append([]sqlStep{stored()}, append(dailyWordSteps(false), quoteRows(quoteArgs))...)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := scriptedMySQL(t, tc.steps...).ResolveDailyEdition(t.Context(), tc.target, today, "UTC", "salt", tc.snapshot, false)
			if tc.cause != nil {
				checkStoreError(t, "ResolveDailyEdition", err, tc.operation, tc.cause)
			} else if err == nil || err.Error() != tc.operation {
				t.Errorf("ResolveDailyEdition(%q) error = %v, want %q", tc.target, err, tc.operation)
			}
			if diff := cmp.Diff(lexicon.DailyResolution{}, got); diff != "" {
				t.Errorf("ResolveDailyEdition(%q) differs from zero result (-want +got):\n%s", tc.target, diff)
			}
		})
	}
}

func TestCanceledEditionLockDiscardsSession(t *testing.T) {
	s := scriptedMySQL(t, idRows("SELECT GET_LOCK(", []driver.Value{int64(5)}, int64(1)))
	conn, err := s.db.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	release, err := dblock.Edition(ctx, conn)
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	if err := release(); !errors.Is(err, context.Canceled) || s.db.Stats().OpenConnections != 0 {
		t.Fatalf("release = %v, want canceled request and discarded session", err)
	}
}

func TestEditionLockFailureDiscardsSession(t *testing.T) {
	const day = "2026-11-29"
	dbErr := errors.New("session unavailable")
	for _, tc := range []struct {
		name  string
		steps []sqlStep
	}{
		{"acquire", []sqlStep{{query: "SELECT GET_LOCK(", args: []driver.Value{int64(5)}, err: dbErr}}},
		{"release", []sqlStep{
			idRows("SELECT GET_LOCK(", []driver.Value{int64(5)}, int64(1)),
			{query: "INSERT IGNORE INTO daily_editions", args: []driver.Value{day, "UTC", int64(2), int64(1)}},
			{query: "SELECT RELEASE_LOCK(", err: dbErr},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := scriptedMySQL(t, tc.steps...)
			if err := s.insertDailyEdition(t.Context(), day, "UTC", 1, 2); !errors.Is(err, dbErr) {
				t.Fatalf("insertDailyEdition = %v, want session error", err)
			}
			if s.db.Stats().OpenConnections != 0 {
				t.Error("possibly locked connection returned to the pool")
			}
		})
	}
}

func TestFetchDailyHistoryHydratesAndSkipsMissingRecords(t *testing.T) {
	const before = "2026-11-29"
	date := time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)
	wordArgs, quoteArgs := []driver.Value{int64(1), int64(99)}, []driver.Value{int64(2), int64(88)}
	s := scriptedMySQL(t,
		sqlRows(historySQL, []driver.Value{before, int64(4)}, editionColumns,
			editionRow(date, 1, 2, "UTC"),
			editionRow(date.AddDate(0, 0, -1), 99, 2, "UTC"),
			editionRow(date.AddDate(0, 0, -2), 1, 88, "UTC"),
			editionRow(date.AddDate(0, 0, -3), 1, 2, "Asia/Shanghai"),
		),
		wordRows(wordArgs, wordRow(1, "sample")), senseRows(wordArgs),
		exampleRows(wordArgs, exampleRow(1, "A sample.")), quoteRows(quoteArgs, quoteRow(2)),
	)
	got, err := s.FetchDailyHistory(t.Context(), before, 4)
	want := []lexicon.DailyEdition{wantEdition(before, "UTC"), wantEdition("2026-11-26", "Asia/Shanghai")}
	if diff := cmp.Diff(want, got); err != nil || diff != "" {
		t.Errorf("FetchDailyHistory(%q, 4) = %v, want both complete editions (-want +got):\n%s", before, err, diff)
	}
}

func TestFetchDailyHistoryEmptyAndErrors(t *testing.T) {
	const before = "2026-11-29"
	dbErr := errors.New("history unavailable")
	args := []driver.Value{before, int64(1)}
	date := time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)
	history := func() sqlStep { return sqlRows(historySQL, args, editionColumns, editionRow(date, 1, 2, "UTC")) }
	for _, tc := range []struct {
		name, operation string
		cause           error
		steps           []sqlStep
	}{
		{"empty", "", nil, []sqlStep{sqlRows(historySQL, args, editionColumns)}},
		{"query", "query daily_editions history", dbErr, []sqlStep{{query: historySQL, args: args, err: dbErr}}},
		{"scan", "scan daily history row", errScanConversion, []sqlStep{sqlRows(historySQL, args, editionColumns, editionRow(date, invalidID, 2, "UTC"))}},
		{"iteration", "iterate daily history", dbErr, []sqlStep{rowsWithError(history(), dbErr)}},
		{"word hydration", "query words by id", dbErr, []sqlStep{history(), {query: "FROM words WHERE id IN (?)", args: []driver.Value{int64(1)}, err: dbErr}}},
		{"quote hydration", "query daily_quotes", dbErr, append([]sqlStep{history()}, append(dailyWordSteps(true),
			sqlStep{query: "FROM daily_quotes WHERE id IN (?)", args: []driver.Value{int64(2)}, err: dbErr})...)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := scriptedMySQL(t, tc.steps...).FetchDailyHistory(t.Context(), before, 1)
			if tc.cause != nil {
				checkStoreError(t, "FetchDailyHistory", err, tc.operation, tc.cause)
				if got != nil {
					t.Errorf("FetchDailyHistory(%q, 1) = %v, want nil results on error", before, got)
				}
			} else if got == nil || len(got) != 0 || err != nil {
				t.Errorf("FetchDailyHistory(%q, 1) = (%v, %v), want (empty slice, nil)", before, got, err)
			}
		})
	}
}

func TestFetchEditionsSummary(t *testing.T) {
	const today = "2026-11-29"
	args := []driver.Value{today, today}
	first := time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC)
	latest := time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)
	cefr := "B2"
	got, err := scriptedMySQL(t,
		sqlRows(editionsSummarySQL, args, "total first_date latest_date edition_date word cefr",
			[]driver.Value{int64(9), first, latest, latest, "sample", cefr},
			[]driver.Value{int64(9), first, latest, latest.AddDate(0, 0, -1), "untagged", nil}),
	).FetchEditionsSummary(t.Context(), today)
	wantFirst, wantLatest := "2026-11-20", "2026-11-29"
	want := &lexicon.EditionsSummary{
		Total:      9,
		FirstDate:  &wantFirst,
		LatestDate: &wantLatest,
		Recent: []lexicon.RecentEdition{
			{Date: "2026-11-29", Word: "sample", CEFR: &cefr},
			{Date: "2026-11-28", Word: "untagged"},
		},
	}
	if diff := cmp.Diff(want, got); err != nil || diff != "" {
		t.Errorf("FetchEditionsSummary(%q) = (%+v, %v), want expected summary (-want +got):\n%s", today, got, err, diff)
	}
}

func TestFetchEditionsSummaryEmptyAndErrors(t *testing.T) {
	const today = "2026-11-29"
	args := []driver.Value{today, today}
	date := time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)
	dbErr := errors.New("editions summary unavailable")
	summary := func() sqlStep {
		return sqlRows(editionsSummarySQL, args, "total first_date latest_date edition_date word cefr",
			[]driver.Value{int64(1), date, date, date, "sample", "B1"})
	}
	for _, tc := range []struct {
		name, operation string
		cause           error
		steps           []sqlStep
	}{
		{"empty", "", nil, []sqlStep{
			sqlRows(editionsSummarySQL, args, "total first_date latest_date edition_date word cefr",
				[]driver.Value{int64(0), nil, nil, nil, nil, nil}),
		}},
		{"query", "query daily_editions summary", dbErr, []sqlStep{{query: editionsSummarySQL, args: args, err: dbErr}}},
		{"scan", "scan daily_editions summary", errScanConversion, []sqlStep{
			sqlRows(editionsSummarySQL, args, "total first_date latest_date edition_date word cefr",
				[]driver.Value{"invalid", nil, nil, nil, nil, nil}),
		}},
		{"iteration", "iterate daily_editions summary", dbErr, []sqlStep{rowsWithError(summary(), dbErr)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := scriptedMySQL(t, tc.steps...).FetchEditionsSummary(t.Context(), today)
			if tc.cause != nil {
				checkStoreError(t, "FetchEditionsSummary", err, tc.operation, tc.cause)
				if got != nil {
					t.Errorf("FetchEditionsSummary(%q) = %+v, want nil on error", today, got)
				}
				return
			}
			want := &lexicon.EditionsSummary{Recent: []lexicon.RecentEdition{}}
			if diff := cmp.Diff(want, got); err != nil || diff != "" {
				t.Errorf("FetchEditionsSummary(%q) = (%+v, %v), want empty summary (-want +got):\n%s", today, got, err, diff)
			}
		})
	}
}

func TestFetchDatasetVersion(t *testing.T) {
	const query = "SELECT version FROM dataset_meta WHERE id = 1"
	dbErr := errors.New("metadata unavailable")
	for _, tc := range []struct {
		name  string
		step  sqlStep
		want  uint64
		cause error
	}{
		{"found", sqlRows(query, nil, "version", []driver.Value{int64(42)}), 42, nil},
		{"missing marker", sqlRows(query, nil, "version"), 0, nil},
		{"query error", sqlStep{query: query, err: dbErr}, 0, dbErr},
		{"scan error", sqlRows(query, nil, "version", []driver.Value{int64(-1)}), 0, errScanConversion},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := scriptedMySQL(t, tc.step).FetchDatasetVersion(t.Context())
			if tc.cause != nil {
				checkStoreError(t, "FetchDatasetVersion()", err, "query dataset_meta version", tc.cause)
			} else if err != nil {
				t.Errorf("FetchDatasetVersion() error = %v, want nil", err)
			}
			if got != tc.want {
				t.Errorf("FetchDatasetVersion() = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestNewMySQLValidatesDSNAndConfiguresPool(t *testing.T) {
	const invalid = "invalid-dsn"
	_, parseErr := mysql.ParseDSN(invalid)
	got, err := NewMySQL(invalid, 3, 1, 0)
	if got != nil {
		if closeErr := got.Close(); closeErr != nil {
			t.Errorf("Close() = %v, want nil", closeErr)
		}
		t.Error("NewMySQL(invalid DSN) = nonnil store, want nil")
	}
	checkStoreError(t, "NewMySQL(invalid DSN)", err, "open mysql", parseErr)

	for _, lifetime := range []time.Duration{0, time.Minute} {
		s, err := NewMySQL("user@tcp(127.0.0.1:3306)/test?parseTime=true", 3, 1, lifetime)
		if err != nil {
			t.Fatalf("NewMySQL(valid DSN, lifetime %v) = %v, want no error", lifetime, err)
		}
		if n := s.db.Stats().MaxOpenConnections; n != 3 {
			t.Errorf("MaxOpenConnections = %d, want 3", n)
		}
		if err := s.Close(); err != nil {
			t.Errorf("Close() = %v, want nil", err)
		}
	}
}

func TestMySQLPingAndClose(t *testing.T) {
	pingErr := errors.New("ping unavailable")
	closeErr := errors.New("connection close failed")
	conn := &scriptedConn{t: t}
	s := &MySQL{db: sql.OpenDB(scriptedConnector{conn})}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Errorf("Close() = %v, want nil", err)
		}
	})
	if err := s.Ping(t.Context()); err != nil {
		t.Errorf("Ping() = %v, want nil", err)
	}
	conn.pingErr = pingErr
	checkStoreError(t, "Ping()", s.Ping(t.Context()), "ping mysql", pingErr)
	conn.closeErr = closeErr
	if err := s.Close(); !errors.Is(err, closeErr) {
		t.Fatalf("Close() = %v, want %v", err, closeErr)
	}
	if err := s.Ping(t.Context()); err == nil {
		t.Error("Ping() after Close() = nil, want closed pool error")
	}
}

func editionRow(date time.Time, wordID, quoteID int64, tz string) []driver.Value {
	return []driver.Value{date, wordID, quoteID, tz}
}

func quoteRow(id int64) []driver.Value {
	return []driver.Value{id, "A quote.", "名言", "Author", "wisdom", "curated", "ODE", "CC0-1.0"}
}

func quoteRows(args []driver.Value, rows ...[]driver.Value) sqlStep {
	return sqlRows("FROM daily_quotes WHERE id IN "+inArgs(args), args, "id en_quote zh_quote author category source attribution license", rows...)
}

func dailyWordSteps(includeExamples bool) []sqlStep {
	args := []driver.Value{int64(1)}
	steps := []sqlStep{wordRows(args, wordRow(1, "sample")), senseRows(args)}
	if includeExamples {
		steps = append(steps, exampleRows(args, exampleRow(1, "A sample.")))
	}
	return steps
}

func wantEdition(date, tz string) lexicon.DailyEdition {
	return lexicon.DailyEdition{
		Date: date, ServerTZ: tz,
		Word:  lexicon.Word{ID: 1, Word: "sample", Examples: []lexicon.Example{wantExample("A sample.")}},
		Quote: lexicon.Quote{ID: 2, EN: "A quote.", ZH: "名言", Author: "Author", Category: "wisdom", Source: "curated", Attribution: "ODE", License: "CC0-1.0"},
	}
}

func TestNewConfiguredMySQLValidatesConfigAndSetsPoolOptions(t *testing.T) {
	bad := mysql.NewConfig()
	bad.Net = "unknown"
	for _, cfg := range []*mysql.Config{nil, bad} {
		if s, err := NewConfiguredMySQL(cfg, 3, 1, time.Minute); s != nil || err == nil {
			if s != nil {
				if err := s.Close(); err != nil {
					t.Error(err)
				}
			}
			t.Error("invalid config should not create a pool")
		}
	}
	s, err := NewConfiguredMySQL(mysql.NewConfig(), 3, 1, time.Minute, WithRecoveryTimeout(7*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	if s.db.Stats().MaxOpenConnections != 3 || s.recovery.timeout != 7*time.Second {
		t.Error("configured pool did not preserve max connections and recovery timeout")
	}
}
