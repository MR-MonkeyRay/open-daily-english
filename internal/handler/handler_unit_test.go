package handler_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

type memStore struct {
	pingErr error
	words   map[uint32]lexicon.Word
	quotes  map[uint32]lexicon.Quote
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

func (m *memStore) Ping(context.Context) error { return m.pingErr }

func (m *memStore) ResolveDailyEdition(
	_ context.Context,
	targetDate, todayDate, serverTZ, _ string,
	_ *sampler.Snapshot,
	includeExamples bool,
) (*lexicon.DailyEdition, string, error) {
	w := m.words[1]
	if !includeExamples {
		w.Examples = nil
	}
	fallback := ""
	if targetDate < "2026-11-01" {
		fallback = targetDate
	}
	_ = todayDate
	return &lexicon.DailyEdition{
		Date:     targetDate,
		ServerTZ: serverTZ,
		Word:     w,
		Quote:    m.quotes[10],
	}, fallback, nil
}

func (m *memStore) FetchDailyHistory(_ context.Context, beforeDate string, _ int) ([]lexicon.DailyEdition, error) {
	return []lexicon.DailyEdition{{
		Date:     beforeDate,
		ServerTZ: "Asia/Shanghai",
		Word:     m.words[1],
		Quote:    m.quotes[10],
	}}, nil
}

func (m *memStore) FetchWordsByIDs(_ context.Context, ids []uint32, includeExamples bool) ([]lexicon.Word, error) {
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
	out := make([]lexicon.Quote, 0, len(ids))
	for _, id := range ids {
		if q, ok := m.quotes[id]; ok {
			out = append(out, q)
		}
	}
	return out, nil
}

func (m *memStore) FetchWordByHeadword(_ context.Context, hw string, includeExamples bool) (*lexicon.Word, error) {
	if strings.EqualFold(hw, "serendipity") {
		w := m.words[1]
		if !includeExamples {
			w.Examples = nil
		}
		return &w, nil
	}
	return nil, nil
}

type memSnapProvider struct {
	snap *sampler.Snapshot
}

func (p memSnapProvider) Snapshot() *sampler.Snapshot { return p.snap }

func buildMemSnapshot() *sampler.Snapshot {
	return sampler.NewSnapshot(
		5, 1, 1, 1, "2026-11-29T00:00:00Z",
		[]sampler.WordEntry{{ID: 1, WordLen: 11, Collins: 3, CEFR: "C1", POSMask: 1, Tags: []string{"ielts"}, DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 10, Category: "wisdom", CharLen: 24}},
	)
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
	})

	t.Run("healthz_healthy_and_db_failure", func(t *testing.T) {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
		wantVerField := `"version":"` + version.Current().Version + `"`
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), wantVerField) {
			t.Errorf("GET /healthz = (%d, %s), want 200 with version", rec.Code, rec.Body.String())
		}

		st.pingErr = errors.New("connection refused")
		defer func() { st.pingErr = nil }()
		failRec := httptest.NewRecorder()
		mux.ServeHTTP(failRec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
		if failRec.Code != http.StatusServiceUnavailable {
			t.Errorf("GET /healthz on ping error = %d, want 503", failRec.Code)
		}
	})

	t.Run("snapshot_nil_returns_503", func(t *testing.T) {
		unready := handler.New(st, memSnapProvider{snap: nil}, clk, handler.Options{}).Routes()
		for _, p := range []string{"/api/v1/meta", "/api/v1/daily", "/api/v1/daily/history", "/api/v1/words/random", "/api/v1/quotes/random"} {
			rec := httptest.NewRecorder()
			unready.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
			if rec.Code != http.StatusServiceUnavailable {
				t.Errorf("GET %s with nil snapshot = %d, want 503", p, rec.Code)
			}
		}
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
		if gotCC := rec.Header().Get("Cache-Control"); !strings.Contains(gotCC, "immutable") {
			t.Errorf("historical Cache-Control = %q, want immutable", gotCC)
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

	t.Run("opt_in_rate_limiter_extracts_forwarded_ip", func(t *testing.T) {
		limited := handler.New(st, memSnapProvider{snap: snap}, clk, handler.Options{
			RateLimitEnabled: true,
			RateLimitRPS:     1,
			RateLimitBurst:   1,
		}).Routes()

		req1 := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
		req1.Header.Set("X-Forwarded-For", "203.0.113.9, 10.0.0.1")
		rec1 := httptest.NewRecorder()
		limited.ServeHTTP(rec1, req1)
		if rec1.Code != http.StatusOK {
			t.Fatalf("first XFF request = %d, want 200", rec1.Code)
		}

		req2 := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
		req2.Header.Set("X-Real-IP", "203.0.113.9")
		rec2 := httptest.NewRecorder()
		limited.ServeHTTP(rec2, req2)
		if rec2.Code != http.StatusTooManyRequests || rec2.Header().Get("Retry-After") == "" {
			t.Errorf("second request from same client IP = (%d, Retry-After=%q), want 429", rec2.Code, rec2.Header().Get("Retry-After"))
		}
	})
}
