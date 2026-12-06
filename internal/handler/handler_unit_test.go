package handler_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

type memStore struct {
	ping       func(context.Context) error
	dailyErr   error
	dailyCalls atomic.Int32
	histErr    error
	// calendarDays holds the persisted editions, oldest first.
	calendarDays []lexicon.CalendarDay
	calendarErr  error
	calendarArgs []string // fromDate, toDate, maxDate of the last call.
	wordsErr     error
	quotesErr    error
	lookupErr    error
	words        map[uint32]lexicon.Word
	quotes       map[uint32]lexicon.Quote
}

func newMemStore() *memStore {
	w1 := lexicon.Word{
		ID:       1,
		Word:     "serendipity",
		IPA:      &lexicon.IPA{UK: "/ˌser.ənˈdɪp.ə.ti/", US: "/ˌser.ənˈdɪp.ə.t̬i/"},
		CEFR:     "C1",
		Collins:  3,
		Oxford:   true,
		Tags:     []string{"ielts"},
		Senses:   []lexicon.Sense{{POS: "n", ZH: "机缘巧合", EN: "happy chance"}},
		Examples: []lexicon.Example{{EN: "Pure serendipity.", ZH: "纯属巧合。", Source: "tatoeba", Attribution: "CC BY", License: "CC-BY-2.0-FR"}},
	}
	q1 := lexicon.Quote{
		ID: 10, EN: "Fortune favors the bold.", ZH: "天道酬勇。",
		Author: "Virgil", Category: "wisdom", Source: "wikiquote", Attribution: "CC BY-SA", License: "CC-BY-SA-4.0",
	}
	return &memStore{
		words:  map[uint32]lexicon.Word{1: w1},
		quotes: map[uint32]lexicon.Quote{10: q1},
	}
}

func (m *memStore) Ping(ctx context.Context) error {
	if m.ping != nil {
		return m.ping(ctx)
	}
	return nil
}

func (m *memStore) ResolveDailyEdition(
	_ context.Context,
	targetDate, _, serverTZ, _ string,
	_ *sampler.Snapshot,
	includeExamples bool,
) (lexicon.DailyResolution, error) {
	m.dailyCalls.Add(1)
	if m.dailyErr != nil {
		return lexicon.DailyResolution{}, m.dailyErr
	}
	w := m.words[1]
	if !includeExamples {
		w.Examples = nil
	}
	result := lexicon.DailyResolution{
		Edition:   lexicon.DailyEdition{Date: targetDate, ServerTZ: serverTZ, Word: w, Quote: m.quotes[10]},
		Persisted: true,
	}
	switch {
	case targetDate < "2026-10-01":
		result.Persisted = false
	case targetDate < "2026-11-01":
		result.FallbackFrom = targetDate
		result.Edition.Date = "2026-10-01"
	}
	return result, nil
}

func (m *memStore) FetchDailyHistory(_ context.Context, beforeDate string, _ int) ([]lexicon.DailyEdition, error) {
	if m.histErr != nil {
		return nil, m.histErr
	}
	return []lexicon.DailyEdition{{
		Date:     beforeDate,
		ServerTZ: "Asia/Shanghai",
		Word:     m.words[1],
		Quote:    m.quotes[10],
	}}, nil
}

func (m *memStore) FetchDailyCalendar(_ context.Context, fromDate, toDate, maxDate string) (lexicon.DailyCalendar, error) {
	m.calendarArgs = []string{fromDate, toDate, maxDate}
	if m.calendarErr != nil {
		return lexicon.DailyCalendar{}, m.calendarErr
	}
	cal := lexicon.DailyCalendar{Days: []lexicon.CalendarDay{}}
	for _, d := range m.calendarDays {
		if d.Date > maxDate {
			continue
		}
		if cal.FirstDate == "" {
			cal.FirstDate = d.Date
		}
		cal.LastDate = d.Date
		if d.Date >= fromDate && d.Date <= toDate {
			cal.Days = append(cal.Days, d)
		}
	}
	return cal, nil
}

func (m *memStore) FetchWordsByIDs(_ context.Context, ids []uint32, includeExamples bool) ([]lexicon.Word, error) {
	if m.wordsErr != nil {
		return nil, m.wordsErr
	}
	out := make([]lexicon.Word, 0, len(ids))
	for _, id := range ids {
		if w, ok := m.words[id]; ok {
			if !includeExamples {
				w.Examples = nil
			}
			out = append(out, w)
		}
	}
	return out, nil
}

func (m *memStore) FetchQuotesByIDs(_ context.Context, ids []uint32) ([]lexicon.Quote, error) {
	if m.quotesErr != nil {
		return nil, m.quotesErr
	}
	out := make([]lexicon.Quote, 0, len(ids))
	for _, id := range ids {
		if q, ok := m.quotes[id]; ok {
			out = append(out, q)
		}
	}
	return out, nil
}

func (m *memStore) FetchWordByHeadword(_ context.Context, hw string, includeExamples bool) (*lexicon.Word, error) {
	if m.lookupErr != nil {
		return nil, m.lookupErr
	}
	for _, w := range m.words {
		if strings.EqualFold(hw, w.Word) {
			if !includeExamples {
				w.Examples = nil
			}
			return &w, nil
		}
	}
	return nil, nil
}

func (m *memStore) SearchWords(_ context.Context, query string, limit int) ([]lexicon.Word, error) {
	if m.lookupErr != nil {
		return nil, m.lookupErr
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if len(q) < 3 {
		return []lexicon.Word{}, nil
	}
	var prefix, substr []lexicon.Word
	for _, w := range m.words {
		lw := strings.ToLower(w.Word)
		if strings.HasPrefix(lw, q) {
			prefix = append(prefix, w)
		} else if strings.Contains(lw, q) {
			substr = append(substr, w)
		}
	}
	out := append(prefix, substr...)
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

type memSnapProvider struct {
	snap           *sampler.Snapshot
	reloadFailures uint64
}

func (p memSnapProvider) Snapshot() *sampler.Snapshot { return p.snap }

func (p memSnapProvider) SnapshotReloadFailures() uint64 { return p.reloadFailures }

func buildMemSnapshot() *sampler.Snapshot {
	return sampler.NewSnapshot(
		5, 1, 1, 1, "2026-11-29T00:00:00Z",
		[]sampler.WordEntry{{ID: 1, WordLen: 11, Collins: 3, CEFR: "C1", POSMask: 1, Tags: []string{"ielts"}, DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 10, Category: "wisdom", CharLen: 24}},
	)
}

func TestRandomWordsPool(t *testing.T) {
	st := newMemStore()
	st.words[2] = lexicon.Word{ID: 2, Word: "hobbledehoy", CEFR: "C2"}
	snap := sampler.NewSnapshot(1, 2, 0, 0, "", []sampler.WordEntry{
		{ID: 1, CEFR: "C1", DailyEligible: true},
		{ID: 2, CEFR: "C2"},
	}, nil)
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	router := handler.New(st, memSnapProvider{snap: snap}, clk, handler.Options{}).Routes()
	for _, tc := range []struct {
		query string
		ids   []uint32
	}{
		{"", []uint32{1}},
		{"&pool=core", []uint32{1}},
		{"&pool=all", []uint32{1, 2}},
		{"&cefr=C2", nil},
		{"&pool=all&cefr=C2", []uint32{2}},
		{"&pool=other", nil},
		{"&pool=", nil},
		{"&pool=core&pool=all", nil},
	} {
		t.Run(tc.query, func(t *testing.T) {
			path := "/api/v1/words/random?count=50&seed=test" + tc.query
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
			switch tc.query {
			case "&pool=other", "&pool=", "&pool=core&pool=all":
				var problem lexicon.ProblemDetails
				if err := json.Unmarshal(rec.Body.Bytes(), &problem); err != nil || rec.Code != http.StatusBadRequest ||
					problem.Title != "Invalid Pool Parameter" || problem.Type != "about:blank" {
					t.Fatalf("GET %s = (%d, %s), want 400 pool problem", path, rec.Code, rec.Body)
				}
			default:
				var response struct{ Data []lexicon.Word }
				if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil || rec.Code != http.StatusOK || response.Data == nil {
					t.Fatalf("GET %s = (%d, %s), want 200 with a word array", path, rec.Code, rec.Body)
				}
				ids := make([]uint32, 0, len(response.Data))
				for _, word := range response.Data {
					ids = append(ids, word.ID)
				}
				slices.Sort(ids)
				if !slices.Equal(ids, tc.ids) {
					t.Errorf("GET %s IDs = %v, want %v", path, ids, tc.ids)
				}
			}
		})
	}
}

func TestHandlerUnitRoutesValidationAndMiddlewares(t *testing.T) {
	shLoc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("LoadLocation failed: %v", err)
	}
	clk := fakeClock{
		now: time.Date(2026, 11, 29, 12, 0, 0, 0, shLoc),
		tz:  "Asia/Shanghai",
	}
	st := newMemStore()
	snap := buildMemSnapshot()
	api := handler.New(st, memSnapProvider{snap: snap}, clk, handler.Options{
		Salt:             "unit-salt",
		CORSAllowOrigin:  "https://example.org",
		RateLimitEnabled: false,
	})
	mux := api.Routes()

	t.Run("cors_preflight_and_method_not_allowed", func(t *testing.T) {
		optReq := httptest.NewRequest(http.MethodOptions, "/api/v1/daily", nil)
		optRec := httptest.NewRecorder()
		mux.ServeHTTP(optRec, optReq)
		if optRec.Code != http.StatusNoContent {
			t.Errorf("OPTIONS status = %d, want 204", optRec.Code)
		}
		if got := optRec.Header().Get("Access-Control-Allow-Origin"); got != "https://example.org" {
			t.Errorf("CORS origin = %q, want https://example.org", got)
		}

		postReq := httptest.NewRequest(http.MethodPost, "/api/v1/daily", nil)
		postRec := httptest.NewRecorder()
		mux.ServeHTTP(postRec, postReq)
		if postRec.Code != http.StatusMethodNotAllowed {
			t.Errorf("POST status = %d, want 405", postRec.Code)
		}
		if got := postRec.Header().Get("Allow"); got != "GET, HEAD, OPTIONS" {
			t.Errorf("POST Allow = %q, want %q", got, "GET, HEAD, OPTIONS")
		}
	})

	t.Run("healthz_healthy", func(t *testing.T) {
		checkHealthy(t, get(mux, "/healthz"))
	})

	t.Run("snapshot_nil_returns_503", func(t *testing.T) {
		unready := handler.New(st, memSnapProvider{snap: nil}, clk, handler.Options{}).Routes()
		for _, tc := range []struct{ path, detail string }{
			{"/api/v1/meta", "lexical snapshot is not initialized"},
			{"/api/v1/daily", "dataset snapshot not initialized"},
			{"/api/v1/daily/history", "dataset snapshot unavailable"},
			{"/api/v1/words/random", "dataset snapshot unavailable"},
			{"/api/v1/quotes/random", "dataset snapshot unavailable"},
		} {
			t.Run(tc.path, func(t *testing.T) {
				checkProblem(t, get(unready, tc.path), http.StatusServiceUnavailable, "Snapshot Not Ready", tc.detail)
			})
		}
	})

	t.Run("client_error_details_unchanged", func(t *testing.T) {
		checkProblem(t, get(mux, "/api/v1/daily?date=29-11-2026"), http.StatusBadRequest,
			"Invalid Date Format", "date parameter must follow YYYY-MM-DD")
		checkProblem(t, get(mux, "/api/v1/words/unknownword"), http.StatusNotFound,
			"Word Not Found", `no entry matched "unknownword"`)
	})

	badQueries := []struct {
		name       string
		target     string
		accept     string
		wantStatus int
	}{
		{name: "meta_unknown_param", target: "/api/v1/meta?foo=1", wantStatus: http.StatusBadRequest},
		{name: "daily_bad_date_format", target: "/api/v1/daily?date=29-11-2026", wantStatus: http.StatusBadRequest},
		{name: "daily_future_date", target: "/api/v1/daily?date=2026-11-30", wantStatus: http.StatusBadRequest},
		{name: "daily_bad_ipa_variant", target: "/api/v1/daily?ipa_variant=au", wantStatus: http.StatusBadRequest},
		{name: "daily_bad_examples_bool", target: "/api/v1/daily?examples=maybe", wantStatus: http.StatusBadRequest},
		{name: "daily_bad_include_field", target: "/api/v1/daily?include=audio", wantStatus: http.StatusBadRequest},
		{name: "daily_not_acceptable", target: "/api/v1/daily", accept: "image/png", wantStatus: http.StatusNotAcceptable},
		{name: "history_invalid_days", target: "/api/v1/daily/history?days=99", wantStatus: http.StatusBadRequest},
		{name: "history_future_before", target: "/api/v1/daily/history?before=2027-01-01", wantStatus: http.StatusBadRequest},
		{name: "words_bad_count", target: "/api/v1/words/random?count=0", wantStatus: http.StatusBadRequest},
		{name: "words_bad_diff", target: "/api/v1/words/random?diff=9", wantStatus: http.StatusBadRequest},
		{name: "words_min_gt_max_len", target: "/api/v1/words/random?min_len=10&max_len=4", wantStatus: http.StatusBadRequest},
		{name: "words_bad_pos", target: "/api/v1/words/random?pos=verb", wantStatus: http.StatusBadRequest},
		{name: "words_bad_cefr", target: "/api/v1/words/random?cefr=D1", wantStatus: http.StatusBadRequest},
		{name: "quotes_bad_count", target: "/api/v1/quotes/random?count=99", wantStatus: http.StatusBadRequest},
		{name: "quotes_min_gt_max_len", target: "/api/v1/quotes/random?min_len=100&max_len=20", wantStatus: http.StatusBadRequest},
		{name: "lookup_missing_word", target: "/api/v1/words/unknownword", wantStatus: http.StatusNotFound},
		{name: "removed_tags_alias_404", target: "/api/v1/tags", wantStatus: http.StatusNotFound},
		{name: "removed_random_alias_404", target: "/api/v1/random", wantStatus: http.StatusNotFound},
	}

	for _, tc := range badQueries {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.target, nil)
			if tc.accept != "" {
				req.Header.Set("Accept", tc.accept)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != tc.wantStatus {
				t.Errorf("GET %s status = %d, want %d", tc.target, rec.Code, tc.wantStatus)
			}
		})
	}

	t.Run("extension_routing_seeded_cache_and_explicit_examples_with_include", func(t *testing.T) {
		// ?include=ipa&examples=true must preserve examples alongside IPA!
		req := httptest.NewRequest(http.MethodGet, "/api/v1/daily?date=2026-10-15&include=ipa&examples=true", nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET historical daily status = %d, want 200", rec.Code)
		}
		var env struct {
			Data lexicon.DailyEdition `json:"data"`
			Meta lexicon.ResponseMeta `json:"meta"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
			t.Fatalf("json.Unmarshal failed: %v", err)
		}
		if env.Data.Word.IPA == nil || len(env.Data.Word.Examples) != 1 || env.Data.Word.Senses != nil {
			t.Errorf("unexpected projection result: %+v", env.Data.Word)
		}
		if env.Meta.FallbackFromDate != "2026-10-15" {
			t.Errorf("Meta.FallbackFromDate = %q, want 2026-10-15", env.Meta.FallbackFromDate)
		}

		// Extension suffix routing (.yaml) and seeded Cache-Control on quotes/words.
		qRec := httptest.NewRecorder()
		mux.ServeHTTP(qRec, httptest.NewRequest(http.MethodGet, "/api/v1/quotes/random.yaml?seed=s1&category=wisdom", nil))
		if qRec.Code != http.StatusOK || !strings.Contains(qRec.Header().Get("Content-Type"), "application/yaml") {
			t.Errorf("GET /api/v1/quotes/random.yaml = (%d, %q)", qRec.Code, qRec.Header().Get("Content-Type"))
		}
		if qRec.Header().Get("Cache-Control") != "public, max-age=86400" {
			t.Errorf("seeded quote Cache-Control = %q, want public, max-age=86400", qRec.Header().Get("Cache-Control"))
		}

		hRec := httptest.NewRecorder()
		mux.ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/api/v1/daily/history?days=3", nil))
		if hRec.Code != http.StatusOK {
			t.Errorf("GET /api/v1/daily/history status = %d, want 200", hRec.Code)
		}

		wRec := httptest.NewRecorder()
		mux.ServeHTTP(wRec, httptest.NewRequest(http.MethodGet, "/api/v1/words/serendipity.svg?theme=dark", nil))
		if wRec.Code != http.StatusOK || !strings.Contains(wRec.Body.String(), "<svg") {
			t.Errorf("GET /api/v1/words/serendipity.svg failed: %d", wRec.Code)
		}
	})
}

func TestRateLimitMiddlewareUsesTrustedClientIPs(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		clk := fakeClock{now: time.Now(), tz: "Asia/Shanghai"}
		mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			TrustedProxyPrefixes: []netip.Prefix{netip.MustParsePrefix("10.0.0.0/24")},
			RateLimitEnabled:     true,
			RateLimitRPS:         1,
			RateLimitBurst:       1,
		}).Routes()
		request := func(path, peer, xff, realIP string) *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.RemoteAddr = peer
			req.Header.Set("X-Forwarded-For", xff)
			req.Header.Set("X-Real-IP", realIP)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			return rec
		}
		const meta = "/api/v1/meta"

		// Changing the peer's source port or the supplied headers cannot change its bucket.
		if rec := request(meta, "198.51.100.1:1234", "203.0.113.1", "203.0.113.2"); rec.Code != http.StatusOK {
			t.Fatalf("first direct request status = %d, want 200", rec.Code)
		}
		rec := request(meta, "198.51.100.1:1235", "203.0.113.3", "203.0.113.4")
		checkRateLimitProblem(t, rec)
		health := request("/healthz", "198.51.100.1:1235", "", "")
		checkHealthy(t, health)
		if got := health.Header().Get("RateLimit-Limit"); got != "" {
			t.Errorf("/healthz RateLimit-Limit = %q, want empty", got)
		}

		// Two clients behind the same trusted proxy have separate buckets.
		if rec := request(meta, "10.0.0.1:1234", "203.0.113.1", "203.0.113.2"); rec.Code != http.StatusOK {
			t.Fatalf("first forwarded request status = %d, want 200", rec.Code)
		}
		if rec := request(meta, "10.0.0.1:1234", "203.0.113.2", "203.0.113.2"); rec.Code != http.StatusOK {
			t.Fatalf("different forwarded client status = %d, want 200", rec.Code)
		}
		checkRateLimitProblem(t, request(meta, "10.0.0.1:1234", "203.0.113.3, 203.0.113.1", "203.0.113.4"))
	})
}

func TestRateLimitMiddlewareRejectsNewClientsAtCapacity(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		clk := fakeClock{now: time.Now(), tz: "Asia/Shanghai"}
		mux := handler.New(newMemStore(), memSnapProvider{}, clk, handler.Options{
			RateLimitEnabled: true,
			RateLimitRPS:     1,
			RateLimitBurst:   1,
		}).Routes()
		request := func(i int) *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodGet, "/missing", nil)
			req.RemoteAddr = fmt.Sprintf("[2001:db8::%x]:1234", i)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			return rec
		}
		for i := range 8192 {
			if rec := request(i); rec.Code != http.StatusNotFound {
				t.Fatalf("request %d status = %d, want 404 (passed the limiter)", i, rec.Code)
			}
		}
		checkRateLimitProblem(t, request(8192))
		checkRateLimitProblem(t, request(0))
	})
}

func checkRateLimitProblem(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	checkProblem(t, rec, http.StatusTooManyRequests, "Too Many Requests", "rate limit exceeded; respect Retry-After")
	for name, want := range map[string]string{
		"RateLimit-Limit": "1", "RateLimit-Remaining": "0", "RateLimit-Reset": "1", "Retry-After": "1",
	} {
		if got := rec.Header().Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

func TestDatabaseErrorsAreLoggedAndSanitized(t *testing.T) {
	cause := errors.New("db-b1.internal: SELECT from private_editions failed")
	err := fmt.Errorf("database operation: %w", cause)
	st := newMemStore()
	st.ping = func(context.Context) error { return err }
	st.dailyErr, st.histErr, st.wordsErr, st.quotesErr, st.lookupErr = err, err, err, err, err
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
	logs := captureLogs(t)

	for _, tc := range []struct {
		path, operation, title string
		status                 int
	}{
		{"/api/v1/daily", "daily resolve", "Daily Resolution Error", http.StatusInternalServerError},
		{"/api/v1/daily/history?before=2026-11-28", "daily history query", "History Query Error", http.StatusInternalServerError},
		{"/api/v1/words/random", "random words query", "Word Query Error", http.StatusInternalServerError},
		{"/api/v1/quotes/random", "random quotes query", "Quote Query Error", http.StatusInternalServerError},
		{"/api/v1/words/serendipity", "word lookup", "Lookup Error", http.StatusInternalServerError},
		{"/healthz", "database readiness probe", "Database Unavailable", http.StatusServiceUnavailable},
	} {
		t.Run(tc.path, func(t *testing.T) {
			logs.Reset()
			rec := get(mux, tc.path)
			detail := "An internal error occurred."
			if tc.status == http.StatusServiceUnavailable {
				detail = "The service is temporarily unavailable."
			}
			checkProblem(t, rec, tc.status, tc.title, detail)
			if strings.Contains(rec.Body.String(), cause.Error()) {
				t.Errorf("database error leaked in %s", rec.Body.String())
			}
			var record struct {
				Operation string
				Status    int
				RequestID string `json:"request_id"`
				Error     string
			}
			if decodeErr := json.NewDecoder(strings.NewReader(logs.String())).Decode(&record); decodeErr != nil ||
				record.Operation != tc.operation || record.Status != tc.status || record.Error != err.Error() ||
				record.RequestID == "" || record.RequestID != rec.Header().Get("X-Request-ID") {
				t.Errorf("error record = %+v (%v), logs = %s", record, decodeErr, logs)
			}
		})
	}
}

func TestDailyHistoryWarmupErrorIsLogged(t *testing.T) {
	st := newMemStore()
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
	want := get(mux, "/api/v1/daily/history")

	logs := captureLogs(t)
	st.dailyErr = errors.New("daily materialization denied")
	got := get(mux, "/api/v1/daily/history")
	if got.Code != http.StatusOK || got.Body.String() != want.Body.String() {
		t.Errorf("history after failed warm-up = %d %s, want 200 %s", got.Code, got.Body, want.Body)
	}
	if !strings.Contains(logs.String(), `"error":"daily materialization denied"`) {
		t.Errorf("failed warm-up log = %q", logs.String())
	}
}

func TestHealthzSharesProbeAndCachesFailureAndRecovery(t *testing.T) {
	logs := captureLogs(t)
	synctest.Test(t, func(t *testing.T) {
		err := errors.New("readiness regression: DB unavailable")
		clk := &fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "Asia/Shanghai"}
		st := newMemStore()
		release := make(chan struct{})
		var pings atomic.Int32
		st.ping = func(context.Context) error {
			pings.Add(1)
			<-release
			return err
		}
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
		results := make(chan *httptest.ResponseRecorder, 8)
		for range cap(results) {
			go func() { results <- get(mux, "/healthz") }()
		}
		synctest.Wait()
		beforeRelease := pings.Load()
		close(release)
		for range cap(results) {
			checkProblem(t, <-results, http.StatusServiceUnavailable,
				"Database Unavailable", "The service is temporarily unavailable.")
		}
		if got := pings.Load(); beforeRelease != 1 || got != 1 {
			t.Fatalf("concurrent requests triggered %d probes before release and %d total, want 1", beforeRelease, got)
		}

		st.ping = func(context.Context) error {
			pings.Add(1)
			return nil
		}
		clk.now = clk.now.Add(time.Second - time.Nanosecond)
		checkProblem(t, get(mux, "/healthz"), http.StatusServiceUnavailable,
			"Database Unavailable", "The service is temporarily unavailable.")
		if got := pings.Load(); got != 1 || strings.Count(logs.String(), err.Error()) != 1 {
			t.Errorf("cached failure: probes = %d, log = %q; want one probe and one failure log", got, logs.String())
		}

		clk.now = clk.now.Add(time.Nanosecond)
		checkHealthy(t, get(mux, "/healthz"))
		checkHealthy(t, get(mux, "/healthz"))
		if got := pings.Load(); got != 2 {
			t.Errorf("recovery with cached success: probes = %d, want 2", got)
		}
	})
}

func TestHealthzProbeTimeoutAndCallerCancellation(t *testing.T) {
	logs := captureLogs(t)
	synctest.Test(t, func(t *testing.T) {
		clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "Asia/Shanghai"}
		st := newMemStore()
		st.ping = func(ctx context.Context) error {
			if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) != 2*time.Second {
				t.Errorf("probe deadline = %v, want 2 seconds from start", deadline)
				return errors.New("incorrect probe deadline")
			}
			<-ctx.Done()
			return ctx.Err()
		}
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
		req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
		ctx, cancel := context.WithCancel(req.Context())
		defer cancel()
		firstDone := make(chan struct{})
		go func() {
			defer close(firstDone)
			mux.ServeHTTP(httptest.NewRecorder(), req.WithContext(ctx))
		}()

		synctest.Wait()
		cancel()
		synctest.Wait()
		select {
		case <-firstDone:
		default:
			t.Error("canceled caller is still waiting for the probe")
		}
		if strings.Contains(logs.String(), "API operation failed") {
			t.Errorf("caller cancellation affected shared probe: %s", logs)
		}
		start := time.Now()
		checkProblem(t, get(mux, "/healthz"), http.StatusServiceUnavailable,
			"Database Unavailable", "The service is temporarily unavailable.")
		if elapsed := time.Since(start); elapsed != 2*time.Second {
			t.Errorf("probe finished after %v, want 2 seconds", elapsed)
		}
		if got := logs.String(); !strings.Contains(got, context.DeadlineExceeded.Error()) {
			t.Errorf("timeout log = %q", got)
		}
	})
}

// logBuffer collects log output. Its mutex orders the test's reads against
// writes from background goroutines, such as the shared readiness probe, so
// the race detector sees a happens-before edge between them.
type logBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *logBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *logBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *logBuffer) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Reset()
}

func captureLogs(t *testing.T) *logBuffer {
	t.Helper()
	buf := &logBuffer{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return buf
}

func get(mux http.Handler, path string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec
}

func checkProblem(t *testing.T, rec *httptest.ResponseRecorder, status int, title, detail string) {
	t.Helper()
	if rec.Code != status || rec.Header().Get("Content-Type") != "application/problem+json; charset=utf-8" ||
		rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("response = %d, %v, want status %d, problem+json and no-store", rec.Code, rec.Header(), status)
	}
	want := lexicon.ProblemDetails{
		Type: "about:blank", Title: title, Status: status, Detail: detail,
	}
	var got lexicon.ProblemDetails
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got != want {
		t.Errorf("problem = %s, %v; want %+v", rec.Body, err, want)
	}
}

func checkHealthy(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/json; charset=utf-8" ||
		rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("healthy response = %d, %v; want 200, JSON and no-store", rec.Code, rec.Header())
	}
	want := fmt.Sprintf(`{"status":"ok","version":%q,"dataset_version":5,"server_timezone":"Asia/Shanghai"}`+"\n", version.Current().Version)
	if rec.Body.String() != want {
		t.Errorf("healthy JSON = %s, want %s", rec.Body, want)
	}
}

func TestDictionaryAndLegacyRoutes(t *testing.T) {
	st := newMemStore()
	st.words[2] = lexicon.Word{ID: 2, Word: "random"}
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	for _, tc := range []struct{ target, contentType, want string }{
		{"/api/v1/dictionary/random", "application/json", `"word": "random"`},
		{"/api/v1/dictionary/random.json", "application/json", `"word": "random"`},
		{"/api/v1/dictionary/random.svg", "image/svg+xml", "random"},
		{"/api/v1/dictionary/random.md", "text/markdown", "**random**"},
		{"/api/v1/dictionary/random.txt", "text/plain", "random"},
		{"/api/v1/dictionary/random.xml", "application/xml", "<word>random</word>"},
		{"/api/v1/dictionary/random.yaml", "application/yaml", "word: random"},
		{"/api/v1/words/random", "application/json", `"word": "serendipity"`},
		{"/api/v1/words/random.json", "application/json", `"word": "serendipity"`},
		{"/api/v1/words/serendipity", "application/json", `"word": "serendipity"`},
	} {
		t.Run(tc.target, func(t *testing.T) {
			rec := get(mux, tc.target)
			if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), tc.contentType) ||
				!strings.Contains(rec.Body.String(), tc.want) {
				t.Errorf("GET %s = (%d, %q, %s); want 200, %q and %q", tc.target, rec.Code,
					rec.Header().Get("Content-Type"), rec.Body, tc.contentType, tc.want)
			}
		})
	}
}

func TestProbesWithNoSnapshot(t *testing.T) {
	st := newMemStore()
	var pings atomic.Int32
	st.ping = func(context.Context) error { pings.Add(1); return nil }
	mux := handler.New(st, memSnapProvider{}, fakeClock{tz: "UTC"}, handler.Options{
		RateLimitEnabled: true, RateLimitRPS: 1, RateLimitBurst: 1,
	}).Routes()
	get(mux, "/api/v1/meta") // Exhaust the application bucket.
	live := get(mux, "/livez")
	if live.Code != http.StatusOK || live.Body.String() != "{\"status\":\"ok\"}\n" ||
		live.Header().Get("Cache-Control") != "no-store" || live.Header().Get("RateLimit-Limit") != "" || pings.Load() != 0 {
		t.Fatalf("/livez = (%d, %s, %v), pings = %d", live.Code, live.Body, live.Header(), pings.Load())
	}
	for _, probe := range []string{"/readyz", "/healthz"} {
		rec := get(mux, probe)
		checkProblem(t, rec, http.StatusServiceUnavailable, "Snapshot Not Ready", "The service is temporarily unavailable.")
		if got := rec.Header().Get("RateLimit-Limit"); got != "" {
			t.Errorf("%s RateLimit-Limit = %q, want empty", probe, got)
		}
	}
	if got := pings.Load(); got != 1 {
		t.Errorf("readiness probes made %d pings, want 1 shared ping", got)
	}
}

func TestDailyCacheControl(t *testing.T) {
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
	for _, tc := range []struct{ date, cacheControl string }{
		{"2026-11-29", "public, max-age=43200"},
		{"2026-11-28", "public, max-age=86400, immutable"},
		{"2026-10-15", "public, max-age=60"},
		{"1999-01-01", "public, max-age=60"},
	} {
		rec := get(mux, "/api/v1/daily?date="+tc.date)
		if got := rec.Header().Get("Cache-Control"); rec.Code != http.StatusOK || got != tc.cacheControl {
			t.Errorf("date %s = status %d, Cache-Control %q; want 200, %q", tc.date, rec.Code, got, tc.cacheControl)
		}
	}
}

func TestWordSearchEndpoint(t *testing.T) {
	st := newMemStore()
	st.words[2] = lexicon.Word{ID: 2, Word: "serene", CEFR: "C1"}
	st.words[3] = lexicon.Word{ID: 3, Word: "ephemeral", CEFR: "C2"}
	api := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{})
	h := api.Routes()

	// Fewer than 3 letters must be rejected with 400
	reqShort := httptest.NewRequest(http.MethodGet, "/api/v1/dictionary?q=se", nil)
	recShort := httptest.NewRecorder()
	h.ServeHTTP(recShort, reqShort)
	if recShort.Code != http.StatusBadRequest {
		t.Fatalf("short query status = %d, want 400", recShort.Code)
	}

	// 3+ letters returns matching words
	req := httptest.NewRequest(http.MethodGet, "/api/v1/dictionary?q=ser&limit=5", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("search status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"serendipity"`) || !strings.Contains(rec.Body.String(), `"serene"`) {
		t.Fatalf("unexpected search body: %s", rec.Body.String())
	}

	// Parameter whitelist still forbids format query param
	recFmt := httptest.NewRecorder()
	h.ServeHTTP(recFmt, httptest.NewRequest(http.MethodGet, "/api/v1/dictionary?q=ser&format=json", nil))
	if recFmt.Code != http.StatusBadRequest {
		t.Fatalf("search with format param status = %d, want 400; body=%s", recFmt.Code, recFmt.Body.String())
	}

	// Accept content negotiation: only JSON is acceptable
	for _, tc := range []struct {
		name       string
		accept     string
		wantStatus int
	}{
		{name: "csv_rejected_406", accept: "text/csv", wantStatus: http.StatusNotAcceptable},
		{name: "wildcard_ok", accept: "*/*", wantStatus: http.StatusOK},
		{name: "json_ok", accept: "application/json", wantStatus: http.StatusOK},
		{name: "absent_defaults_json", accept: "", wantStatus: http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/v1/dictionary?q=ser", nil)
			if tc.accept != "" {
				r.Header.Set("Accept", tc.accept)
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != tc.wantStatus {
				t.Fatalf("Accept=%q status = %d, want %d; body=%s", tc.accept, w.Code, tc.wantStatus, w.Body.String())
			}
			if tc.wantStatus == http.StatusNotAcceptable {
				checkProblem(t, w, http.StatusNotAcceptable, "Not Acceptable", "requested accept media type is not supported")
				return
			}
			if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
				t.Errorf("Accept=%q Content-Type = %q, want application/json", tc.accept, ct)
			}
			if cc := w.Header().Get("Cache-Control"); cc != "public, max-age=300" {
				t.Errorf("Accept=%q Cache-Control = %q, want public, max-age=300", tc.accept, cc)
			}
		})
	}
}
