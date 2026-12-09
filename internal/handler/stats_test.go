package handler_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
	"go.yaml.in/yaml/v4"
)

const statsPath = "/api/v1/stats"

type statsResponse struct {
	Data struct {
		Corpus   lexicon.CorpusStats
		Editions *lexicon.EditionsSummary
		Usage    struct {
			Enabled                bool
			GeneratedAt            time.Time `json:"generated_at" yaml:"generated_at"`
			RefreshIntervalSeconds int       `json:"refresh_interval_seconds" yaml:"refresh_interval_seconds"`
			Persistence            usagestats.Persistence
			Since                  *time.Time
			TodayRequests          uint64 `json:"today_requests" yaml:"today_requests"`
			Summary                *usagestats.Summary
		}
	}
	Meta lexicon.ResponseMeta
}

func statsResult(t *testing.T, rec *httptest.ResponseRecorder) statsResponse {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("stats status = %d: %s", rec.Code, rec.Body)
	}
	var result statsResponse
	var err error
	if strings.HasPrefix(rec.Header().Get("Content-Type"), "application/yaml") {
		err = yaml.Unmarshal(rec.Body.Bytes(), &result)
	} else {
		err = json.Unmarshal(rec.Body.Bytes(), &result)
	}
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestStatsRanges(t *testing.T) {
	now := time.Date(2026, 12, 6, 10, 30, 0, 0, time.FixedZone("Asia/Shanghai", 8*60*60))
	clk := fakeClock{now: now, tz: "Asia/Shanghai"}
	usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
	usage.Record(usagestats.Event{Endpoint: "daily", Format: "json"})
	st := newMemStore()
	snap := buildMemSnapshot()
	mux := handler.New(st, memSnapProvider{snap: snap}, clk, handler.Options{UsageStats: usage}).Routes()
	for _, tc := range []struct {
		parameter, want, granularity string
		points                       int
	}{
		{"", "7d", "day", 7},
		{"24h", "24h", "hour", 24},
		{"3d", "3d", "hour", 72},
		{"7d", "7d", "day", 7},
		{"14d", "14d", "day", 14},
		{"30d", "30d", "day", 30},
		{"90d", "90d", "day", 90},
		{"180d", "180d", "day", 180},
		{"1y", "1y", "day", 365},
		{"year", "year", "day", 340},
		{"today", "today", "hour", 11},
		{"week", "week", "day", 7},
		{"month", "month", "day", 6},
	} {
		t.Run(tc.parameter, func(t *testing.T) {
			path := statsPath
			if tc.parameter != "" {
				path += "?range=" + tc.parameter
			}
			result := statsResult(t, get(mux, path))
			u := result.Data.Usage
			if !u.Enabled || u.TodayRequests != 1 || u.Since == nil || !u.Since.Equal(now.Truncate(time.Hour)) ||
				u.RefreshIntervalSeconds != 600 || u.GeneratedAt.Format(time.RFC3339) != "2026-12-06T10:30:00+08:00" {
				t.Fatalf("usage = %+v", u)
			}
			s := u.Summary
			if s == nil || s.Range != tc.want || s.Timezone != "Asia/Shanghai" || s.Granularity != tc.granularity ||
				len(s.Series) != tc.points || !s.End.Equal(u.GeneratedAt) {
				t.Fatalf("summary shape = %+v", s)
			}
			last := s.Series[tc.points-1].Count
			if s.TotalRequests != 1 || s.PreviousTotalRequests != nil || s.PreviousStart != nil || s.PreviousEnd != nil ||
				s.Series[0].Count != nil || last == nil ||
				*last != 1 || s.HourOfDay[10] != 1 {
				t.Fatalf("summary totals and coverage = %+v", s)
			}
			if result.Data.Editions != nil || result.Data.Corpus.DatasetVersion != snap.Version ||
				result.Data.Corpus.DailyPoolWordCount != len(snap.DailyWordIDs) || result.Meta.DatasetVersion != snap.Version ||
				result.Meta.ServerDate != "2026-12-06" || result.Meta.UTCOffset != "+08:00" {
				t.Fatalf("unexpected corpus, editions, or metadata: %+v", result)
			}
		})
	}
	if st.storeCalls.Load() != 0 || usage.Snapshot().TodayRequests(now) != 1 {
		t.Fatal("stats requests must not query the store or count themselves")
	}
}

func TestStatsRequestValidation(t *testing.T) {
	clk := statsBubbleClock{}
	for _, tc := range []struct {
		path, accept string
		status       int
	}{
		{"?range=2d", "", 400},
		{"?range=", "", 400},
		{"?range=7d&range=30d", "", 400},
		{"?range=7d&range=7d", "", 400},
		{"?unknown=1", "", 400},
		{"?format=csv", "", 400},
		{"", "text/plain", 406},
		{"", "", 503},
	} {
		t.Run(tc.path+"/"+tc.accept+"/"+strconv.Itoa(tc.status), func(t *testing.T) {
			var snap *sampler.Snapshot
			if tc.status != 503 {
				snap = buildMemSnapshot()
			}
			mux := handler.New(newMemStore(), memSnapProvider{snap: snap}, clk, handler.Options{}).Routes()
			req := httptest.NewRequest(http.MethodGet, statsPath+tc.path, nil)
			req.Header.Set("Accept", tc.accept)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			var problem lexicon.ProblemDetails
			if err := json.Unmarshal(rec.Body.Bytes(), &problem); err != nil || rec.Code != tc.status ||
				problem.Status != tc.status || rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status/headers/body = %d / %v / %s", rec.Code, rec.Header(), rec.Body)
			}
			if strings.Contains(tc.path, "&range=") {
				if !strings.Contains(problem.Detail, "at most once") {
					t.Errorf("problem detail does not explain repeated range: %s", problem.Detail)
				}
			} else if strings.HasPrefix(tc.path, "?range=") && !strings.Contains(problem.Detail, "24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y, year, today, week, month") {
				t.Errorf("problem detail does not list allowed ranges: %s", problem.Detail)
			}
		})
	}
}

func TestStatsRepresentations(t *testing.T) {
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, statsBubbleClock{}, handler.Options{}).Routes()
	tags := map[string]string{}
	for _, tc := range []struct{ path, accept, mediaType string }{
		{"", "", "application/json"},
		{"", "application/yaml", "application/yaml"},
		{"?format=yaml", "application/json", "application/yaml"},
		{"?format=yaml&format=json", "application/json", "application/yaml"},
		{".yaml?format=json", "application/json", "application/yaml"},
		{".json?format=yaml", "application/yaml", "application/json"},
	} {
		t.Run(tc.path+"/"+tc.accept, func(t *testing.T) {
			request := func(method, etag string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(method, statsPath+tc.path, nil)
				req.Header.Set("Accept", tc.accept)
				req.Header.Set("If-None-Match", etag)
				rec := httptest.NewRecorder()
				mux.ServeHTTP(rec, req)
				return rec
			}
			rec := request(http.MethodGet, "")
			result := statsResult(t, rec)
			tag := rec.Header().Get("ETag")
			if rec.Header().Get("Content-Type") != tc.mediaType+"; charset=utf-8" ||
				rec.Header().Get("Cache-Control") != "public, max-age=300" ||
				!strings.HasPrefix(tag, `"`) || !strings.HasSuffix(tag, `"`) || result.Data.Corpus.DatasetVersion != 5 {
				t.Fatalf("unexpected representation: headers=%v corpus=%+v", rec.Header(), result.Data.Corpus)
			}
			if previous := tags[tc.mediaType]; previous != "" && previous != tag {
				t.Errorf("negotiation must reuse the same representation: %q vs %q", previous, tag)
			}
			tags[tc.mediaType] = tag
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				cached := request(method, "W/"+tag)
				if cached.Code != http.StatusNotModified || cached.Body.Len() != 0 || cached.Header().Get("Content-Type") != "" {
					t.Errorf("%s with ETag = %d / %d bytes / %v", method, cached.Code, cached.Body.Len(), cached.Header())
				}
				for _, header := range []string{"ETag", "Cache-Control", "Vary"} {
					if !slices.Equal(cached.Header().Values(header), rec.Header().Values(header)) {
						t.Errorf("304 %s = %v; want %v", header, cached.Header().Values(header), rec.Header().Values(header))
					}
				}
			}
			head := request(http.MethodHead, "")
			if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") != strconv.Itoa(rec.Body.Len()) ||
				head.Header().Get("ETag") != tag {
				t.Errorf("HEAD = %d / %d bytes / %v", head.Code, head.Body.Len(), head.Header())
			}
		})
	}
	if tags["application/json"] == tags["application/yaml"] {
		t.Error("JSON and YAML representations share an ETag")
	}
}

func TestStatsPersistenceAndNulls(t *testing.T) {
	dir := t.TempDir()
	for _, tc := range []struct {
		state    usagestats.Persistence
		dataFile string
		enabled  bool
	}{
		{usagestats.PersistenceMemory, "", false},
		{usagestats.PersistenceFile, filepath.Join(dir, "disabled.json"), false},
		{usagestats.PersistenceFile, filepath.Join(dir, "stats.json"), true},
		{usagestats.PersistenceDegraded, dir, true},
	} {
		t.Run(string(tc.state)+"/"+strconv.FormatBool(tc.enabled), func(t *testing.T) {
			clk := statsBubbleClock{}
			usage := usagestats.New(usagestats.Options{Enabled: tc.enabled, Clock: clk, DataFile: tc.dataFile})
			snap := sampler.NewSnapshot(5, 0, 0, 0, "2026-11-29T00:00:00Z", nil, nil)
			mux := handler.New(newMemStore(), memSnapProvider{snap: snap}, clk, handler.Options{UsageStats: usage}).Routes()
			rec := get(mux, statsPath)
			u := statsResult(t, rec).Data.Usage
			if u.Enabled != tc.enabled || u.Persistence != tc.state || (u.Summary != nil) != tc.enabled ||
				u.Since != nil || u.TodayRequests != 0 {
				t.Errorf("usage = %+v", u)
			}
			for _, field := range []string{`"editions": null`, `"since": null`, `"cefr_levels": []`, `"pos_list": []`,
				`"tags": []`, `"quote_categories": []`, `"ngsl_tiers": []`, `"collins_stars": []`, `"word_length_buckets": []`} {
				if !strings.Contains(rec.Body.String(), field) {
					t.Errorf("response missing %s", field)
				}
			}
			if !tc.enabled && !strings.Contains(rec.Body.String(), `"summary": null`) {
				t.Errorf("disabled usage did not serialize explicit null summary: %s", rec.Body)
			}
		})
	}
}

type statsBubbleClock struct{}

func (statsBubbleClock) Now() time.Time       { return time.Now().UTC() }
func (statsBubbleClock) TimezoneName() string { return "UTC" }

type swappingStatsSnapshot struct {
	snap atomic.Pointer[sampler.Snapshot]
}

func (p *swappingStatsSnapshot) Snapshot() *sampler.Snapshot  { return p.snap.Load() }
func (*swappingStatsSnapshot) SnapshotReloadFailures() uint64 { return 0 }

func TestStatsRefresher(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		st := newMemStore()
		var mu sync.Mutex
		var editionsErr error
		var askedDate string
		st.editionsSummary = func(_ context.Context, today string) (*lexicon.EditionsSummary, error) {
			mu.Lock()
			defer mu.Unlock()
			askedDate = today
			if editionsErr != nil {
				return nil, editionsErr
			}
			return &lexicon.EditionsSummary{
				Total: 1, FirstDate: &today, LatestDate: &today,
				Recent: []lexicon.RecentEdition{{Date: today, Word: "test"}},
			}, nil
		}
		p := &swappingStatsSnapshot{}
		p.snap.Store(buildMemSnapshot())
		clk := statsBubbleClock{}
		usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
		event := usagestats.Event{Endpoint: "daily", Format: "json"}
		usage.Record(event)
		api := handler.New(st, p, clk, handler.Options{UsageStats: usage, StatsRefreshInterval: time.Minute})
		mux := api.Routes()
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go api.RunStatsRefresher(ctx)
		synctest.Wait()

		var prevTag string
		for period := int32(1); period <= 4; period++ {
			if calls := st.editionsCalls.Load(); calls != period {
				t.Fatalf("period %d: %d editions reads", period, calls)
			}
			var wg sync.WaitGroup
			for i := range 48 {
				wg.Go(func() {
					path := statsPath
					if i%2 == 0 {
						path += ".yaml?range=30d"
					}
					if rec := get(mux, path); rec.Code != 200 {
						t.Errorf("concurrent request: %d", rec.Code)
					}
				})
			}
			wg.Wait()
			if calls := st.storeCalls.Load(); calls != period {
				t.Fatalf("period %d: %d store calls (requests must not add any)", period, calls)
			}

			rec := get(mux, statsPath)
			data := statsResult(t, rec).Data
			if data.Usage.TodayRequests != uint64(period) || data.Usage.Summary == nil ||
				data.Usage.Summary.TotalRequests != uint64(period) {
				t.Fatalf("period %d did not publish fresh usage: %+v", period, data.Usage)
			}
			e := data.Editions
			mu.Lock()
			today := askedDate
			mu.Unlock()
			if today != data.Usage.GeneratedAt.Format(time.DateOnly) || data.Usage.RefreshIntervalSeconds != 60 ||
				e == nil || e.Total != 1 || e.LatestDate == nil || *e.LatestDate != today || len(e.Recent) != 1 || e.Recent[0].CEFR != nil {
				t.Fatalf("period %d did not preserve editions during failure: %+v", period, e)
			}
			tag := rec.Header().Get("ETag")
			if tag == prevTag {
				t.Fatalf("period %d still serving the old encoded generation", period)
			}
			prevTag = tag
			if period == 1 {
				next := sampler.NewSnapshot(5, 2, 0, 0, "2000-01-01T00:02:00Z", []sampler.WordEntry{
					{ID: 1, CEFR: "A1", WordLen: 4}, {ID: 2, CEFR: "A1", WordLen: 5, DailyEligible: true},
				}, nil)
				p.snap.Store(next) // Same dataset version; the publication ID is the cache boundary.
				newRec := get(mux, statsPath)
				newData := statsResult(t, newRec).Data
				if c := newData.Corpus; c.WordCount != 2 || c.DailyPoolWordCount != 1 || c.UpdatedAt != next.UpdatedAt ||
					len(c.CEFRLevels) != 1 || c.CEFRLevels[0].Count != 2 || newRec.Header().Get("ETag") == tag {
					t.Errorf("snapshot swap did not update encoded corpus immediately: %+v", c)
				}
				mu.Lock()
				editionsErr = errors.New("DB temporarily unavailable")
				mu.Unlock()
			}
			if period < 4 {
				usage.Record(event)
				time.Sleep(time.Minute)
				synctest.Wait()
			}
		}
	})
}

type countedStatsClock struct {
	statsBubbleClock
	reads atomic.Int32
}

func (c *countedStatsClock) Now() time.Time {
	c.reads.Add(1)
	return c.statsBubbleClock.Now()
}

func TestStatsBootstrapDoesNotStampede(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		st := newMemStore()
		st.editionsSummary = func(ctx context.Context, _ string) (*lexicon.EditionsSummary, error) {
			<-ctx.Done() // The first pass stays in flight until its short timeout.
			return nil, ctx.Err()
		}
		clk := &countedStatsClock{}
		usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
		event := usagestats.Event{Endpoint: "daily", Format: "json"}
		usage.Record(event)
		api := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{UsageStats: usage})
		mux := api.Routes()
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go api.RunStatsRefresher(ctx)
		synctest.Wait()
		before := clk.reads.Load()
		var responses [48]*httptest.ResponseRecorder
		var wg sync.WaitGroup
		for i := range responses {
			wg.Go(func() {
				path := statsPath
				if i%2 == 0 {
					path += ".yaml?range=1y"
				}
				responses[i] = get(mux, path)
			})
		}
		wg.Wait()
		if reads := clk.reads.Load() - before; reads != 1 {
			t.Errorf("startup burst computed %d usage views, want 1", reads)
		}
		for _, rec := range responses {
			data := statsResult(t, rec).Data
			if data.Editions != nil || data.Usage.TodayRequests != 1 {
				t.Errorf("startup usage = %+v, editions = %+v", data.Usage, data.Editions)
			}
		}
		if n := st.storeCalls.Load(); n != 1 {
			t.Errorf("startup requests caused store calls: %d", n)
		}
	})
}

func TestStatsEmptyEditions(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		api := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, statsBubbleClock{}, handler.Options{})
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go api.RunStatsRefresher(ctx)
		synctest.Wait()
		rec := get(api.Routes(), statsPath)
		e := statsResult(t, rec).Data.Editions
		if e == nil || e.Total != 0 || e.FirstDate != nil || e.LatestDate != nil || e.Recent == nil ||
			!strings.Contains(rec.Body.String(), `"first_date": null`) || !strings.Contains(rec.Body.String(), `"latest_date": null`) {
			t.Fatalf("successful empty editions read: %s", rec.Body)
		}
	})
}

func TestStatsPreviousComparisonRepresentations(t *testing.T) {
	clk := &fakeClock{now: time.Date(2026, 12, 5, 10, 0, 0, 0, time.FixedZone("Asia/Shanghai", 8*60*60)), tz: "Asia/Shanghai"}
	usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
	event := usagestats.Event{Endpoint: "daily", Format: "json"}
	clk.now = clk.now.Add(-10 * time.Hour)
	usage.Record(event)
	clk.now = clk.now.Add(10 * time.Hour)
	for range 3 {
		usage.Record(event)
	}
	clk.now = clk.now.Add(24*time.Hour + 30*time.Minute)
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{UsageStats: usage}).Routes()
	for _, ext := range []string{".json", ".yaml"} {
		t.Run(ext, func(t *testing.T) {
			s := statsResult(t, get(mux, statsPath+ext+"?range=today")).Data.Usage.Summary
			if s.PreviousTotalRequests == nil || *s.PreviousTotalRequests != 3 ||
				s.PreviousStart == nil || s.PreviousStart.Format(time.RFC3339) != "2026-12-05T00:00:00+08:00" ||
				s.PreviousEnd == nil || s.PreviousEnd.Format(time.RFC3339) != "2026-12-05T10:30:00+08:00" {
				t.Fatalf("comparison did not survive %s encoding: %+v", ext, s)
			}
			rec := get(mux, statsPath+ext+"?range=7d")
			for _, key := range []string{"previous_total_requests", "previous_start", "previous_end"} {
				if ext == ".json" {
					key = strconv.Quote(key)
				}
				if !strings.Contains(rec.Body.String(), key+": null") {
					t.Errorf("missing explicit null for %s in %s", key, ext)
				}
			}
		})
	}
}

func TestStatsRefresherFiltersHotWordsBeforeRanking(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		clk := statsBubbleClock{}
		st := newMemStore()
		p := &swappingStatsSnapshot{}
		usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
		const removed = "removed"
		words := make([]sampler.WordEntry, 0, 12)
		for i := range 11 {
			words = append(words, sampler.WordEntry{ID: uint32(i + 1), Headword: fmt.Sprintf("word%02d", i), DailyEligible: true})
		}
		old := append(slices.Clone(words), sampler.WordEntry{ID: 12, Headword: removed, DailyEligible: true})
		p.snap.Store(sampler.NewSnapshot(1, len(old), 0, 0, "", old, nil))
		record := func() {
			for _, word := range old {
				count := 3
				if word.Headword == removed {
					count = 8
				}
				for range count {
					usage.Record(usagestats.Event{Endpoint: "dictionary_lookup", Format: "json",
						Word: &usagestats.WordHit{Headword: word.Headword}})
				}
			}
		}
		record()
		time.Sleep(24 * time.Hour)
		record()

		api := handler.New(st, p, clk, handler.Options{UsageStats: usage, StatsRefreshInterval: time.Minute})
		mux := api.Routes()
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go api.RunStatsRefresher(ctx)
		synctest.Wait()
		read := func() []usagestats.HotWord {
			return statsResult(t, get(mux, statsPath+"?range=90d")).Data.Usage.Summary.HotWords
		}
		if items := read(); len(items) != 10 || items[0].Name != removed {
			t.Fatalf("initial ranking = %v", items)
		}
		p.snap.Store(sampler.NewSnapshot(2, len(words), 0, 0, "", words, nil))
		time.Sleep(time.Minute)
		synctest.Wait()
		items := read()
		if len(items) != 10 {
			t.Fatalf("ranking after removal = %v", items)
		}
		for i, item := range items {
			if item.Name != words[i].Headword {
				t.Fatalf("rank %d after removal = %q; want %q", i, item.Name, words[i].Headword)
			}
		}

		for i := range words {
			words[i].DailyEligible = false
		}
		p.snap.Store(sampler.NewSnapshot(3, len(words), 0, 0, "", words, nil))
		time.Sleep(time.Minute)
		synctest.Wait()
		if items := read(); len(items) != 0 {
			t.Fatalf("fallback ranking = %v, want empty", items)
		}
		if calls := st.storeCalls.Load(); calls != 3 {
			t.Fatalf("store calls = %d, want 3 background editions reads only", calls)
		}
	})
}
