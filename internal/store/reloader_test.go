package store_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
)

func TestReloaderFollowsVersionResetAndIgnoresMissingMarker(t *testing.T) {
	newSnap := func(version uint64) *sampler.Snapshot {
		return sampler.NewSnapshot(
			version, 1, 1, 1, "2026-12-01T00:00:00Z",
			[]sampler.WordEntry{{ID: 1, WordLen: 5, CEFR: "B1", DailyEligible: true}},
			[]sampler.QuoteEntry{{ID: 10, Category: "wisdom", CharLen: 30}},
		)
	}
	clk := stubClock{now: time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC), tz: "UTC"}
	st := &stubSnapshotStore{snap: newSnap(5), dbVersion: 5}
	rel := store.NewReloader(st, clk, "salt", time.Hour)
	ctx := t.Context()
	if err := rel.Init(ctx); err != nil {
		t.Fatalf("Reloader.Init() unexpected error: %v", err)
	}

	// A missing dataset_meta row reports version 0 and must not replace the snapshot.
	st.dbVersion = 0
	st.snap = newSnap(0)
	if rel.CheckAndReloadOnce(ctx) {
		t.Error("CheckAndReloadOnce() = true for version 0, want false")
	}
	if got := rel.Snapshot().Version; got != 5 {
		t.Errorf("Snapshot().Version after version 0 = %d, want 5", got)
	}

	// A rebuilt database restarts at a lower version and must be picked up.
	st.dbVersion = 1
	st.snap = newSnap(1)
	if !rel.CheckAndReloadOnce(ctx) {
		t.Error("CheckAndReloadOnce() = false after reset v5 -> v1, want true")
	}
	if got := rel.Snapshot().Version; got != 1 {
		t.Errorf("Snapshot().Version after reset = %d, want 1", got)
	}

	// The same version afterwards is a no-op.
	if rel.CheckAndReloadOnce(ctx) {
		t.Error("CheckAndReloadOnce() = true for unchanged v1, want false")
	}
}

func TestConcurrentReloadCannotInstallOlderSnapshotLast(t *testing.T) {
	newSnapshot := func(version uint64) *sampler.Snapshot {
		return sampler.NewSnapshot(version, 0, 0, 0, "", nil, nil)
	}
	dbStore := &orderedReloadStore{
		version: 1,
		initial: newSnapshot(1),
		stale:   newSnapshot(2),
		latest:  newSnapshot(3),
		loading: make(chan struct{}),
		release: make(chan struct{}),
	}
	reloader := store.NewReloader(dbStore, stubClock{tz: "UTC"}, "salt", time.Hour)
	if err := reloader.Init(t.Context()); err != nil {
		t.Fatal(err)
	}
	dbStore.setVersion(2)
	firstDone := make(chan struct{})
	go func() {
		reloader.CheckAndReloadOnce(t.Context())
		close(firstDone)
	}()
	<-dbStore.loading
	dbStore.setVersion(3)
	secondDone := make(chan struct{})
	go func() {
		reloader.CheckAndReloadOnce(t.Context())
		close(secondDone)
	}()
	close(dbStore.release)
	<-firstDone
	<-secondDone
	if got := reloader.Snapshot().Version; got != 3 {
		t.Errorf("Snapshot().Version = %d, want latest version 3", got)
	}
}

type orderedReloadStore struct {
	mu      sync.Mutex
	version uint64
	loads   int
	initial *sampler.Snapshot
	stale   *sampler.Snapshot
	latest  *sampler.Snapshot
	loading chan struct{}
	release chan struct{}
}

func (s *orderedReloadStore) setVersion(version uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.version = version
}

func (s *orderedReloadStore) FetchDatasetVersion(context.Context) (uint64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.version, nil
}

func (s *orderedReloadStore) LoadSnapshot(context.Context) (*sampler.Snapshot, error) {
	s.mu.Lock()
	s.loads++
	load := s.loads
	s.mu.Unlock()
	switch load {
	case 1:
		return s.initial, nil
	case 2:
		close(s.loading)
		<-s.release
		return s.stale, nil
	default:
		return s.latest, nil
	}
}

func (*orderedReloadStore) ResolveDailyEdition(context.Context, string, string, string, string, *sampler.Snapshot, bool) (lexicon.DailyResolution, error) {
	return lexicon.DailyResolution{}, nil
}

func TestReloaderSkipsMaterializationWithIncompleteSnapshot(t *testing.T) {
	words := []sampler.WordEntry{{ID: 1, DailyEligible: true}}
	quotes := []sampler.QuoteEntry{{ID: 2}}
	for _, tc := range []struct {
		name   string
		words  []sampler.WordEntry
		quotes []sampler.QuoteEntry
	}{
		{"no words", nil, quotes},
		{"no quotes", words, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			snap := sampler.NewSnapshot(1, len(tc.words), 0, len(tc.quotes), "", tc.words, tc.quotes)
			st := &stubSnapshotStore{snap: snap, dbVersion: snap.Version}
			rel := store.NewReloader(st, stubClock{tz: "UTC"}, "salt", time.Hour)
			if !rel.CheckAndReloadOnce(t.Context()) || rel.Snapshot() != snap || len(st.dailyCalls) != 0 {
				t.Errorf("CheckAndReloadOnce(%s) did not install snapshot without materialization; active=%p, want %p; materializations=%d, want 0", tc.name, rel.Snapshot(), snap, len(st.dailyCalls))
			}
		})
	}
}

func TestReloaderPollsAndMaterializesMidnight(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		newSnapshot := func(version uint64) *sampler.Snapshot {
			return sampler.NewSnapshot(version, 1, 0, 1, "",
				[]sampler.WordEntry{{ID: 1, DailyEligible: true}}, []sampler.QuoteEntry{{ID: 2}})
		}
		v1, v2 := newSnapshot(1), newSnapshot(2)
		st := &stubSnapshotStore{snap: v1, dbVersion: 1, dailyErr: errors.New("materialization unavailable")}
		clk := runningClock{
			stubClock: stubClock{now: time.Date(2026, 12, 1, 23, 59, 59, 0, time.UTC), tz: "UTC"},
			started:   time.Now(),
		}
		rel := store.NewReloader(st, clk, "test-salt", 2*time.Second)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		if err := rel.Init(ctx); err != nil {
			t.Fatalf("Init() = %v, want nil despite materialization error", err)
		}
		checkMaterialization(t, st.materializations(), 1, "2026-12-01", v1)
		rel.Start(ctx)
		synctest.Wait()
		time.Sleep(1500 * time.Millisecond) // Advance only the bubble's clock past midnight.
		synctest.Wait()
		checkMaterialization(t, st.materializations(), 2, "2026-12-02", v1)

		st.setSnapshot(v2, 2)
		time.Sleep(600 * time.Millisecond)
		synctest.Wait()
		if got := rel.Snapshot(); got != v2 {
			t.Errorf("Snapshot() after poll = %p, want version 2 (%p)", got, v2)
		}
		checkMaterialization(t, st.materializations(), 3, "2026-12-02", v2)
		if got := rel.SnapshotReloadFailures(); got != 0 {
			t.Errorf("SnapshotReloadFailures() after materialization errors = %d, want 0", got)
		}

		cancel()
		synctest.Wait()
	})
}

func checkMaterialization(t *testing.T, calls []materialization, count int, day string, snap *sampler.Snapshot) {
	t.Helper()
	if len(calls) != count {
		t.Fatalf("materialization calls = %d, want %d", len(calls), count)
	}
	want := materialization{day, day, "UTC", "test-salt", snap, false}
	if got := calls[count-1]; got != want {
		t.Errorf("last materialization = %+v, want %+v", got, want)
	}
}

type runningClock struct {
	stubClock
	started time.Time
}

func (c runningClock) Now() time.Time { return c.now.Add(time.Since(c.started)) }
