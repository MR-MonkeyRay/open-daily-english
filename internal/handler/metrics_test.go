package handler_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
)

func TestMetricsExposition(t *testing.T) {
	st := newMemStore()
	st.ping = func(context.Context) error { return errors.New("database unavailable") }
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot(), reloadFailures: 2}, clk, handler.Options{
		RateLimitEnabled: true, RateLimitRPS: 0.001, RateLimitBurst: 1,
	}).Routes()

	for _, tc := range []struct {
		path   string
		status int
	}{
		{"/api/v1/dictionary/serendipity", http.StatusOK},
		{"/api/v1/dictionary/not-a-real-word", http.StatusTooManyRequests},
		{"/readyz", http.StatusServiceUnavailable},
		{"/healthz", http.StatusServiceUnavailable},
	} {
		if got := get(mux, tc.path).Code; got != tc.status {
			t.Fatalf("%s: status %d, want %d", tc.path, got, tc.status)
		}
	}
	for _, method := range []string{"CUSTOM1", "CUSTOM2"} {
		mux.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, "/unknown-path", nil))
	}

	rec := get(mux, "/metrics")
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "text/plain; version=0.0.4" ||
		rec.Header().Get("RateLimit-Limit") != "" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("/metrics = %d, headers %v", rec.Code, rec.Header())
	}
	body := rec.Body.String()
	if !strings.HasSuffix(body, "\n") {
		t.Error("exposition must end in a newline")
	}
	for _, literal := range []string{"serendipity", "not-a-real-word", "unknown-path", "CUSTOM1", "CUSTOM2"} {
		if strings.Contains(body, literal) {
			t.Errorf("unexpected unbounded label %q", literal)
		}
	}

	lines := strings.Split(strings.TrimSuffix(body, "\n"), "\n")
	sampleRE := regexp.MustCompile(`^([a-z_][a-z_0-9]*(?:\{(?:[a-z_]+="[^"]*")(?:,[a-z_]+="[^"]*")*\})?) (\S+)$`)
	samples := make(map[string]float64)
	types := make(map[string]string)
	help := make(map[string]bool)
	for _, line := range lines {
		fields := strings.Fields(line)
		switch {
		case strings.HasPrefix(line, "# HELP "):
			help[fields[2]] = true
		case strings.HasPrefix(line, "# TYPE "):
			if len(fields) != 4 || !help[fields[2]] || types[fields[2]] != "" {
				t.Fatalf("invalid or duplicate TYPE line: %s", line)
			}
			types[fields[2]] = fields[3]
		default:
			matches := sampleRE.FindStringSubmatch(line)
			if matches == nil {
				t.Fatalf("invalid sample: %s", line)
			}
			key := matches[1]
			family, _, _ := strings.Cut(key, "{")
			if types[family] == "" {
				for _, suffix := range []string{"_bucket", "_count", "_sum"} {
					if base, ok := strings.CutSuffix(family, suffix); ok && types[base] == "histogram" {
						family = base
						break
					}
				}
			}
			number, err := strconv.ParseFloat(matches[2], 64)
			if _, duplicate := samples[key]; err != nil || duplicate || types[family] == "" {
				t.Fatalf("invalid value, duplicate sample or missing TYPE: %s", line)
			}
			samples[key] = number
		}
	}

	for name, want := range map[string]string{
		"ode_http_requests_total":             "counter",
		"ode_http_request_duration_seconds":   "histogram",
		"ode_dataset_version":                 "gauge",
		"ode_snapshot_reload_failures_total":  "counter",
		"ode_usage_stats_save_failures_total": "counter",
		"ode_usage_stats_load_failures_total": "counter",
		"ode_usage_stats_dropped_total":       "counter",
		"ode_readiness_probe_failures_total":  "counter",
		"ode_rate_limited_requests_total":     "counter",
		"go_goroutines":                       "gauge",
		"go_memstats_heap_inuse_bytes":        "gauge",
	} {
		if got := types[name]; got != want {
			t.Errorf("%s type = %q, want %q", name, got, want)
		}
	}
	for series, want := range map[string]float64{
		`ode_http_requests_total{route="/api/v1/dictionary/{word}",method="GET",status="200"}`: 1,
		`ode_http_requests_total{route="/api/v1/dictionary/{word}",method="GET",status="429"}`: 1,
		`ode_http_requests_total{route="unmatched",method="OTHER",status="405"}`:               2,
		"ode_dataset_version": 5, "ode_snapshot_reload_failures_total": 2,
		"ode_readiness_probe_failures_total": 2, "ode_rate_limited_requests_total": 1,
	} {
		if got := samples[series]; got != want {
			t.Errorf("%s = %g, want %g", series, got, want)
		}
	}
	for _, name := range []string{"go_goroutines", "go_memstats_heap_inuse_bytes"} {
		if got := samples[name]; got <= 0 {
			t.Errorf("%s = %g, want a positive runtime value", name, got)
		}
	}
	const family = "ode_http_request_duration_seconds"
	const route = `route="/api/v1/dictionary/{word}"`
	var previous float64
	for _, bound := range []string{"0.005", "0.01", "0.025", "0.05", "0.1", "0.25", "0.5", "1", "2.5", "5", "10", "+Inf"} {
		key := fmt.Sprintf(`%s_bucket{%s,le=%q}`, family, route, bound)
		count, ok := samples[key]
		if !ok || count < previous {
			t.Errorf("bucket %s = %g, present %t, previous %g", bound, count, ok, previous)
		}
		previous = count
	}
	if count := samples[family+"_count{"+route+"}"]; count != 2 || count != previous {
		t.Errorf("count = %g, +Inf = %g; want both 2", count, previous)
	}
}

func TestConcurrentMetricsScrapes(t *testing.T) {
	mux := handler.New(newMemStore(), memSnapProvider{}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	var requests sync.WaitGroup
	for range 10 {
		requests.Go(func() {
			get(mux, "/livez")
			if rec := get(mux, "/metrics"); rec.Code != http.StatusOK {
				t.Errorf("concurrent scrape status = %d", rec.Code)
			}
		})
	}
	requests.Wait()
	if body := get(mux, "/metrics").Body.String(); !strings.Contains(body, `ode_http_requests_total{route="/livez",method="GET",status="200"} 10`+"\n") {
		t.Error("final scrape is missing concurrent requests")
	}
}
