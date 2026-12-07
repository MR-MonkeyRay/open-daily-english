package main

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
)

func TestFinalUsageStatsFlush(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stats.json")
	synctest.Test(t, func(t *testing.T) {
		clk, err := clock.New("UTC")
		if err != nil {
			t.Fatal(err)
		}
		opts := usagestats.Options{Enabled: true, DataFile: path, Clock: clk}
		stats := usagestats.New(opts)

		parent, cancel := context.WithCancel(t.Context())
		stopped := make(chan struct{})
		go func() {
			defer close(stopped)
			stats.RunFlusher(parent)
		}()
		cancel()
		<-stopped
		// Final handler finishes after workers have been canceled.
		stats.Record(usagestats.Event{Endpoint: "daily", Format: "json"})
		if err := flushUsageStats(stats.Flush, 3*time.Second); err != nil {
			t.Fatal(err)
		}
		restored := usagestats.New(opts).Snapshot()
		if got := restored.TodayRequests(clk.Now()); got != 1 {
			t.Fatalf("after shutdown, today requests = %d, want 1", got)
		}
	})
}

func TestFinalUsageStatsFlushDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		release := make(chan struct{})
		defer close(release)
		err := flushUsageStats(func(ctx context.Context) error {
			// Model a syscall that ignores a canceled context.
			<-ctx.Done()
			<-release
			return nil
		}, 3*time.Second)
		if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) != 3*time.Second {
			t.Fatalf("final flush returned %v after %v", err, time.Since(start))
		}
	})
}
