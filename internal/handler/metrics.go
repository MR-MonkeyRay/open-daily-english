package handler

import (
	"bytes"
	"fmt"
	"net/http"
	"runtime/metrics"
	"strconv"
	"sync"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
)

// Bucket boundaries are in seconds and cover both fast lookups and slow probes.
var durationBuckets = [...]float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

type requestSeries struct {
	route  string
	method string
	status int
}

type durationHistogram struct {
	buckets [len(durationBuckets)]uint64
	count   uint64
	sum     float64
}

type apiMetrics struct {
	mu                sync.Mutex
	requests          map[requestSeries]uint64
	durations         map[string]*durationHistogram
	readinessFailures uint64
	rateLimited       uint64
}

func (m *apiMetrics) observe(route, method string, status int, elapsed time.Duration) {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions, http.MethodPost, http.MethodPut,
		http.MethodPatch, http.MethodDelete, http.MethodConnect, http.MethodTrace:
	default:
		method = "OTHER"
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	m.requests[requestSeries{route, method, status}]++
	h := m.durations[route]
	if h == nil {
		h = &durationHistogram{}
		m.durations[route] = h
	}
	seconds := elapsed.Seconds()
	h.count++
	h.sum += seconds
	// Store just the first matching bucket; add them cumulatively on scrape.
	for i, upper := range durationBuckets {
		if seconds <= upper {
			h.buckets[i]++
			break
		}
	}
	if (route == "/readyz" || route == "/healthz") && status == http.StatusServiceUnavailable {
		m.readinessFailures++
	}
	if status == http.StatusTooManyRequests {
		m.rateLimited++
	}
}

func (m *apiMetrics) writeHTTPMetrics(b *bytes.Buffer) {
	m.mu.Lock()
	defer m.mu.Unlock()

	const requests = "ode_http_requests_total"
	fmt.Fprintf(b, "# HELP %s Completed API requests.\n# TYPE %s counter\n", requests, requests)
	for key, count := range m.requests {
		// Route and method are chosen from known ASCII literals.
		fmt.Fprintf(b, "%s{route=%q,method=%q,status=%q} %d\n", requests, key.route, key.method, strconv.Itoa(key.status), count)
	}

	const duration = "ode_http_request_duration_seconds"
	fmt.Fprintf(b, "# HELP %s API request durations in seconds.\n# TYPE %s histogram\n", duration, duration)
	for route, h := range m.durations {
		var cumulative uint64
		for i, upper := range durationBuckets {
			cumulative += h.buckets[i]
			fmt.Fprintf(b, "%s_bucket{route=%q,le=\"%g\"} %d\n", duration, route, upper, cumulative)
		}
		fmt.Fprintf(b, "%s_bucket{route=%q,le=\"+Inf\"} %d\n", duration, route, h.count)
		fmt.Fprintf(b, "%s_sum{route=%q} %g\n", duration, route, h.sum)
		fmt.Fprintf(b, "%s_count{route=%q} %d\n", duration, route, h.count)
	}

	writeMetric(b, "ode_readiness_probe_failures_total", "counter", "Readiness requests that returned HTTP 503.", m.readinessFailures)
	writeMetric(b, "ode_rate_limited_requests_total", "counter", "Requests rejected by the API rate limiter.", m.rateLimited)
}

func writeMetric(b *bytes.Buffer, name, typ, help string, value uint64) {
	fmt.Fprintf(b, "# HELP %s %s\n# TYPE %s %s\n%s %d\n", name, help, name, typ, name, value)
}

func (a *API) handleMetrics(w http.ResponseWriter, _ *http.Request) {
	var out bytes.Buffer
	a.metrics.writeHTTPMetrics(&out)

	var version uint64
	if snap := a.mgr.Snapshot(); snap != nil {
		version = snap.Version
	}
	writeMetric(&out, "ode_dataset_version", "gauge", "Loaded dataset version, or zero without a snapshot.", version)
	writeMetric(&out, "ode_snapshot_reload_failures_total", "counter", "Failed snapshot reload checks or loads.", a.mgr.SnapshotReloadFailures())
	var usage usagestats.Metrics
	if a.usageStats != nil {
		usage = a.usageStats.Metrics()
	}
	writeMetric(&out, "ode_usage_stats_save_failures_total", "counter", "Failed usage statistics file saves.", usage.SaveFailures)
	writeMetric(&out, "ode_usage_stats_load_failures_total", "counter", "Failed usage statistics file loads.", usage.LoadFailures)
	writeMetric(&out, "ode_usage_stats_dropped_total", "counter", "Usage statistic increments dropped by validation or bounds.", usage.Dropped)

	samples := []metrics.Sample{
		{Name: "/sched/goroutines:goroutines"},
		{Name: "/memory/classes/heap/objects:bytes"},
		{Name: "/memory/classes/heap/unused:bytes"},
	}
	metrics.Read(samples)
	writeMetric(&out, "go_goroutines", "gauge", "Number of live goroutines.", samples[0].Value.Uint64())
	// Active heap spans include object bytes and reserved space not holding objects.
	heapInUse := samples[1].Value.Uint64() + samples[2].Value.Uint64()
	writeMetric(&out, "go_memstats_heap_inuse_bytes", "gauge", "Bytes in active Go heap spans.", heapInUse)

	w.Header().Set("Content-Type", "text/plain; version=0.0.4")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(out.Bytes())
}
