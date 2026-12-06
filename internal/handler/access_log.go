package handler

import (
	"context"
	"crypto/rand"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

const requestIDKey ctxKey = "ode_request_id"

func requestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey).(string)
	return id
}

func (a *API) assignRequestID(r *http.Request) string {
	if isTrustedProxy(peerIP(r.RemoteAddr), a.trustedProxies) {
		if values := r.Header.Values("X-Request-ID"); len(values) == 1 && validRequestID(values[0]) {
			return values[0]
		}
	}
	return rand.Text()
}

func validRequestID(id string) bool {
	if len(id) == 0 || len(id) > 64 {
		return false
	}
	for i := range len(id) {
		c := id[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_', c == '.':
		default:
			return false
		}
	}
	return true
}

type responseStats struct {
	http.ResponseWriter
	status int
	bytes  int
}

func (w *responseStats) WriteHeader(status int) {
	if w.status != 0 {
		return
	}
	w.ResponseWriter.WriteHeader(status)
	if status >= 200 {
		w.status = status
	}
}

func (w *responseStats) Write(body []byte) (int, error) {
	if w.status == 0 {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(body)
	w.bytes += n
	return n, err
}

func (a *API) observeRequest(mux *http.ServeMux, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		id := a.assignRequestID(r)
		clientIP := extractClientIP(r, a.trustedProxies)
		w.Header().Set("X-Request-ID", id)

		originalPath := r.URL.Path
		r = withPathExtension(r.WithContext(context.WithValue(r.Context(), requestIDKey, id)))
		stats := &responseStats{ResponseWriter: w}
		next.ServeHTTP(stats, r)
		status := stats.status
		if status == 0 {
			status = http.StatusOK
		}
		bodyBytes := stats.bytes
		if r.Method == http.MethodHead {
			bodyBytes = 0
		}

		pattern := r.Pattern
		if pattern == "" {
			// Middleware can finish a request before the mux sets its pattern.
			lookup := *r
			lookup.Method = http.MethodGet
			_, pattern = mux.Handler(&lookup)
		}
		route, ok := strings.CutPrefix(pattern, "GET ")
		if !ok {
			route = "unmatched" // ServeMux can return a raw redirect path as its pattern.
		}
		elapsed := time.Since(start)
		a.metrics.observe(route, r.Method, status, elapsed)
		slog.InfoContext(r.Context(), "HTTP request",
			"method", r.Method, "path", originalPath, "route", route, "status", status,
			"response_bytes", bodyBytes, "duration_ms", float64(elapsed)/float64(time.Millisecond),
			"request_id", id, "client_ip", clientIP)
	})
}
