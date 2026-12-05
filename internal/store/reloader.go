package store

import (
	"context"
	"log"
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
	) (*lexicon.DailyEdition, string, error)
}

// Reloader coordinates lock-free atomic.Pointer[sampler.Snapshot] swaps driven by dataset_meta.version.
type Reloader struct {
	db           snapshotStore
	clk          clockSource
	salt         string
	pollInterval time.Duration
	snapPtr      atomic.Pointer[sampler.Snapshot]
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
	log.Printf(
		"[reloader] initialized snapshot v%d (words=%d, quotes=%d, tz=%s)",
		snap.Version, snap.WordCount, snap.QuoteCount, r.clk.TimezoneName(),
	)
	r.ensureTodayMaterialized(ctx, snap)
	return nil
}

// Snapshot returns the currently active immutable Snapshot without locking.
func (r *Reloader) Snapshot() *sampler.Snapshot {
	return r.snapPtr.Load()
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
	cur := r.snapPtr.Load()
	var curVer uint64
	if cur != nil {
		curVer = cur.Version
	}

	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	dbVer, err := r.db.FetchDatasetVersion(checkCtx)
	cancel()
	if err != nil {
		log.Printf("[reloader] dataset_meta poll warning: %v", err)
		return false
	}
	if dbVer == 0 || dbVer == curVer {
		return false
	}

	loadCtx, loadCancel := context.WithTimeout(ctx, 30*time.Second)
	nextSnap, err := r.db.LoadSnapshot(loadCtx)
	loadCancel()
	if err != nil {
		log.Printf("[reloader] snapshot reload error (target v%d): %v", dbVer, err)
		return false
	}

	r.snapPtr.Store(nextSnap)
	log.Printf(
		"[reloader] hot-swapped snapshot v%d -> v%d (words=%d, quotes=%d)",
		curVer, nextSnap.Version, nextSnap.WordCount, nextSnap.QuoteCount,
	)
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
			if snap := r.snapPtr.Load(); snap != nil {
				r.ensureTodayMaterialized(ctx, snap)
			}
		}
	}
}

func (r *Reloader) ensureTodayMaterialized(ctx context.Context, snap *sampler.Snapshot) {
	if snap == nil || len(snap.Words) == 0 || len(snap.Quotes) == 0 {
		return
	}
	now := r.clk.Now()
	today := clock.FormatDate(now)
	mCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, _, err := r.db.ResolveDailyEdition(mCtx, today, today, r.clk.TimezoneName(), r.salt, snap, false); err != nil {
		log.Printf("[reloader] pre-materialize warning for %s: %v", today, err)
	}
}
