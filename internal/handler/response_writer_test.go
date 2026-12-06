package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

type informationalRecorder struct {
	*httptest.ResponseRecorder
	statuses []int
}

func (r *informationalRecorder) WriteHeader(status int) {
	r.statuses = append(r.statuses, status)
	// ResponseRecorder keeps only the first status, unlike a real HTTP writer.
	if status >= 200 {
		r.ResponseRecorder.WriteHeader(status)
	}
}

func TestResponseStatsWriteHeader(t *testing.T) {
	rec := &informationalRecorder{ResponseRecorder: httptest.NewRecorder()}
	stats := &responseStats{ResponseWriter: rec}

	stats.WriteHeader(http.StatusEarlyHints)
	stats.WriteHeader(http.StatusCreated)
	stats.WriteHeader(http.StatusBadRequest)
	const body = "created"
	if n, err := stats.Write([]byte(body)); err != nil || n != len(body) {
		t.Fatalf("Write(%q) = (%d, %v), want (%d, nil)", body, n, err, len(body))
	}

	if want := []int{http.StatusEarlyHints, http.StatusCreated}; !cmp.Equal(rec.statuses, want) {
		t.Errorf("WriteHeader calls = %v, want %v", rec.statuses, want)
	}
	if stats.status != http.StatusCreated || stats.bytes != len(body) {
		t.Errorf("responseStats after Write = (%d, %d), want (201, %d)", stats.status, stats.bytes, len(body))
	}
	if rec.Code != http.StatusCreated || rec.Body.String() != body {
		t.Errorf("response = (%d, %q), want (201, %q)", rec.Code, rec.Body.String(), body)
	}
}

func TestRenderResponseEncodingError(t *testing.T) {
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/meta", nil)
	req.Header.Set("If-None-Match", "*")
	rec := httptest.NewRecorder()
	rec.Header().Set("Cache-Control", "public, max-age=60")
	env := lexicon.Envelope{Data: make(chan struct{})}

	renderResponse(rec, req, formatter.FormatJSON, env, formatter.Options{})

	if rec.Code != http.StatusInternalServerError {
		t.Errorf("renderResponse with unencodable data = status %d, want 500", rec.Code)
	}
	for header, want := range map[string]string{
		"Cache-Control": "no-store",
		"Content-Type":  "application/problem+json; charset=utf-8",
		"ETag":          "",
	} {
		if got := rec.Header().Get(header); got != want {
			t.Errorf("renderResponse encoding error %s = %q, want %q", header, got, want)
		}
	}
	want := lexicon.ProblemDetails{
		Type: "about:blank", Title: "Response Encoding Error", Status: http.StatusInternalServerError,
		Detail: "An internal error occurred.",
	}
	var got lexicon.ProblemDetails
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("json.Unmarshal(%q) = %v, want nil", rec.Body.String(), err)
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("renderResponse problem mismatch (-want +got):\n%s", diff)
	}
}
