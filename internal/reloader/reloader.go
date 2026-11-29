// Package reloader manages lock-free snapshot hot swapping and local-midnight daily pre-materialization.
package reloader

import (
	"context"
	"log"
	"sync/atomic"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
)

// clockSource is a consumer-side minimal interface satisfied by *clock.Host and test fakes.
type clockSource interface {
	Now() time.Time
	TimezoneName() string
}

// Manager coordinates atomic.Pointer[sampler.Snapshot] swaps driven by dataset_meta.version.
type Manager struct {
	db           *store.MySQL
	clk          clockSource
	salt         string
	pollInterval time.Duration
	snapPtr      atomic.Pointer[sampler.Snapshot]
}

// New constructs a Manager without starting background goroutines.
func New(
	db *store.MySQL,
	clk clockSource,
	salt string,
	pollInterval time.Duration,
) *Manager {
	return &Manager{
		db:           db,
		clk:          clk,
		salt:         salt,
		pollInterval: pollInterval,
	}
}

// Init loads the initial in-memory Snapshot and pre-materializes today's edition.
func (m *Manager) Init(ctx context.Context) error {
	snap, err := m.db.LoadSnapshot(ctx)
	if err != nil {
		return err
	}
	m.snapPtr.Store(snap)
	log.Printf(
		"[reloader] initialized snapshot v%d (words=%d, quotes=%d, tz=%s)",
		snap.Version, snap.WordCount, snap.QuoteCount, m.clk.TimezoneName(),
	)
	m.ensureTodayMaterialized(ctx, snap)
	return nil
}

// Snapshot returns the currently active immutable Snapshot without locking.
func (m *Manager) Snapshot() *sampler.Snapshot {
	return m.snapPtr.Load()
}

// Start launches background version polling and local-midnight rollover goroutines bound to ctx.
func (m *Manager) Start(ctx context.Context) {
	go m.pollLoop(ctx)
	go m.midnightRolloverLoop(ctx)
}

// CheckAndReloadOnce checks dataset_meta.version and swaps the active Snapshot if incremented.
func (m *Manager) CheckAndReloadOnce(ctx context.Context) bool {
	cur := m.snapPtr.Load()
	var curVer uint64
	if cur != nil {
		curVer = cur.Version
	}

	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	dbVer, err := m.db.FetchDatasetVersion(checkCtx)
	cancel()
	if err != nil {
		log.Printf("[reloader] dataset_meta poll warning: %v", err)
		return false
	}
	if dbVer <= curVer {
		return false
	}

	loadCtx, loadCancel := context.WithTimeout(ctx, 30*time.Second)
	nextSnap, err := m.db.LoadSnapshot(loadCtx)
	loadCancel()
	if err != nil {
		log.Printf("[reloader] snapshot reload error (target v%d): %v", dbVer, err)
		return false
	}

	m.snapPtr.Store(nextSnap)
	log.Printf(
		"[reloader] hot-swapped snapshot v%d -> v%d (words=%d, quotes=%d)",
		curVer, nextSnap.Version, nextSnap.WordCount, nextSnap.QuoteCount,
	)
	m.ensureTodayMaterialized(ctx, nextSnap)
	return true
}

func (m *Manager) pollLoop(ctx context.Context) {
	ticker := time.NewTicker(m.pollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.CheckAndReloadOnce(ctx)
		}
	}
}

func (m *Manager) midnightRolloverLoop(ctx context.Context) {
	for {
		now := m.clk.Now()
		waitSec := clock.SecondsUntilNextMidnight(now)
		timer := time.NewTimer(time.Duration(waitSec)*time.Second + 150*time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			if snap := m.snapPtr.Load(); snap != nil {
				m.ensureTodayMaterialized(ctx, snap)
			}
		}
	}
}

func (m *Manager) ensureTodayMaterialized(ctx context.Context, snap *sampler.Snapshot) {
	if snap == nil || len(snap.Words) == 0 || len(snap.Quotes) == 0 {
		return
	}
	now := m.clk.Now()
	today := clock.FormatDate(now)
	mCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, _, err := m.db.ResolveDailyEdition(mCtx, today, today, m.clk.TimezoneName(), m.salt, snap, false); err != nil {
		log.Printf("[reloader] pre-materialize warning for %s: %v", today, err)
	}
}
