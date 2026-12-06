package store_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
)

type stubClock struct {
	now time.Time
	tz  string
}

func (s stubClock) Now() time.Time       { return s.now }
func (s stubClock) TimezoneName() string { return s.tz }

// stubSnapshotStore is safe to read from reloader goroutines. Tests that change
// it while those goroutines run must use setSnapshot and materializations.
type stubSnapshotStore struct {
	mu         sync.Mutex
	snap       *sampler.Snapshot
	dbVersion  uint64
	loadErr    error
	versionErr error
	dailyErr   error
	dailyCalls []materialization
}

type materialization struct {
	target, today, tz, salt string
	snapshot                *sampler.Snapshot
	examples                bool
}

func (s *stubSnapshotStore) setSnapshot(snap *sampler.Snapshot, version uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.snap, s.dbVersion = snap, version
}

func (s *stubSnapshotStore) materializations() []materialization {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.dailyCalls)
}

func (s *stubSnapshotStore) LoadSnapshot(context.Context) (*sampler.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return nil, s.loadErr
	}
	return s.snap, nil
}

func (s *stubSnapshotStore) FetchDatasetVersion(context.Context) (uint64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.versionErr != nil {
		return 0, s.versionErr
	}
	return s.dbVersion, nil
}

func (s *stubSnapshotStore) ResolveDailyEdition(
	_ context.Context,
	targetDate, todayDate, serverTZ, salt string,
	snap *sampler.Snapshot,
	examples bool,
) (lexicon.DailyResolution, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dailyCalls = append(s.dailyCalls, materialization{targetDate, todayDate, serverTZ, salt, snap, examples})
	if s.dailyErr != nil {
		return lexicon.DailyResolution{}, s.dailyErr
	}
	return lexicon.DailyResolution{Edition: lexicon.DailyEdition{Date: targetDate, ServerTZ: serverTZ}, Persisted: true}, nil
}

func TestReloaderLifecycleAndErrorResilience(t *testing.T) {
	snapV1 := sampler.NewSnapshot(
		1, 1, 1, 1, "2026-11-29T00:00:00Z",
		[]sampler.WordEntry{{ID: 1, WordLen: 5, CEFR: "B1", DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 10, Category: "wisdom", CharLen: 30}},
	)
	snapV2 := sampler.NewSnapshot(
		2, 2, 2, 1, "2026-11-29T01:00:00Z",
		[]sampler.WordEntry{
			{ID: 1, WordLen: 5, CEFR: "B1", DailyEligible: true},
			{ID: 2, WordLen: 8, CEFR: "B2", DailyEligible: true},
		},
		[]sampler.QuoteEntry{{ID: 10, Category: "wisdom", CharLen: 30}},
	)

	clk := stubClock{
		now: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC),
		tz:  "Asia/Shanghai",
	}
	st := &stubSnapshotStore{snap: snapV1, dbVersion: 1}
	rel := store.NewReloader(st, clk, "salt", 50*time.Millisecond)

	ctx := t.Context()

	// Init error handling when LoadSnapshot fails.
	st.loadErr = errors.New("db offline")
	if err := rel.Init(ctx); err == nil {
		t.Fatal("Reloader.Init() succeeded with loadErr, want error")
	}

	st.loadErr = nil
	if err := rel.Init(ctx); err != nil {
		t.Fatalf("Reloader.Init() unexpected error: %v", err)
	}
	if got := rel.Snapshot().Version; got != 1 {
		t.Errorf("Snapshot().Version = %d, want 1", got)
	}
	if len(st.dailyCalls) != 1 {
		t.Errorf("dailyCalls after Init = %d, want 1", len(st.dailyCalls))
	}

	// Unchanged version is a no-op.
	if rel.CheckAndReloadOnce(ctx) {
		t.Error("CheckAndReloadOnce() = true when version unchanged, want false")
	}

	// Transient version fetch error preserves v1 snapshot.
	st.versionErr = errors.New("timeout")
	if rel.CheckAndReloadOnce(ctx) {
		t.Error("CheckAndReloadOnce() = true on versionErr, want false")
	}
	st.versionErr = nil

	// Transient LoadSnapshot error on version bump preserves v1 snapshot.
	st.dbVersion = 2
	st.loadErr = errors.New("transient scan error")
	if rel.CheckAndReloadOnce(ctx) {
		t.Error("CheckAndReloadOnce() = true on loadErr, want false")
	}
	if got := rel.Snapshot().Version; got != 1 {
		t.Errorf("Snapshot().Version after failed reload = %d, want 1", got)
	}

	// Clean recovery swaps atomically to v2.
	st.loadErr = nil
	st.snap = snapV2
	if !rel.CheckAndReloadOnce(ctx) {
		t.Error("CheckAndReloadOnce() = false on v1->v2 bump, want true")
	}
	if got := rel.Snapshot().Version; got != 2 {
		t.Errorf("Snapshot().Version = %d, want 2", got)
	}

	if got := rel.SnapshotReloadFailures(); got != 2 {
		t.Errorf("SnapshotReloadFailures() = %d, want 2", got)
	}
}

func TestMySQLStoreLiveQueries(t *testing.T) {
	db := openLiveStore(t)
	ctx := t.Context()
	if err := db.Ping(ctx); err != nil {
		t.Fatalf("db.Ping() failed: %v", err)
	}

	snap, err := db.LoadSnapshot(ctx)
	if err != nil {
		t.Fatalf("db.LoadSnapshot() failed: %v", err)
	}
	if len(snap.AllWordIDs) < 2 || len(snap.AllQuoteIDs) < 2 {
		t.Fatalf("expected seeded words and quotes in snapshot, got words=%d quotes=%d", len(snap.AllWordIDs), len(snap.AllQuoteIDs))
	}

	// Empty slice returns empty without DB round-trip error.
	emptyWords, err := db.FetchWordsByIDs(ctx, nil, false)
	if err != nil || len(emptyWords) != 0 {
		t.Errorf("FetchWordsByIDs(nil) = (%v, %v), want empty", emptyWords, err)
	}
	emptyQuotes, err := db.FetchQuotesByIDs(ctx, nil)
	if err != nil || len(emptyQuotes) != 0 {
		t.Errorf("FetchQuotesByIDs(nil) = (%v, %v), want empty", emptyQuotes, err)
	}

	// Reversed ID order must be preserved by FetchWordsByIDs and FetchQuotesByIDs.
	wantOrder := []uint32{snap.AllWordIDs[1], snap.AllWordIDs[0]}
	gotWords, err := db.FetchWordsByIDs(ctx, wantOrder, true)
	if err != nil || len(gotWords) != 2 {
		t.Fatalf("FetchWordsByIDs(%v) = (%d items, %v)", wantOrder, len(gotWords), err)
	}
	gotOrder := []uint32{gotWords[0].ID, gotWords[1].ID}
	if diff := cmp.Diff(wantOrder, gotOrder); diff != "" {
		t.Errorf("FetchWordsByIDs order mismatch (-want +got):\n%s", diff)
	}

	wantQuoteOrder := []uint32{snap.AllQuoteIDs[1], snap.AllQuoteIDs[0]}
	gotQuotes, err := db.FetchQuotesByIDs(ctx, wantQuoteOrder)
	if err != nil || len(gotQuotes) != 2 {
		t.Fatalf("FetchQuotesByIDs(%v) = (%d items, %v)", wantQuoteOrder, len(gotQuotes), err)
	}
	if gotQuotes[0].ID != wantQuoteOrder[0] || gotQuotes[1].ID != wantQuoteOrder[1] {
		t.Errorf("FetchQuotesByIDs IDs = [%d, %d], want %v", gotQuotes[0].ID, gotQuotes[1].ID, wantQuoteOrder)
	}

	// Exact lookup + stripword fallback lookup + missing headword.
	exact, err := db.FetchWordByHeadword(ctx, gotWords[0].Word, true)
	if err != nil || exact == nil || exact.ID != gotWords[0].ID {
		t.Errorf("FetchWordByHeadword(exact) = (%+v, %v)", exact, err)
	}
	stripped, err := db.FetchWordByHeadword(ctx, "  "+gotWords[0].Word+"!! ", false)
	if err != nil || stripped == nil || stripped.ID != gotWords[0].ID {
		t.Errorf("FetchWordByHeadword(stripword fallback) = (%+v, %v)", stripped, err)
	}
	missing, err := db.FetchWordByHeadword(ctx, "zzzz_nonexistent_entry", false)
	if err != nil || missing != nil {
		t.Errorf("FetchWordByHeadword(missing) = (%+v, %v), want (nil, nil)", missing, err)
	}

	// 1. Materialize an isolated historical anchor ("2020-05-10") via INSERT IGNORE so live wall-clock rollover never collides.
	anchor, err := db.ResolveDailyEdition(ctx, "2020-05-10", "2020-05-10", "Asia/Shanghai", "salt", snap, true)
	if err != nil || !anchor.Persisted || anchor.Edition.Date != "2020-05-10" || anchor.FallbackFrom != "" {
		t.Errorf("ResolveDailyEdition(anchor) = (%+v, %v), want date %s, persisted %t, fallback %q",
			anchor, err, "2020-05-10", true, "")
	}

	// 2. Unmaterialized gap date ("2020-05-11") after 2020-05-10 falls back to nearest prior materialized row (2020-05-10).
	gap, err := db.ResolveDailyEdition(ctx, "2020-05-11", "2020-05-12", "Asia/Shanghai", "salt", snap, false)
	if err != nil || !gap.Persisted || gap.Edition.Date != "2020-05-10" || gap.FallbackFrom != "2020-05-11" {
		t.Errorf("ResolveDailyEdition(gap) = (%+v, %v), want date %s, persisted %t, fallback %q",
			gap, err, "2020-05-10", true, "2020-05-11")
	}

	// 3. Date preceding all materialized rows synthesizes deterministically via PickDaily with empty fallbackFrom.
	syn, err := db.ResolveDailyEdition(ctx, "1999-01-01", "2020-05-10", "Asia/Shanghai", "salt", snap, true)
	if err != nil || syn.Persisted || syn.Edition.Date != "1999-01-01" || syn.FallbackFrom != "" {
		t.Errorf("ResolveDailyEdition(pre-history) = (%+v, %v), want date %s, persisted %t, fallback %q",
			syn, err, "1999-01-01", false, "")
	}

	history, err := db.FetchDailyHistory(ctx, "2020-05-10", 5)
	if err != nil || len(history) == 0 {
		t.Errorf("FetchDailyHistory() = (%d items, %v), want >= 1", len(history), err)
	}

	// The month calendar lists the anchor with its headword, level and first
	// Chinese gloss, and bounds every edition up to the given date.
	cal, err := db.FetchDailyCalendar(ctx, "2020-05-01", "2020-05-31", "2020-05-31")
	if err != nil {
		t.Fatalf("FetchDailyCalendar(2020-05) failed: %v", err)
	}
	wantZH := ""
	for _, sense := range anchor.Edition.Word.Senses {
		if sense.ZH != "" {
			wantZH = sense.ZH
			break
		}
	}
	wantDay := lexicon.CalendarDay{
		Date: "2020-05-10", Word: anchor.Edition.Word.Word, CEFR: anchor.Edition.Word.CEFR, ZH: wantZH,
	}
	if !slices.Contains(cal.Days, wantDay) || cal.FirstDate > "2020-05-10" ||
		cal.LastDate < "2020-05-10" || cal.LastDate > "2020-05-31" {
		t.Errorf("FetchDailyCalendar(2020-05) = %+v, want it to contain %+v within its bounds", cal, wantDay)
	}
	empty, err := db.FetchDailyCalendar(ctx, "1999-01-01", "1999-01-31", "1999-01-31")
	if err != nil || empty.Days == nil || len(empty.Days) != 0 || empty.FirstDate != "" || empty.LastDate != "" {
		t.Errorf("FetchDailyCalendar(before any edition) = (%+v, %v), want no days and no bounds", empty, err)
	}
}
