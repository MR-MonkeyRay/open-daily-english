package store_test

import (
	"context"
	"testing"
	"time"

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
	ctx := context.Background()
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
