package store

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

func TestSnapshotRecoverySharesLoadDespiteLeaderDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		recovery := snapshotRecovery{timeout: 8 * time.Second}
		started, release := make(chan struct{}), make(chan struct{})
		want := &sampler.Snapshot{Version: 2}
		calls := 0
		load := func(ctx context.Context) (*sampler.Snapshot, error) {
			calls++
			if calls != 1 {
				return nil, errors.New("duplicate load")
			}
			close(started)
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-release:
				return want, nil
			}
		}
		leader, cancel := context.WithTimeout(t.Context(), time.Millisecond)
		defer cancel()
		first := make(chan error, 1)
		go func() {
			_, err := recovery.load(leader, load)
			first <- err
		}()
		<-started
		second := make(chan *sampler.Snapshot, 1)
		go func() {
			got, err := recovery.load(t.Context(), load)
			if err != nil {
				t.Error(err)
			}
			second <- got
		}()
		synctest.Wait()
		time.Sleep(6 * time.Second)
		if err := <-first; !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("first waiter error = %v, want deadline exceeded", err)
		}
		close(release)
		if got := <-second; got != want {
			t.Errorf("second waiter got %p, want %p", got, want)
		}
		if calls != 1 || recovery.active != nil {
			t.Errorf("calls = %d, active flight = %v; want one completed flight", calls, recovery.active)
		}
	})
}

func TestSnapshotRecoveryUsesConfiguredSharedDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		recovery := snapshotRecovery{timeout: 2 * time.Second}
		start := time.Now()
		ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
		defer cancel()
		loaderErr := make(chan error, 1)
		_, err := recovery.load(ctx, func(ctx context.Context) (*sampler.Snapshot, error) {
			<-ctx.Done()
			loaderErr <- ctx.Err()
			return nil, ctx.Err()
		})
		if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) != 2*time.Second {
			t.Errorf("load error = %v after %v; want deadline exceeded after 2s", err, time.Since(start))
		}
		if err := <-loaderErr; !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("loader error = %v, want deadline exceeded", err)
		}
		synctest.Wait()
		if recovery.active != nil {
			t.Fatal("timed-out load still holds the flight")
		}
	})
}

func TestRequestDeadlineBoundsPoolWait(t *testing.T) {
	db := scriptedMySQL(t)
	db.db.SetMaxOpenConns(1)
	held, err := db.db.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := held.Close(); err != nil {
			t.Error(err)
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if _, err := db.FetchDatasetVersion(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("pool wait returned %v, want deadline exceeded", err)
	}
}
