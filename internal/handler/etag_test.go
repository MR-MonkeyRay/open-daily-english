package handler_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
)

func TestConditionalGET(t *testing.T) {
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()

	for _, tc := range []struct {
		target string
		weak   bool
	}{
		{"/api/v1/daily", true},
		{"/api/v1/daily.yaml", true},
		{"/api/v1/daily.xml", true},
		{"/api/v1/daily.svg", false},
		{"/api/v1/daily.md", false},
		{"/api/v1/daily/history", false},
		{"/api/v1/meta", false},
		{"/api/v1/dictionary/serendipity.svg", false},
		{"/api/v1/words/serendipity", false},
		{"/api/v1/words/random?seed=test", false},
		{"/api/v1/quotes/random?seed=test", false},
	} {
		t.Run(tc.target, func(t *testing.T) {
			first := get(mux, tc.target)
			tag := first.Header().Get("ETag")
			if first.Code != http.StatusOK || !strings.HasSuffix(tag, `"`) {
				t.Fatalf("GET = (%d, ETag %q), want 200 and ETag", first.Code, tag)
			}
			if tc.weak {
				if !strings.HasPrefix(tag, `W/"`) {
					t.Fatalf("GET = (%d, ETag %q), want weak ETag", first.Code, tag)
				}
			} else if !strings.HasPrefix(tag, `"`) {
				t.Fatalf("GET = (%d, ETag %q), want strong ETag", first.Code, tag)
			}

			strongForm := strings.TrimPrefix(tag, "W/")
			weakForm := "W/" + strongForm
			for _, tags := range [][]string{{tag}, {strongForm}, {`"not,this"`, weakForm}, {`"not,this", ` + weakForm}, {"*"}} {
				req := httptest.NewRequest(http.MethodGet, tc.target, nil)
				for _, value := range tags {
					req.Header.Add("If-None-Match", value)
				}
				rec := httptest.NewRecorder()
				mux.ServeHTTP(rec, req)
				if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
					t.Errorf("If-None-Match %v: got %d, %d body bytes; want 304 and no body", tags, rec.Code, rec.Body.Len())
				}
				if got := rec.Header().Get("Content-Type"); got != "" {
					t.Errorf("304 Content-Type = %q, want empty", got)
				}
				for _, header := range []string{"ETag", "Cache-Control", "Vary"} {
					if got, want := rec.Header().Values(header), first.Header().Values(header); !slices.Equal(got, want) {
						t.Errorf("304 %s = %v, want %v", header, got, want)
					}
				}
			}
		})
	}

	target := "/api/v1/dictionary/serendipity"
	first := get(mux, target)
	req := httptest.NewRequest(http.MethodGet, target, nil)
	req.Header.Set("Accept", "application/yaml")
	req.Header.Set("If-None-Match", first.Header().Get("ETag"))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("ETag") == first.Header().Get("ETag") {
		t.Errorf("conditional request with a different representation = (%d, %q)", rec.Code, rec.Header().Get("ETag"))
	}

	head := httptest.NewRecorder()
	mux.ServeHTTP(head, httptest.NewRequest(http.MethodHead, target, nil))
	if head.Code != http.StatusOK || head.Body.Len() != 0 || head.Header().Get("ETag") != first.Header().Get("ETag") {
		t.Errorf("HEAD = (%d, %d bytes, %q)", head.Code, head.Body.Len(), head.Header().Get("ETag"))
	}
	if got, want := head.Header().Get("Content-Length"), strconv.Itoa(first.Body.Len()); got != want {
		t.Errorf("HEAD Content-Length = %q, want %q", got, want)
	}

	for _, tc := range []struct {
		target string
		status int
	}{
		{"/api/v1/words/random", http.StatusOK},
		{"/api/v1/quotes/random", http.StatusOK},
		{"/api/v1/dictionary/missing", http.StatusNotFound},
		{"/api/v1/meta?unknown=1", http.StatusBadRequest},
		{"/livez", http.StatusOK},
		{"/readyz", http.StatusOK},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.target, nil)
		req.Header.Set("If-None-Match", "*")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.status || rec.Header().Get("ETag") != "" {
			t.Errorf("%s = (%d, %q), want (%d, no ETag)", tc.target, rec.Code, rec.Header().Get("ETag"), tc.status)
		}
	}
}

func TestConditionalGETIgnoresMalformedETags(t *testing.T) {
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
	const path = "/api/v1/meta"
	initial := get(mux, path)
	tag := initial.Header().Get("ETag")
	if initial.Code != http.StatusOK || tag == "" {
		t.Fatalf("GET %s = (%d, ETag %q), want 200 and an ETag", path, initial.Code, tag)
	}

	for _, tc := range []struct{ name, value string }{
		{"missing opening quote", "W/" + strings.TrimPrefix(tag, `"`)},
		{"missing closing quote", strings.TrimSuffix(tag, `"`)},
		{"invalid suffix", tag + "unexpected"},
		{"valid but unmatched", `W/"a,b", "other"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
			req.Header.Set("If-None-Match", tc.value)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Errorf("GET %s with If-None-Match %q = %d, want 200", path, tc.value, rec.Code)
			}
			if got, want := rec.Body.String(), initial.Body.String(); got != want {
				t.Errorf("GET %s with If-None-Match %q = %s, want %s", path, tc.value, got, want)
			}
			for _, header := range []string{"ETag", "Cache-Control", "Vary", "Content-Type"} {
				if got, want := rec.Header().Values(header), initial.Header().Values(header); !slices.Equal(got, want) {
					t.Errorf("GET %s with If-None-Match %q %s = %v, want %v", path, tc.value, header, got, want)
				}
			}
		})
	}
}

func TestDailyETagStableAcrossSeconds(t *testing.T) {
	store := newMemStore()
	snap := memSnapProvider{snap: buildMemSnapshot()}
	muxT0 := handler.New(store, snap, fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}, handler.Options{}).Routes()
	muxT5 := handler.New(store, snap, fakeClock{now: time.Date(2026, 11, 29, 12, 0, 5, 0, time.UTC), tz: "UTC"}, handler.Options{}).Routes()
	muxNextDay := handler.New(store, snap, fakeClock{now: time.Date(2026, 11, 30, 0, 0, 1, 0, time.UTC), tz: "UTC"}, handler.Options{}).Routes()

	for _, tc := range []struct {
		target string
		weak   bool
	}{
		{"/api/v1/daily", true},
		{"/api/v1/daily.yaml", true},
		{"/api/v1/daily.xml", true},
		{"/api/v1/daily.svg", false},
		{"/api/v1/daily.md", false},
	} {
		t.Run(tc.target, func(t *testing.T) {
			first := get(muxT0, tc.target)
			tag := first.Header().Get("ETag")
			if first.Code != http.StatusOK || tag == "" {
				t.Fatalf("GET %s = (%d, ETag %q), want 200 and ETag", tc.target, first.Code, tag)
			}
			if gotWeak := strings.HasPrefix(tag, `W/"`); gotWeak != tc.weak {
				t.Fatalf("GET %s ETag %q weak=%v, want %v", tc.target, tag, gotWeak, tc.weak)
			}

			reqSameDay := httptest.NewRequest(http.MethodGet, tc.target, nil)
			reqSameDay.Header.Set("If-None-Match", tag)
			recSameDay := httptest.NewRecorder()
			muxT5.ServeHTTP(recSameDay, reqSameDay)
			if recSameDay.Code != http.StatusNotModified {
				t.Fatalf("same-day +5s conditional GET %s = %d, want 304", tc.target, recSameDay.Code)
			}
			if got := recSameDay.Header().Get("ETag"); got != tag {
				t.Errorf("same-day +5s ETag = %q, want %q", got, tag)
			}

			reqNextDay := httptest.NewRequest(http.MethodGet, tc.target, nil)
			reqNextDay.Header.Set("If-None-Match", tag)
			recNextDay := httptest.NewRecorder()
			muxNextDay.ServeHTTP(recNextDay, reqNextDay)
			if recNextDay.Code != http.StatusOK {
				t.Fatalf("next-day conditional GET %s = %d, want 200", tc.target, recNextDay.Code)
			}
			if got := recNextDay.Header().Get("ETag"); got == tag {
				t.Errorf("next-day ETag %q did not change after midnight", got)
			}
		})
	}
}

func TestDailyNextRolloverAt(t *testing.T) {
	shLoc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("time.LoadLocation(Asia/Shanghai): %v", err)
	}

	for _, tc := range []struct {
		name string
		clk  fakeClock
		want string
	}{
		{
			name: "utc",
			clk:  fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"},
			want: "2026-11-30T00:00:00Z",
		},
		{
			name: "shanghai",
			clk:  fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, shLoc), tz: "Asia/Shanghai"},
			want: "2026-11-30T00:00:00+08:00",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, tc.clk, handler.Options{}).Routes()
			rec := get(mux, "/api/v1/daily")
			if rec.Code != http.StatusOK {
				t.Fatalf("GET /api/v1/daily = %d, want 200", rec.Code)
			}
			var payload struct {
				Meta struct {
					NextRolloverInSec int    `json:"next_rollover_in_sec"`
					NextRolloverAt    string `json:"next_rollover_at"`
				} `json:"meta"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatalf("decode json: %v", err)
			}
			if payload.Meta.NextRolloverAt != tc.want {
				t.Errorf("meta.next_rollover_at = %q, want %q", payload.Meta.NextRolloverAt, tc.want)
			}
			if payload.Meta.NextRolloverInSec <= 0 {
				t.Errorf("meta.next_rollover_in_sec = %d, want > 0", payload.Meta.NextRolloverInSec)
			}
		})
	}
}
