package handler_test

import (
	"net/http"
	"net/http/httptest"
	"slices"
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

			for _, tags := range [][]string{{tag}, {`"not,this"`, "W/" + tag}, {"*"}} {
				req := httptest.NewRequest(http.MethodGet, target, nil)
				for _, value := range tags {
					req.Header.Add("If-None-Match", value)
				}
				rec := httptest.NewRecorder()
				mux.ServeHTTP(rec, req)
				if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
					t.Errorf("If-None-Match %v: got %d, %d body bytes; want 304 and no body", tags, rec.Code, rec.Body.Len())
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
