package handler

import (
	"context"
	"log/slog"
	"net/http"
	"sync"
	"time"
)

const (
	healthProbeTimeout = 2 * time.Second
	healthResultTTL    = time.Second
	healthProbeOp      = "database readiness probe"
)

type healthState struct {
	mu        sync.Mutex
	inFlight  *healthProbe
	healthy   bool
	expiresAt time.Time
}

type healthProbe struct {
	done    chan struct{}
	healthy bool // Published before done is closed.
}

func (a *API) databaseReady(ctx context.Context) bool {
	h := &a.health
	h.mu.Lock()
	if a.clk.Now().Before(h.expiresAt) {
		healthy := h.healthy
		h.mu.Unlock()
		return healthy
	}
	probe := h.inFlight
	if probe == nil {
		probe = &healthProbe{done: make(chan struct{})}
		h.inFlight = probe
		go a.runHealthProbe(probe, requestID(ctx))
	}
	h.mu.Unlock()

	select {
	case <-probe.done:
		return probe.healthy
	case <-ctx.Done():
		return false
	}
}

func (a *API) runHealthProbe(probe *healthProbe, id string) {
	// A caller can stop waiting without canceling the shared readiness result.
	timeout := healthProbeTimeout
	if a.queryTimeout > 0 {
		timeout = min(timeout, a.queryTimeout)
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	err := a.db.Ping(ctx)
	if err != nil {
		slog.ErrorContext(ctx, "API operation failed", "operation", healthProbeOp, "status", http.StatusServiceUnavailable,
			"request_id", id, "error", err)
	}

	h := &a.health
	h.mu.Lock()
	probe.healthy = err == nil
	h.healthy = probe.healthy
	h.expiresAt = a.clk.Now().Add(healthResultTTL)
	h.inFlight = nil
	close(probe.done)
	h.mu.Unlock()
}
