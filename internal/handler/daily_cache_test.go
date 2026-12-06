package handler_test

import (
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

type changingSnapshot struct {
	atomic.Pointer[sampler.Snapshot]
}

func (p *changingSnapshot) Snapshot() *sampler.Snapshot { return p.Load() }

func (*changingSnapshot) SnapshotReloadFailures() uint64 { return 0 }

func TestDailyCacheKeysAndProjection(t *testing.T) {
	st := newMemStore()
	clk := &fakeClock{now: time.Date(2026, 11, 29, 23, 59, 59, 0, time.UTC), tz: "UTC"}
	provider := &changingSnapshot{}
	provider.Store(buildMemSnapshot())
	mux := handler.New(st, provider, clk, handler.Options{}).Routes()

	request := func(t *testing.T, query, date string, wantExamples int, wantVersion uint64) lexicon.Word {
		t.Helper()
		rec := get(mux, "/api/v1/daily"+query)
		var env struct {
			Data lexicon.DailyEdition
			Meta lexicon.ResponseMeta
		}
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d, body %s", query, rec.Code, rec.Body)
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
			t.Fatal(err)
		}
		if env.Data.Date != date || env.Meta.DatasetVersion != wantVersion || len(env.Data.Word.Examples) != wantExamples {
			t.Errorf("%s: got date %s, version %d, %d examples; want %s, %d, %d",
				query, env.Data.Date, env.Meta.DatasetVersion, len(env.Data.Word.Examples), date, wantVersion, wantExamples)
		}
		return env.Data.Word
	}

	request(t, "", "2026-11-29", 1, 5)
	request(t, "?examples=false", "2026-11-29", 0, 5)
	var readers sync.WaitGroup
	for range 12 {
		readers.Go(func() {
			word := request(t, "?include=ipa&ipa_variant=us&examples=true", "2026-11-29", 1, 5)
			if word.IPA == nil || word.IPA.UK != "" || word.Senses != nil {
				t.Errorf("bad cached projection: %+v", word)
			}
		})
	}
	readers.Wait()
	word := request(t, "", "2026-11-29", 1, 5)
	if word.IPA == nil || word.IPA.UK == "" || len(word.Senses) != 1 {
		t.Errorf("cached full edition was changed by a projection: %+v", word)
	}
	if got := st.dailyCalls.Load(); got != 2 {
		t.Errorf("same day: got %d store calls, want 2 (one per example setting)", got)
	}

	clk.now = clk.now.Add(time.Second)
	request(t, "", "2026-11-30", 1, 5)
	request(t, "?date=2026-11-29", "2026-11-29", 1, 5)
	if got := st.dailyCalls.Load(); got != 3 {
		t.Errorf("after rollover: got %d store calls, want 3", got)
	}
	provider.Store(sampler.NewSnapshot(6, 1, 1, 1, "", nil, nil))
	request(t, "", "2026-11-30", 1, 6)
	if got := st.dailyCalls.Load(); got != 4 {
		t.Errorf("after snapshot update: got %d store calls, want 4", got)
	}
}

func TestDailyCacheExcludesSyntheticAndFallbackResults(t *testing.T) {
	st := newMemStore()
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
	for _, date := range []string{"1999-01-01", "2026-10-15"} {
		for range 2 {
			if rec := get(mux, "/api/v1/daily?date="+date); rec.Code != http.StatusOK {
				t.Fatalf("%s: unexpected status %d", date, rec.Code)
			}
		}
	}
	if got := st.dailyCalls.Load(); got != 4 {
		t.Errorf("got %d store calls, want 4 for uncached dates", got)
	}
}

func TestDailyCacheEvictsOldKeys(t *testing.T) {
	st := newMemStore()
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, fakeClock{now: now, tz: "UTC"}, handler.Options{}).Routes()
	for i := range 33 {
		date := now.AddDate(0, 0, -i).Format("2006-01-02")
		if rec := get(mux, "/api/v1/daily?date="+date); rec.Code != http.StatusOK {
			t.Fatalf("%s: unexpected status %d", date, rec.Code)
		}
	}
	get(mux, "/api/v1/daily?date=2026-11-05")
	if got := st.dailyCalls.Load(); got != 33 {
		t.Errorf("most recently inserted key had a cache miss: %d store calls", got)
	}
	get(mux, "/api/v1/daily?date=2026-12-07")
	if got := st.dailyCalls.Load(); got != 34 {
		t.Errorf("oldest key was not evicted: %d store calls", got)
	}
}
