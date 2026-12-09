package store

import (
	"context"
	"sync"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

// snapshotRecovery shares the exceptional daily-edition reload without
// retaining the snapshot after the flight. Each caller may stop waiting independently.
type snapshotRecovery struct {
	timeout time.Duration
	mu      sync.Mutex
	active  *snapshotFlight
}

type snapshotFlight struct {
	done     chan struct{}
	snapshot *sampler.Snapshot
	err      error
}

func (r *snapshotRecovery) load(ctx context.Context, loader func(context.Context) (*sampler.Snapshot, error)) (*sampler.Snapshot, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	r.mu.Lock()
	f := r.active
	if f == nil {
		f = &snapshotFlight{done: make(chan struct{})}
		r.active = f
		// A depleted or disconnected first caller must not curtail work
		// another waiter can still use. Each waiter keeps its own deadline.
		timeout := r.timeout
		if timeout <= 0 {
			timeout = 5 * time.Second
		}
		go r.run(timeout, f, loader)
	}
	r.mu.Unlock()

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-f.done:
		return f.snapshot, f.err
	}
}

func (r *snapshotRecovery) run(timeout time.Duration, f *snapshotFlight, loader func(context.Context) (*sampler.Snapshot, error)) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	f.snapshot, f.err = loader(ctx)

	r.mu.Lock()
	r.active = nil
	close(f.done)
	r.mu.Unlock()
}
