package handler_test

import (
	"encoding/json"
	"net/http/httptest"
	"net/netip"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
)

func TestRequestIDAndAccessLog(t *testing.T) {
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
		TrustedProxyPrefixes: []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")},
	}).Routes()
	logs := captureLogs(t)
	generated := regexp.MustCompile(`^[A-Z2-7]{26,64}$`)
	seenIDs := map[string]bool{}
	const forwardedID = "Gateway_123-abc.xyz"
	for _, tc := range []struct {
		name, method, path, route, peer, clientIP string
		ids                                       []string
		status                                    int
		trustID                                   bool
	}{
		{"valid proxy", "GET", "/api/v1/meta.yaml", "/api/v1/meta", "10.0.0.2", "203.0.113.7", []string{forwardedID}, 200, true},
		{"untrusted spoof", "GET", "/api/v1/dictionary/serendipity.svg", "/api/v1/dictionary/{word}", "192.0.2.1", "192.0.2.1", []string{forwardedID}, 200, false},
		{"invalid characters", "GET", "/missing", "unmatched", "10.0.0.2", "203.0.113.7", []string{"unsafe id"}, 404, false},
		{"duplicate", "POST", "/api/v1/words/random.json", "/api/v1/words/random", "10.0.0.2", "203.0.113.7", []string{"one", "two"}, 405, false},
		{"too long", "OPTIONS", "/api/v1/daily", "/api/v1/daily", "10.0.0.2", "203.0.113.7", []string{strings.Repeat("a", 65)}, 204, false},
		{"absent", "HEAD", "/api/v1/meta", "/api/v1/meta", "10.0.0.2", "203.0.113.7", nil, 200, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs.Reset()
			req := httptest.NewRequest(tc.method, tc.path, nil)
			req.RemoteAddr = tc.peer + ":1234"
			req.Header.Set("X-Forwarded-For", "203.0.113.7")
			for _, id := range tc.ids {
				req.Header.Add("X-Request-ID", id)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			id := rec.Header().Get("X-Request-ID")
			if tc.trustID {
				if id != forwardedID {
					t.Errorf("X-Request-ID = %q, want %q", id, forwardedID)
				}
			} else if !generated.MatchString(id) || seenIDs[id] {
				t.Errorf("X-Request-ID = %q, want fresh generated ID", id)
			}
			seenIDs[id] = true
			if rec.Code != tc.status {
				t.Errorf("status = %d, want %d", rec.Code, tc.status)
			}
			var entry struct {
				Message       string `json:"msg"`
				Method        string
				Path          string
				Route         string
				Status        int
				ResponseBytes int     `json:"response_bytes"`
				DurationMS    float64 `json:"duration_ms"`
				RequestID     string  `json:"request_id"`
				ClientIP      string  `json:"client_ip"`
			}
			output := logs.String()
			if err := json.Unmarshal([]byte(output), &entry); err != nil {
				t.Fatalf("want exactly one JSON access record: %v, got %s", err, output)
			}
			if entry.Message != "HTTP request" || entry.Method != tc.method || entry.Path != tc.path ||
				entry.Route != tc.route || entry.Status != tc.status || entry.ResponseBytes != rec.Body.Len() ||
				entry.DurationMS < 0 || entry.RequestID != id || entry.ClientIP != tc.clientIP {
				t.Errorf("unexpected access record: %+v", entry)
			}
		})
	}
}
