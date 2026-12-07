package store

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

// clockSource is a consumer-side minimal interface satisfied by *clock.Host and test fakes.
type clockSource interface {
	Now() time.Time
	TimezoneName() string
}

// snapshotStore is the minimal persistence contract required by Reloader (satisfied by *MySQL).
type snapshotStore interface {
	LoadSnapshot(ctx context.Context) (*sampler.Snapshot, error)
	FetchDatasetVersion(ctx context.Context) (uint64, error)
	ResolveDailyEdition(
		ctx context.Context,
		targetDate, todayDate, serverTZ, salt string,
		snap *sampler.Snapshot,
		includeExamples bool,
	) (lexicon.DailyResolution, error)
}

// Reloader coordinates lock-free atomic.Pointer[sampler.Snapshot] swaps driven by dataset_meta.version.
type Reloader struct {
	db             snapshotStore
	clk            clockSource
	salt           string
	pollInterval   time.Duration
	snapPtr        atomic.Pointer[sampler.Snapshot]
	reloadFailures atomic.Uint64
	reloadMu       sync.Mutex
}

// NewReloader constructs a Reloader without starting background goroutines.
func NewReloader(
	db snapshotStore,
	clk clockSource,
	salt string,
	pollInterval time.Duration,
) *Reloader {
	return &Reloader{
		db:           db,
		clk:          clk,
		salt:         salt,
		pollInterval: pollInterval,
	}
}

// Init loads the initial in-memory Snapshot and pre-materializes today's edition.
func (r *Reloader) Init(ctx context.Context) error {
	snap, err := r.db.LoadSnapshot(ctx)
	if err != nil {
		return err
	}
	r.snapPtr.Store(snap)
	slog.InfoContext(ctx, "Initialized snapshot", "dataset_version", snap.Version,
		"words", snap.WordCount, "quotes", snap.QuoteCount, "timezone", r.clk.TimezoneName())
	r.ensureTodayMaterialized(ctx, snap)
	return nil
}

// Snapshot returns the currently active immutable Snapshot without locking.
func (r *Reloader) Snapshot() *sampler.Snapshot {
	return r.snapPtr.Load()
}

// SnapshotReloadFailures returns the number of failed version checks or reloads.
func (r *Reloader) SnapshotReloadFailures() uint64 {
	return r.reloadFailures.Load()
}

// Start launches background version polling and local-midnight rollover goroutines bound to ctx.
func (r *Reloader) Start(ctx context.Context) {
	go r.pollLoop(ctx)
	go r.midnightRolloverLoop(ctx)
}

// CheckAndReloadOnce checks dataset_meta.version and swaps the active Snapshot
// when it differs from the active version. A lower version (for example after
// the database was rebuilt) also reloads; version 0 means the marker is absent
// and keeps the current Snapshot.
func (r *Reloader) CheckAndReloadOnce(ctx context.Context) bool {
	// The poller and an ETL completion notification can arrive together. Keep
	// version check, load, and swap in one critical section so an older load
	// cannot overwrite a newer snapshot.
	r.reloadMu.Lock()
	defer r.reloadMu.Unlock()
	if ctx.Err() != nil {
		return false
	}

	cur := r.snapPtr.Load()
	var curVer uint64
	if cur != nil {
		curVer = cur.Version
	}

	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	dbVer, err := r.db.FetchDatasetVersion(checkCtx)
	cancel()
	if err != nil {
		r.reloadFailures.Add(1)
		slog.WarnContext(ctx, "Dataset version poll failed", "error", err)
		return false
	}
	if dbVer == 0 || dbVer == curVer {
		return false
	}

	loadCtx, loadCancel := context.WithTimeout(ctx, 30*time.Second)
	nextSnap, err := r.db.LoadSnapshot(loadCtx)
	loadCancel()
	if err != nil {
		r.reloadFailures.Add(1)
		slog.ErrorContext(ctx, "Snapshot reload failed", "target_version", dbVer, "error", err)
		return false
	}

	r.snapPtr.Store(nextSnap)
	slog.InfoContext(ctx, "Reloaded snapshot", "previous_version", curVer,
		"dataset_version", nextSnap.Version, "words", nextSnap.WordCount, "quotes", nextSnap.QuoteCount)
	r.ensureTodayMaterialized(ctx, nextSnap)
	return true
}

func (r *Reloader) pollLoop(ctx context.Context) {
	ticker := time.NewTicker(r.pollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			r.CheckAndReloadOnce(ctx)
		}
	}
}

func (r *Reloader) midnightRolloverLoop(ctx context.Context) {
	for {
		now := r.clk.Now()
		waitSec := clock.SecondsUntilNextMidnight(now)
		timer := time.NewTimer(time.Duration(waitSec)*time.Second + 150*time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			r.ensureTodayMaterialized(ctx, r.snapPtr.Load())
		}
	}
}

func (r *Reloader) ensureTodayMaterialized(ctx context.Context, snap *sampler.Snapshot) {
	if snap == nil || !snap.HasWords() || len(snap.Quotes) == 0 {
		return
	}
	now := r.clk.Now()
	today := clock.FormatDate(now)
	mCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, err := r.db.ResolveDailyEdition(mCtx, today, today, r.clk.TimezoneName(), r.salt, snap, false); err != nil {
		slog.WarnContext(ctx, "Daily edition pre-materialization failed", "date", today, "error", err)
	}
}
