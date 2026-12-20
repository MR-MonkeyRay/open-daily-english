package handler_test

import (
	"bytes"
	stdcmp "cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
	"github.com/google/go-cmp/cmp"
)

type memStore struct {
	storeCalls      atomic.Int32
	editionsCalls   atomic.Int32
	editionsSummary func(context.Context, string) (*lexicon.EditionsSummary, error)
	ping            func(context.Context) error
	dailyErr        error
	dailyCalls      atomic.Int32
	history         []lexicon.DailyEdition
	histErr         error
	// calendarDays holds the persisted editions, oldest first.
	calendarDays []lexicon.CalendarDay
	calendarErr  error
	calendarArgs []string // fromDate, toDate, maxDate of the last call.
	wordsErr     error
	quotesErr    error
	lookupErr    error
	words        map[uint32]lexicon.Word
	quotes       map[uint32]lexicon.Quote
	quizReadErr  error // Inject a version-check error, including quiz.ErrSnapshotMismatch.
	// quizMissingIDs omits hydrated rows without removing their exact headword matches.
	quizMissingIDs map[uint32]bool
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
	m.storeCalls.Add(1)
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
	m.storeCalls.Add(1)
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

func (m *memStore) FetchDailyHistory(_ context.Context, beforeDate string, days int) ([]lexicon.DailyEdition, error) {
	m.storeCalls.Add(1)
	if m.histErr != nil {
		return nil, m.histErr
	}
	if m.history != nil {
		out := make([]lexicon.DailyEdition, 0, min(len(m.history), days))
		for _, ed := range m.history {
			if ed.Date > beforeDate {
				continue
			}
			out = append(out, ed)
			if days > 0 && len(out) >= days {
				break
			}
		}
		return out, nil
	}
	return []lexicon.DailyEdition{{
		Date:     beforeDate,
		ServerTZ: "Asia/Shanghai",
		Word:     m.words[1],
		Quote:    m.quotes[10],
	}}, nil
}

func (m *memStore) FetchEditionsSummary(ctx context.Context, today string) (*lexicon.EditionsSummary, error) {
	m.storeCalls.Add(1)
	m.editionsCalls.Add(1)
	if m.editionsSummary != nil {
		return m.editionsSummary(ctx, today)
	}
	return &lexicon.EditionsSummary{Recent: []lexicon.RecentEdition{}}, nil
}

func (m *memStore) FetchDailyCalendar(_ context.Context, fromDate, toDate, maxDate string) (lexicon.DailyCalendar, error) {
	m.storeCalls.Add(1)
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
	m.storeCalls.Add(1)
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

func (m *memStore) WithQuizRead(ctx context.Context, snapshotVersion uint64, read func(quiz.Reader) error) error {
	m.storeCalls.Add(1)
	if err := ctx.Err(); err != nil {
		return err
	}
	if m.quizReadErr != nil {
		return m.quizReadErr
	}
	if snapshotVersion == 0 {
		return quiz.ErrSnapshotMismatch
	}
	return read(memQuizReader{m})
}

type memQuizReader struct{ store *memStore }

func (r memQuizReader) ResolveHeadwords(words []string) (map[string]uint32, error) {
	if r.store.lookupErr != nil {
		return nil, r.store.lookupErr
	}
	resolved := make(map[string]uint32, len(words))
	for id, word := range r.store.words {
		if slices.Contains(words, word.Word) {
			resolved[word.Word] = id
		}
	}
	return resolved, nil
}

func (r memQuizReader) FetchWords(ids []uint32) (map[uint32]lexicon.Word, error) {
	if r.store.wordsErr != nil {
		return nil, r.store.wordsErr
	}
	out := make(map[uint32]lexicon.Word, len(ids))
	for _, id := range ids {
		if word, ok := r.store.words[id]; ok && !r.store.quizMissingIDs[id] {
			word.Examples = nil
			out[id] = word
		}
	}
	return out, nil
}

func (m *memStore) FetchQuotesByIDs(_ context.Context, ids []uint32) ([]lexicon.Quote, error) {
	m.storeCalls.Add(1)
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
	m.storeCalls.Add(1)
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
	m.storeCalls.Add(1)
	if m.lookupErr != nil {
		return nil, m.lookupErr
	}
	q := strings.ToLower(query)
	if len(q) < 3 {
		return []lexicon.Word{}, nil
	}
	var prefix, substr []lexicon.Word
	for _, w := range m.words {
		lw := strings.ToLower(w.Word)
		w.Examples = nil // Match the search store contract.
		if strings.HasPrefix(lw, q) {
			prefix = append(prefix, w)
		} else if strings.Contains(lw, q) {
			substr = append(substr, w)
		}
	}
	byID := func(a, b lexicon.Word) int { return stdcmp.Compare(a.ID, b.ID) }
	slices.SortFunc(prefix, byID)
	slices.SortFunc(substr, byID)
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
	return buildMemSnapshotVersion(5)
}

func buildMemSnapshotVersion(version uint64) *sampler.Snapshot {
	return sampler.NewSnapshot(
		version, 1, 1, 1, "2026-11-29T00:00:00Z",
		[]sampler.WordEntry{{ID: 1, WordLen: 11, Collins: 3, CEFR: "C1", POSMask: 1, Tags: []string{"ielts"}, DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 10, Category: "wisdom", CharLen: 24}},
	)
}

func TestRandomWordsPool(t *testing.T) {
	st := newMemStore()
	st.words[2] = lexicon.Word{ID: 2, Word: "hobbledehoy", CEFR: "C2"}
	snap := sampler.NewSnapshot(1, 2, 0, 1, "", []sampler.WordEntry{
		{ID: 1, CEFR: "C1", DailyEligible: true},
		{ID: 2, CEFR: "C2"},
	}, []sampler.QuoteEntry{{ID: 10}})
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

func TestUsageStatsRequestRules(t *testing.T) {
	clk := &usageTestClock{now: time.Date(2026, 11, 29, 12, 34, 0, 0, time.UTC)}
	newMux := func(st *memStore, snap *sampler.Snapshot) (http.Handler, *usagestats.Collector) {
		usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
		return handler.New(st, memSnapProvider{snap: snap}, clk, handler.Options{UsageStats: usage}).Routes(), usage
	}
	endpointCount := func(t *testing.T, usage *usagestats.Collector, endpoint string) uint64 {
		t.Helper()
		summary := usage.Snapshot().Summarize("24h", clk.Now())
		for _, item := range summary.ByEndpoint {
			if item.Name == endpoint {
				return item.Count
			}
		}
		return 0
	}

	t.Run("GET 2xx and canonical format", func(t *testing.T) {
		mux, usage := newMux(newMemStore(), buildMemSnapshot())
		req := httptest.NewRequest(http.MethodGet, "/api/v1/daily.yaml", nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if got := endpointCount(t, usage, "daily"); got != 1 {
			t.Fatalf("daily count = %d, want 1", got)
		}
		summary := usage.Snapshot().Summarize("24h", clk.Now())
		if len(summary.ByFormat) != 1 || summary.ByFormat[0].Name != "yaml" || summary.ByFormat[0].Count != 1 {
			t.Fatalf("by_format = %+v, want yaml=1", summary.ByFormat)
		}
		calendar := httptest.NewRecorder()
		mux.ServeHTTP(calendar, httptest.NewRequest(http.MethodGet, "/api/v1/daily/calendar", nil))
		if got := endpointCount(t, usage, "daily_calendar"); got != 1 {
			t.Fatalf("daily_calendar count = %d, want 1", got)
		}
	})

	t.Run("HEAD errors and excluded routes", func(t *testing.T) {
		mux, usage := newMux(newMemStore(), buildMemSnapshot())
		first := httptest.NewRecorder()
		mux.ServeHTTP(first, httptest.NewRequest(http.MethodGet, "/api/v1/dictionary/serendipity", nil))
		conditional := httptest.NewRequest(http.MethodGet, "/api/v1/dictionary/serendipity", nil)
		conditional.Header.Set("If-None-Match", first.Header().Get("ETag"))
		conditionalRec := httptest.NewRecorder()
		mux.ServeHTTP(conditionalRec, conditional)
		if conditionalRec.Code != http.StatusNotModified {
			t.Fatalf("conditional status = %d, want 304", conditionalRec.Code)
		}
		for _, tc := range []struct{ method, path string }{
			{http.MethodHead, "/api/v1/daily"},
			{http.MethodGet, "/api/v1/dictionary/missing"},
			{http.MethodGet, "/api/v1/meta"},
			{http.MethodGet, "/metrics"},
			{http.MethodGet, "/livez"},
		} {
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		}
		if got := usage.Snapshot().Summarize("24h", clk.Now()).TotalRequests; got != 1 {
			t.Fatalf("total requests = %d, want 1 (only initial 200)", got)
		}
	})

	t.Run("lookup alias merges and core gating", func(t *testing.T) {
		clk.now = time.Date(2026, 11, 29, 12, 34, 0, 0, time.UTC)
		properCore := sampler.NewSnapshot(1, 2, 0, 1, "", []sampler.WordEntry{
			{ID: 1, DailyEligible: true}, {ID: 2},
		}, []sampler.QuoteEntry{{ID: 10}})
		mux, usage := newMux(newMemStore(), properCore)
		for i, path := range []string{"/api/v1/dictionary/serendipity", "/api/v1/words/serendipity", "/api/v1/dictionary/serendipity"} {
			if i == 2 {
				clk.now = clk.now.Add(time.Hour)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		}
		summary := usage.Snapshot().Summarize("24h", clk.Now())
		if got := endpointCount(t, usage, "dictionary_lookup"); got != 3 {
			t.Fatalf("dictionary_lookup count = %d, want 3", got)
		}
		if len(summary.HotWords) != 1 || summary.HotWords[0].Name != "serendipity" || summary.HotWords[0].Count != 3 {
			t.Fatalf("hot words = %+v, want serendipity=3", summary.HotWords)
		}
		if summary.HotWords[0].CEFR == nil || *summary.HotWords[0].CEFR != "C1" {
			t.Fatalf("hot word CEFR = %v, want C1", summary.HotWords[0].CEFR)
		}

		nonCoreStore := newMemStore()
		nonCoreStore.words[2] = lexicon.Word{ID: 2, Word: "outsider", CEFR: "B2"}
		mux, usage = newMux(nonCoreStore, properCore)
		for i := range 3 {
			if i == 2 {
				clk.now = clk.now.Add(time.Hour)
			}
			mux.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/dictionary/outsider", nil))
		}
		if words := usage.Snapshot().Summarize("24h", clk.Now()).HotWords; len(words) != 0 {
			t.Fatalf("non-core hot words = %+v, want none", words)
		}

		// No eligible word: core sampling falls back to all words, so lookups
		// must not feed the hot-word list.
		fallback := sampler.NewSnapshot(1, 1, 0, 1, "", []sampler.WordEntry{{ID: 1}}, []sampler.QuoteEntry{{ID: 10}})
		mux, usage = newMux(newMemStore(), fallback)
		for i := range 3 {
			if i == 2 {
				clk.now = clk.now.Add(time.Hour)
			}
			mux.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/dictionary/serendipity", nil))
		}
		if words := usage.Snapshot().Summarize("24h", clk.Now()).HotWords; len(words) != 0 {
			t.Fatalf("fallback pool hot words = %+v, want none", words)
		}
	})

	t.Run("random filters require non-empty response and are whitelisted", func(t *testing.T) {
		clk.now = time.Date(2026, 11, 29, 12, 34, 0, 0, time.UTC)
		st := newMemStore()
		mux, usage := newMux(st, buildMemSnapshot())
		for i := range 3 {
			if i == 2 {
				clk.now = clk.now.Add(time.Hour)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/words/random?cefr=C1&tag=ielts,unknown&seed=a", nil))
		}
		// Valid empty-result filters cross the threshold but must still not be recorded.
		for i := range 3 {
			if i == 2 {
				clk.now = clk.now.Add(time.Hour)
			}
			mux.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/words/random?cefr=C2&tag=gre&seed=b", nil))
		}
		summary := usage.Snapshot().Summarize("24h", clk.Now())
		if len(summary.HotFilters.CEFR) != 1 || summary.HotFilters.CEFR[0].Name != "C1" || summary.HotFilters.CEFR[0].Count != 3 {
			t.Fatalf("CEFR filters = %+v, want C1=3", summary.HotFilters.CEFR)
		}
		if len(summary.HotFilters.Tags) != 1 || summary.HotFilters.Tags[0].Name != "ielts" || summary.HotFilters.Tags[0].Count != 3 {
			t.Fatalf("tag filters = %+v, want ielts=3", summary.HotFilters.Tags)
		}
		for _, item := range summary.HotFilters.Tags {
			if item.Name == "unknown" || item.Name == "gre" {
				t.Fatalf("unexpected tag filter recorded: %+v", summary.HotFilters.Tags)
			}
		}
	})
}

type usageTestClock struct {
	now time.Time
}

func (c *usageTestClock) Now() time.Time       { return c.now }
func (c *usageTestClock) TimezoneName() string { return "UTC" }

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

func TestRateLimitResetAfterLastToken(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		clk := fakeClock{now: time.Now(), tz: "UTC"}
		mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			RateLimitEnabled: true, RateLimitRPS: 0.5, RateLimitBurst: 1,
		}).Routes()
		for _, tc := range []struct {
			wait   time.Duration
			status int
			reset  string
			retry  string
		}{
			{0, http.StatusOK, "2", ""},
			{500 * time.Millisecond, http.StatusTooManyRequests, "2", "2"},
			{time.Second, http.StatusTooManyRequests, "1", "1"},
			{500 * time.Millisecond, http.StatusOK, "2", ""},
		} {
			time.Sleep(tc.wait)
			rec := get(mux, "/api/v1/meta")
			h := rec.Header()
			if rec.Code != tc.status || h.Get("RateLimit-Remaining") != "0" || h.Get("RateLimit-Reset") != tc.reset || h.Get("Retry-After") != tc.retry {
				t.Errorf("after %v: got %d, %v; want %d, remaining 0, reset %q, retry %q", tc.wait, rec.Code, h, tc.status, tc.reset, tc.retry)
			}
		}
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
			req.RemoteAddr = fmt.Sprintf("[2001:db8:0:%x::1]:1234", i)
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
		checkProblem(t, rec, http.StatusServiceUnavailable, "Dataset Not Ready", "The service is temporarily unavailable.")
		if got := rec.Header().Get("RateLimit-Limit"); got != "" {
			t.Errorf("%s RateLimit-Limit = %q, want empty", probe, got)
		}
	}
	if got := pings.Load(); got != 0 {
		t.Errorf("readiness probes made %d pings with no snapshot, want none", got)
	}
}

func TestEmptyDataset(t *testing.T) {
	words := []sampler.WordEntry{{ID: 1}}
	quotes := []sampler.QuoteEntry{{ID: 10}}
	for _, tc := range []struct {
		name string
		snap *sampler.Snapshot
	}{
		{"nil snapshot", nil},
		{"empty database", sampler.NewSnapshot(0, 0, 0, 0, "", nil, nil)},
		{"version zero", sampler.NewSnapshot(0, 1, 0, 1, "", words, quotes)},
		{"missing word index", sampler.NewSnapshot(1, 1, 0, 1, "", nil, quotes)},
		{"missing quotes", sampler.NewSnapshot(1, 1, 0, 1, "", words, nil)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mux := handler.New(newMemStore(), memSnapProvider{snap: tc.snap}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
			for _, path := range []string{
				"/readyz", "/healthz",
				"/api/v1/daily.yaml", "/api/v1/daily/history", "/api/v1/daily/calendar",
				"/api/v1/words/random", "/api/v1/quotes/random",
				"/api/v1/dictionary?q=ser", "/api/v1/dictionary/serendipity.svg", "/api/v1/words/serendipity",
			} {
				t.Run(path, func(t *testing.T) {
					checkProblem(t, get(mux, path), http.StatusServiceUnavailable, "Dataset Not Ready", "The service is temporarily unavailable.")
				})
			}
			for _, path := range []string{"/api/v1/meta.yaml", "/api/v1/stats.json"} {
				if rec := get(mux, path); tc.snap == nil {
					checkProblem(t, rec, http.StatusServiceUnavailable, "Snapshot Not Ready", "lexical snapshot is not initialized")
				} else if rec.Code != http.StatusOK {
					t.Errorf("GET %s = %d, want 200", path, rec.Code)
				}
			}
			if rec := get(mux, "/api/v1/unknown"); rec.Code != http.StatusNotFound {
				t.Errorf("unknown route returned %d, want 404", rec.Code)
			}
			if rec := get(mux, "/metrics"); !strings.Contains(rec.Body.String(), "ode_readiness_probe_failures_total 2\n") {
				t.Error("readiness failure counter did not count two probe failures")
			}
		})
	}
}

func TestDailyCacheControl(t *testing.T) {
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
	for _, tc := range []struct{ path, cacheControl string }{
		{"/api/v1/daily?date=2026-11-29", "public, max-age=60, s-maxage=600"},
		{"/api/v1/daily?date=2026-11-28", "public, max-age=86400, immutable"},
		{"/api/v1/daily?date=2026-10-15", "public, max-age=60"},
		{"/api/v1/daily?date=1999-01-01", "public, max-age=60"},
		{"/api/v1/daily/history", "public, max-age=60, s-maxage=600"},
		{"/api/v1/daily/calendar", "public, max-age=60, s-maxage=600"},
		{"/api/v1/stats", "private, max-age=60"},
		{"/api/v1/dictionary/serendipity", "public, max-age=3600, s-maxage=86400"},
		{"/api/v1/dictionary?q=ser", "public, max-age=300"},
		{"/api/v1/meta", "public, max-age=60"},
		{"/api/v1/words/random?seed=test", "public, max-age=86400"},
		{"/api/v1/words/random", "no-store"},
		{"/api/v1/quotes/random?seed=test", "public, max-age=86400"},
		{"/api/v1/quotes/random", "no-store"},
	} {
		rec := get(mux, tc.path)
		if got := rec.Header().Get("Cache-Control"); rec.Code != http.StatusOK || got != tc.cacheControl {
			t.Errorf("GET %s = status %d, Cache-Control %q; want 200, %q", tc.path, rec.Code, got, tc.cacheControl)
		}
	}

	for _, tc := range []struct {
		name string
		now  time.Time
		want string
	}{
		{
			name: "under_600s_to_midnight",
			now:  time.Date(2026, 11, 29, 23, 55, 0, 0, time.UTC),
			want: "public, max-age=60, s-maxage=300",
		},
		{
			name: "under_60s_to_midnight",
			now:  time.Date(2026, 11, 29, 23, 59, 30, 0, time.UTC),
			want: "public, max-age=30",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			nearClk := fakeClock{now: tc.now, tz: "UTC"}
			nearMux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, nearClk, handler.Options{}).Routes()
			for _, path := range []string{"/api/v1/daily", "/api/v1/daily/history", "/api/v1/daily/calendar"} {
				rec := get(nearMux, path)
				if got := rec.Header().Get("Cache-Control"); rec.Code != http.StatusOK || got != tc.want {
					t.Errorf("GET %s = status %d, Cache-Control %q; want 200, %q", path, rec.Code, got, tc.want)
				}
			}
		})
	}
}

func TestWordSearchValidation(t *testing.T) {
	st := newMemStore()
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	const queryTitle = "Invalid Query Parameter"
	const qDetail = "q must contain at least 3 letters"
	const limitDetail = "limit must be an integer between 1 and 20"
	for _, tc := range []struct {
		name, query, accept string
		status              int
		title, detail       string
	}{
		{"missing q", "", "", http.StatusBadRequest, queryTitle, qDetail},
		{"65 ASCII characters", "?q=" + strings.Repeat("a", 65), "", http.StatusBadRequest, queryTitle, "q must contain at most 64 characters after trimming"},
		{"65 Unicode characters", "?q=" + url.QueryEscape("ser"+strings.Repeat("é", 62)), "", http.StatusBadRequest, queryTitle, "q must contain at most 64 characters after trimming"},
		{"trimmed short q", "?q=+se+", "", http.StatusBadRequest, queryTitle, qDetail},
		{"digits and non-ASCII letters do not count", "?q=" + url.QueryEscape("  é中se7  "), "", http.StatusBadRequest, queryTitle, qDetail},
		{"limit below range", "?q=ser&limit=0", "", http.StatusBadRequest, queryTitle, limitDetail},
		{"limit above range", "?q=ser&limit=21", "", http.StatusBadRequest, queryTitle, limitDetail},
		{"noninteger limit", "?q=ser&limit=1.5", "", http.StatusBadRequest, queryTitle, limitDetail},
		{"unknown parameter", "?q=ser&unknown=1", "", http.StatusBadRequest, queryTitle, `unknown query parameter "unknown"`},
		{"format forbidden", "?q=ser&format=json", "", http.StatusBadRequest, queryTitle, `unknown query parameter "format"`},
		{"examples forbidden", "?q=ser&examples=true", "", http.StatusBadRequest, queryTitle, `unknown query parameter "examples"`},
		{"invalid IPA variant", "?q=ser&ipa_variant=au", "", http.StatusBadRequest, "Invalid Projection Parameter", "ipa_variant must be us, uk, or both"},
		{"non-JSON Accept", "?q=ser", "text/csv", http.StatusNotAcceptable, "Not Acceptable", "requested accept media type is not supported"},
		{"JSON explicitly rejected", "?q=ser", "application/json;q=0, application/yaml", http.StatusNotAcceptable, "Not Acceptable", "requested accept media type is not supported"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/dictionary"+tc.query, nil)
			if tc.accept != "" {
				req.Header.Set("Accept", tc.accept)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			checkProblem(t, rec, tc.status, tc.title, tc.detail)
			if got := st.storeCalls.Load(); got != 0 {
				t.Errorf("invalid input reached the store (%d calls)", got)
			}
		})
	}
}

func TestWordSearchLimits(t *testing.T) {
	st := newMemStore()
	for id := uint32(2); id <= 21; id++ {
		st.words[id] = lexicon.Word{ID: id, Word: fmt.Sprintf("ser-match-%d", id)}
	}
	st.words[22] = lexicon.Word{ID: 22, Word: "ephemeral"}
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	for _, tc := range []struct {
		name, query string
		want        int
	}{
		{"trim query", "q=+SER+", 8},
		{"blank limit", "q=ser&limit=++", 8},
		{"trim limit", "q=ser&limit=+1+", 1},
		{"max limit", "q=ser&limit=20", 20},
		{"no match", "q=nonexistent", 0},
		{"64 trimmed Unicode characters", "q=" + url.QueryEscape("  "+strings.Repeat("a", 3)+strings.Repeat("é", 61)+"  "), 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := "/api/v1/dictionary?" + tc.query
			before := st.storeCalls.Load()
			rec := get(mux, path)
			if got := st.storeCalls.Load() - before; got != 1 {
				t.Errorf("store calls = %d, want one", got)
			}
			var body struct {
				Data []lexicon.Word
				Meta lexicon.ResponseMeta
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
				t.Fatalf("GET %s = (%d, %s, %v), want 200 with dictionary results", path, rec.Code, rec.Body, err)
			}
			if body.Data == nil || len(body.Data) != tc.want || body.Meta.Count != tc.want {
				t.Errorf("GET %s data length and meta count = (%d, %d), want a JSON array of length %d and count %d",
					path, len(body.Data), body.Meta.Count, tc.want, tc.want)
			}
			for _, word := range body.Data {
				if !strings.HasPrefix(word.Word, "ser") {
					t.Errorf("GET %s word = %q, want a ser-prefixed match", path, word.Word)
				}
			}
		})
	}
}

func TestWordSearchProjectionAndConditionalRequests(t *testing.T) {
	st := newMemStore()
	original := st.words[1]
	substring := lexicon.Word{ID: 2, Word: "observer"}
	st.words[2] = substring
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
	const cache = "public, max-age=300"
	const contentType = "application/json; charset=utf-8"
	for _, tc := range []struct {
		variant, accept string
		ipa             lexicon.IPA
	}{
		{"", "", *original.IPA},
		{"us", "application/json", lexicon.IPA{US: original.IPA.US}},
		{"uk", "*/*", lexicon.IPA{UK: original.IPA.UK}},
		{"both", "text/csv, application/json;q=0.5", *original.IPA},
	} {
		t.Run("ipa_variant="+tc.variant, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/dictionary?q=ser&ipa_variant="+tc.variant, nil)
			if tc.accept != "" {
				req.Header.Set("Accept", tc.accept)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			tag := rec.Header().Get("ETag")
			if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != contentType ||
				rec.Header().Get("Cache-Control") != cache || tag == "" {
				t.Fatalf("GET dictionary = (%d, %v), want 200 with JSON, %q and an ETag", rec.Code, rec.Header(), cache)
			}
			vary := rec.Header().Values("Vary")
			dimensions := strings.Split(strings.Join(vary, ","), ",")
			for i := range dimensions {
				dimensions[i] = strings.TrimSpace(dimensions[i])
			}
			slices.Sort(dimensions)
			if want := []string{"Accept", "Accept-Encoding"}; !slices.Equal(dimensions, want) {
				t.Errorf("GET dictionary Vary = %q, want %q", vary, want)
			}
			var body struct {
				Data []lexicon.Word
				Meta lexicon.ResponseMeta
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode dictionary response = %v, want nil", err)
			}
			want := original
			want.IPA = &tc.ipa
			want.Examples = nil
			wantWords := []lexicon.Word{want, substring}
			if diff := cmp.Diff(wantWords, body.Data); diff != "" {
				t.Errorf("GET dictionary data = %v, want %v (-want +got):\n%s", body.Data, wantWords, diff)
			}
			if strings.Contains(rec.Body.String(), `"examples"`) {
				t.Errorf("GET dictionary body = %s, want omitted examples field", rec.Body)
			}
			if body.Meta.Count != 2 || body.Meta.DatasetVersion != 5 || body.Meta.ServerDate != "2026-11-29" {
				t.Errorf("GET dictionary metadata = %+v, want count 2, dataset version 5 and date 2026-11-29", body.Meta)
			}

			req.Header.Set("If-None-Match", tag)
			cached := httptest.NewRecorder()
			mux.ServeHTTP(cached, req)
			if cached.Code != http.StatusNotModified || cached.Body.Len() != 0 || cached.Header().Get("Content-Type") != "" {
				t.Errorf("conditional dictionary GET = (%d, %q, %q), want (304, empty body, no Content-Type)",
					cached.Code, cached.Body.String(), cached.Header().Get("Content-Type"))
			}
			for name, want := range map[string][]string{
				"ETag": {tag}, "Cache-Control": {cache}, "Vary": vary,
			} {
				if got := cached.Header().Values(name); !slices.Equal(got, want) {
					t.Errorf("conditional dictionary GET %s = %q, want %q", name, got, want)
				}
			}
		})
	}
}

func TestWordSearchStoreError(t *testing.T) {
	const query = "private-search-term"
	st := newMemStore()
	st.lookupErr = fmt.Errorf("database unavailable for %q", query)
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	rec := get(mux, "/api/v1/dictionary?q="+query)
	checkProblem(t, rec, http.StatusInternalServerError, "Lookup Error", "An internal error occurred.")
	if strings.Contains(rec.Body.String(), query) {
		t.Errorf("GET dictionary failure = %s, want no query in the problem response", rec.Body)
	}
}

func TestEndpointValidationProblems(t *testing.T) {
	const queryTitle = "Invalid Query Parameter"
	const formatTitle = "Unsupported Format"
	const acceptDetail = "requested accept media type is not supported"
	const projectionTitle = "Invalid Projection Parameter"
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	for _, tc := range []struct {
		path, accept  string
		status        int
		title, detail string
	}{
		{"/meta?format=csv", "", http.StatusBadRequest, formatTitle, `unsupported format parameter: "csv"`},
		{"/daily?unknown=1", "", http.StatusBadRequest, queryTitle, `unknown query parameter "unknown"`},
		{"/daily?format=pdf", "", http.StatusBadRequest, formatTitle, `unsupported format parameter: "pdf"`},
		{"/daily/history?examples=false", "", http.StatusBadRequest, queryTitle, `unknown query parameter "examples"`},
		{"/daily/history", "text/plain", http.StatusNotAcceptable, "Not Acceptable", acceptDetail},
		{"/quotes/random?tag=wisdom", "", http.StatusBadRequest, queryTitle, `unknown query parameter "tag"`},
		{"/quotes/random", "image/png", http.StatusNotAcceptable, "Not Acceptable", acceptDetail},
		{"/quotes/random?min_len=-1", "", http.StatusBadRequest, "Invalid Min Length Parameter", "parameter min_len must be an integer between 0 and 1000"},
		{"/quotes/random?max_len=1001", "", http.StatusBadRequest, "Invalid Max Length Parameter", "parameter max_len must be an integer between 0 and 1000"},
		{"/words/random?category=wisdom", "", http.StatusBadRequest, queryTitle, `unknown query parameter "category"`},
		{"/words/random.pdf", "", http.StatusBadRequest, formatTitle, `unsupported format parameter: ".pdf"`},
		{"/words/random?min_len=-1", "", http.StatusBadRequest, "Invalid Min Length Parameter", "parameter min_len must be an integer between 0 and 64"},
		{"/words/random?max_len=65", "", http.StatusBadRequest, "Invalid Max Length Parameter", "parameter max_len must be an integer between 0 and 64"},
		{"/words/random?pos=n,VERB", "", http.StatusBadRequest, "Invalid POS Parameter", `unsupported pos "verb"`},
		{"/words/random?cefr=c1,d1", "", http.StatusBadRequest, "Invalid CEFR Parameter", `unsupported cefr "D1"`},
		{"/words/random?include=ipa,audio", "", http.StatusBadRequest, projectionTitle, `unsupported include field "audio"`},
		{"/dictionary/serendipity?limit=1", "", http.StatusBadRequest, queryTitle, `unknown query parameter "limit"`},
		{"/dictionary/serendipity.csv", "", http.StatusBadRequest, formatTitle, `unsupported format parameter: ".csv"`},
		{"/dictionary/serendipity?examples=maybe", "", http.StatusBadRequest, projectionTitle, "examples must be true or false"},
	} {
		t.Run(tc.path+" "+tc.accept, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1"+tc.path, nil)
			if tc.accept != "" {
				req.Header.Set("Accept", tc.accept)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			checkProblem(t, rec, tc.status, tc.title, tc.detail)
		})
	}
}

func TestRandomWordsNormalizesFiltersAndProjectsExamples(t *testing.T) {
	st := newMemStore()
	st.words[2] = lexicon.Word{ID: 2, Word: "learn", CEFR: "B1"}
	st.words[3] = lexicon.Word{ID: 3, Word: "slowly", CEFR: "B1"}
	st.words[4] = lexicon.Word{ID: 4, Word: "explore", CEFR: "B2"}
	snap := sampler.NewSnapshot(1, 4, 1, 1, "", []sampler.WordEntry{
		{ID: 1, CEFR: "C1", POSMask: lexicon.POSBit("n")},
		{ID: 2, CEFR: "B1", POSMask: lexicon.POSBit("v")},
		{ID: 3, CEFR: "B1", POSMask: lexicon.POSBit("adv")},
		{ID: 4, CEFR: "B2", POSMask: lexicon.POSBit("v")},
	}, []sampler.QuoteEntry{{ID: 10}})
	mux := handler.New(st, memSnapProvider{snap: snap}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	for _, tc := range []struct {
		projection string
		examples   []lexicon.Example
	}{
		{"include=+IPA+,,+EXAMPLES+", st.words[1].Examples},
		{"include=ipa", nil},
		{"include=ipa&examples=1", st.words[1].Examples},
		{"include=ipa,examples&examples=0", nil},
	} {
		t.Run(tc.projection, func(t *testing.T) {
			path := "/api/v1/words/random?pool=all&count=4&seed=fixed&pos=+N+,,+V+&cefr=+c1+,,+b1+&" + tc.projection
			rec := get(mux, path)
			var body struct {
				Data []lexicon.Word
				Meta lexicon.ResponseMeta
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
				t.Fatalf("GET %s = (%d, %s, %v), want 200 with filtered words", path, rec.Code, rec.Body, err)
			}
			slices.SortFunc(body.Data, func(a, b lexicon.Word) int { return stdcmp.Compare(a.ID, b.ID) })
			first := st.words[1]
			first.Examples, first.Senses, first.Tags = tc.examples, nil, nil
			if diff := cmp.Diff([]lexicon.Word{first, st.words[2]}, body.Data); diff != "" {
				t.Errorf("GET %s data = %v, want the noun and verb projected (-want +got):\n%s", path, body.Data, diff)
			}
			if body.Meta.Count != 2 || body.Meta.Seed != "fixed" {
				t.Errorf("GET %s metadata = %+v, want count 2 and seed fixed", path, body.Meta)
			}
		})
	}
}

func TestDictionaryLookupNormalizesAndProjects(t *testing.T) {
	st := newMemStore()
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	rec := get(mux, "/api/v1/dictionary/%20SERENDIPITY%20?include=zh&examples=false")
	var body struct {
		Data lexicon.Word
		Meta lexicon.ResponseMeta
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("GET projected dictionary entry = (%d, %s, %v), want 200", rec.Code, rec.Body, err)
	}
	want := st.words[1]
	want.IPA, want.Tags, want.Examples = nil, nil, nil
	want.Senses = []lexicon.Sense{{POS: "n", ZH: "机缘巧合"}}
	if diff := cmp.Diff(want, body.Data); diff != "" {
		t.Errorf("GET projected dictionary entry = %+v, want %+v (-want +got):\n%s", body.Data, want, diff)
	}
	if body.Meta.DatasetVersion != 5 || body.Meta.Count != 1 {
		t.Errorf("GET projected dictionary entry metadata = %+v, want dataset version 5 and count 1", body.Meta)
	}
}

type historyBudgetStore struct {
	*memStore
	warmDeadline, historyDeadline time.Time
}

func (s *historyBudgetStore) ResolveDailyEdition(ctx context.Context, _, _, _, _ string, _ *sampler.Snapshot, _ bool) (lexicon.DailyResolution, error) {
	s.warmDeadline, _ = ctx.Deadline()
	time.Sleep(2 * time.Second)
	return lexicon.DailyResolution{}, nil
}

func (s *historyBudgetStore) FetchDailyHistory(ctx context.Context, _ string, _ int) ([]lexicon.DailyEdition, error) {
	s.historyDeadline, _ = ctx.Deadline()
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestDailyHistoryUsesOneQueryBudget(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &historyBudgetStore{memStore: newMemStore()}
		now := time.Now()
		mux := handler.New(s, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{now: now, tz: "UTC"},
			handler.Options{QueryTimeout: 3 * time.Second}).Routes()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/daily/history", nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		want := now.Add(3 * time.Second)
		if !s.warmDeadline.Equal(want) || !s.historyDeadline.Equal(want) || !time.Now().Equal(want) {
			t.Errorf("warm-up deadline = %v, history deadline = %v, returned at %v; want all at %v", s.warmDeadline, s.historyDeadline, time.Now(), want)
		}
		if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "History Query Error") {
			t.Errorf("deadline response = (%d, %s), want History Query Error", rec.Code, rec.Body.String())
		}
	})
}

func TestMalformedQueryReturnsProblem(t *testing.T) {
	s := newMemStore()
	mux := handler.New(s, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
	for _, path := range []string{
		"/api/v1/words/random?count=%ZZ",
		"/api/v1/daily.svg?format=%ZZ",
		"/api/v1/stats?range=7d&%ZZ",
		"/api/v1/dictionary/serendipity?examples=no%ZZ",
		"/api/v1/meta?format=json;other=yes",
	} {
		checkProblem(t, get(mux, path), http.StatusBadRequest, "Invalid Query Parameter", "malformed query string")
	}
	if s.storeCalls.Load() != 0 {
		t.Errorf("malformed requests called the store %d times", s.storeCalls.Load())
	}
}
