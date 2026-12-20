package handler_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
)

type fakeClock struct {
	now time.Time
	tz  string
}

func (f fakeClock) Now() time.Time       { return f.now }
func (f fakeClock) TimezoneName() string { return f.tz }

func checkClose(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Errorf("Close() failed: %v", err)
	}
}

func mustOpenStore(t *testing.T, port string) *store.MySQL {
	t.Helper()
	dsn := fmt.Sprintf("ode_api_ro:api_pass_test@tcp(127.0.0.1:%s)/open_daily_english?charset=utf8mb4&parseTime=true&loc=UTC", port)
	db, err := store.NewMySQL(dsn, 10, 5, 15*time.Minute)
	if err != nil {
		t.Fatalf("store.NewMySQL() failed: %v", err)
	}
	t.Cleanup(func() { checkClose(t, db.Close()) })
	return db
}

// TestLiveEndToEndAndHotSwap uses the database populated by ode-etl in seed mode.
func TestLiveEndToEndAndHotSwap(t *testing.T) {
	port := os.Getenv("TEST_MYSQL_PORT")
	if port == "" {
		t.Skip("TEST_MYSQL_PORT not set; skipping live MySQL integration test")
	}

	db := mustOpenStore(t, port)
	shLoc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("time.LoadLocation(Asia/Shanghai) failed: %v", err)
	}
	clk := fakeClock{
		now: time.Date(2026, 11, 29, 10, 0, 0, 0, shLoc),
		tz:  "Asia/Shanghai",
	}

	ctx := context.Background()
	mgr := store.NewReloader(db, clk, "test-salt", time.Minute)
	if err := mgr.Init(ctx); err != nil {
		t.Fatalf("mgr.Init() failed: %v", err)
	}
	initialVer := mgr.Snapshot().Version

	api := handler.New(db, mgr, clk, handler.Options{Salt: "test-salt", RateLimitEnabled: false})
	srv := httptest.NewServer(api.Routes())
	defer srv.Close()

	for _, f := range formatter.AllFormats {
		t.Run("daily_format_"+f, func(t *testing.T) {
			url := srv.URL + "/api/v1/daily?format=" + f
			resp, err := http.Get(url)
			if err != nil {
				t.Fatalf("http.Get(%q) failed: %v", url, err)
			}
			defer func() { checkClose(t, resp.Body.Close()) }()

			if resp.StatusCode != http.StatusOK {
				t.Errorf("GET /api/v1/daily?format=%s status = %d, want %d", f, resp.StatusCode, http.StatusOK)
			}
			if gotVary := resp.Header.Get("Vary"); gotVary != "Accept" {
				t.Errorf("GET /api/v1/daily?format=%s Header[Vary] = %q, want %q", f, gotVary, "Accept")
			}
			if f == formatter.FormatJSON {
				gotCC := resp.Header.Get("Cache-Control")
				wantCC := "public, max-age=60, s-maxage=600"
				if gotCC != wantCC {
					t.Errorf("GET /api/v1/daily Header[Cache-Control] = %q, want %q", gotCC, wantCC)
				}
			}
		})
	}

	statusTests := []struct {
		name       string
		path       string
		wantStatus int
	}{
		{
			name:       "future_date_rejected",
			path:       "/api/v1/daily?date=2026-12-05",
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "unknown_param_rejected",
			path:       "/api/v1/words/random?foo=bar",
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "word_lookup_svg_extension",
			path:       "/api/v1/words/serendipity.svg",
			wantStatus: http.StatusOK,
		},
		{
			name:       "missing_word_returns_404",
			path:       "/api/v1/words/nonexistentzzword",
			wantStatus: http.StatusNotFound,
		},
	}

	for _, tc := range statusTests {
		t.Run(tc.name, func(t *testing.T) {
			resp, err := http.Get(srv.URL + tc.path)
			if err != nil {
				t.Fatalf("http.Get(%q) failed: %v", tc.path, err)
			}
			checkClose(t, resp.Body.Close())
			if resp.StatusCode != tc.wantStatus {
				t.Errorf("GET %q status = %d, want %d", tc.path, resp.StatusCode, tc.wantStatus)
			}
		})
	}

	t.Run("random_words_unseeded_no_store", func(t *testing.T) {
		resp, err := http.Get(srv.URL + "/api/v1/words/random?pool=all&count=5&cefr=B2,C1")
		if err != nil {
			t.Fatalf("http.Get(/api/v1/words/random) failed: %v", err)
		}
		defer func() { checkClose(t, resp.Body.Close()) }()

		if gotCC := resp.Header.Get("Cache-Control"); gotCC != "no-store" {
			t.Errorf("GET /api/v1/words/random Header[Cache-Control] = %q, want %q", gotCC, "no-store")
		}
		var env struct {
			Data []lexicon.Word       `json:"data"`
			Meta lexicon.ResponseMeta `json:"meta"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
			t.Fatalf("json.Decode() failed: %v", err)
		}
		if got := len(env.Data); got != 5 {
			t.Errorf("len(GET /api/v1/words/random?count=5) = %d, want 5", got)
		}
		for _, w := range env.Data {
			if !strings.EqualFold(w.CEFR, "B2") && !strings.EqualFold(w.CEFR, "C1") {
				t.Errorf("sampled word %q CEFR = %q, want B2 or C1", w.Word, w.CEFR)
			}
		}
	})

	t.Run("zero_downtime_atomic_hot_swap", func(t *testing.T) {
		rwDSN := fmt.Sprintf("ode_etl_rw:etl_pass_test@tcp(127.0.0.1:%s)/open_daily_english?charset=utf8mb4&parseTime=true&loc=UTC", port)
		rwDB, err := sql.Open("mysql", rwDSN)
		if err != nil {
			t.Fatalf("sql.Open(rwDSN) failed: %v", err)
		}
		defer func() { checkClose(t, rwDB.Close()) }()

		if _, err := rwDB.Exec("UPDATE dataset_meta SET version = version + 1 WHERE id = 1"); err != nil {
			t.Fatalf("UPDATE dataset_meta failed: %v", err)
		}
		if gotSwapped := mgr.CheckAndReloadOnce(ctx); !gotSwapped {
			t.Errorf("mgr.CheckAndReloadOnce() = %v, want true", gotSwapped)
		}
		if gotVer, wantVer := mgr.Snapshot().Version, initialVer+1; gotVer != wantVer {
			t.Errorf("mgr.Snapshot().Version = %d, want %d", gotVer, wantVer)
		}
	})

	t.Run("rate_limit_disabled_by_default_and_opt_in_supported", func(t *testing.T) {
		resp, err := http.Get(srv.URL + "/api/v1/meta")
		if err != nil {
			t.Fatalf("http.Get(/api/v1/meta) failed: %v", err)
		}
		checkClose(t, resp.Body.Close())
		if got := resp.Header.Get("RateLimit-Limit"); got != "" {
			t.Errorf("default disabled limiter emitted RateLimit-Limit = %q, want empty", got)
		}

		optInAPI := handler.New(db, mgr, clk, handler.Options{
			Salt:             "test-salt",
			RateLimitEnabled: true,
			RateLimitRPS:     1,
			RateLimitBurst:   1,
		})
		optInSrv := httptest.NewServer(optInAPI.Routes())
		defer optInSrv.Close()

		r1, err := http.Get(optInSrv.URL + "/api/v1/meta")
		if err != nil {
			t.Fatalf("first opt-in request failed: %v", err)
		}
		checkClose(t, r1.Body.Close())
		if r1.StatusCode != http.StatusOK || r1.Header.Get("RateLimit-Limit") != "1" {
			t.Errorf("first opt-in response = (%d, %q), want (200, \"1\")", r1.StatusCode, r1.Header.Get("RateLimit-Limit"))
		}

		r2, err := http.Get(optInSrv.URL + "/api/v1/meta")
		if err != nil {
			t.Fatalf("second opt-in request failed: %v", err)
		}
		checkClose(t, r2.Body.Close())
		if r2.StatusCode != http.StatusTooManyRequests {
			t.Errorf("second opt-in status = %d, want %d", r2.StatusCode, http.StatusTooManyRequests)
		}
	})
}
