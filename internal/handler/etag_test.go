package handler_test

import (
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

	for _, target := range []string{
		"/api/v1/daily", "/api/v1/daily/history", "/api/v1/meta",
		"/api/v1/dictionary/serendipity.svg", "/api/v1/words/serendipity",
		"/api/v1/words/random?seed=test", "/api/v1/quotes/random?seed=test",
	} {
		t.Run(target, func(t *testing.T) {
			first := get(mux, target)
			tag := first.Header().Get("ETag")
			if first.Code != http.StatusOK || !strings.HasPrefix(tag, `"`) || !strings.HasSuffix(tag, `"`) {
				t.Fatalf("GET = (%d, ETag %q), want 200 and strong ETag", first.Code, tag)
			}

			for _, tags := range [][]string{{tag}, {`"not,this"`, "W/" + tag}, {`"not,this", W/` + tag}, {"*"}} {
				req := httptest.NewRequest(http.MethodGet, target, nil)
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
