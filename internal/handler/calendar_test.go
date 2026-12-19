package handler_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

func newCalendarFixture(t *testing.T) (*memStore, http.Handler) {
	t.Helper()
	shLoc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("LoadLocation failed: %v", err)
	}
	st := newMemStore()
	st.calendarDays = []lexicon.CalendarDay{
		{Date: "2026-11-20", Word: "pragmatic", CEFR: "B2", ZH: "务实的"},
		{Date: "2026-11-30", Word: "=SUM(A1)", ZH: "公式, 注入"},
		{Date: "2026-12-01", Word: "ephemeral", CEFR: "C1", ZH: "短暂的"},
		{Date: "2026-12-05", Word: "serendipity", CEFR: "C1", ZH: "机缘巧合"},
		{Date: "2026-12-06", Word: "resilience", CEFR: "B2", ZH: "韧性"},
		// A row dated after the server's today (clock skew) stays hidden.
		{Date: "2026-12-07", Word: "tomorrow"},
	}
	clk := fakeClock{now: time.Date(2026, 12, 6, 12, 0, 0, 0, shLoc), tz: "Asia/Shanghai"}
	return st, handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
}

type calendarEnvelope struct {
	Data lexicon.DailyCalendar `json:"data"`
	Meta lexicon.ResponseMeta  `json:"meta"`
}

func TestDailyCalendarMonths(t *testing.T) {
	st, mux := newCalendarFixture(t)
	days := st.calendarDays

	for _, tc := range []struct {
		name, path string
		wantArgs   []string
		wantDays   []lexicon.CalendarDay
		wantWarmUp bool
	}{
		{
			name:       "default_current_month_warms_up_today",
			path:       "/api/v1/daily/calendar",
			wantArgs:   []string{"2026-12-01", "2026-12-06", "2026-12-06"},
			wantDays:   days[2:5],
			wantWarmUp: true,
		},
		{
			name:       "explicit_current_month",
			path:       "/api/v1/daily/calendar?month=2026-12",
			wantArgs:   []string{"2026-12-01", "2026-12-06", "2026-12-06"},
			wantDays:   days[2:5],
			wantWarmUp: true,
		},
		{
			name:     "past_month_ends_on_its_last_day",
			path:     "/api/v1/daily/calendar?month=2026-11",
			wantArgs: []string{"2026-11-01", "2026-11-30", "2026-12-06"},
			wantDays: days[0:2],
		},
		{
			name:     "leap_february",
			path:     "/api/v1/daily/calendar?month=2024-02",
			wantArgs: []string{"2024-02-01", "2024-02-29", "2026-12-06"},
			wantDays: []lexicon.CalendarDay{},
		},
		{
			name:     "common_february",
			path:     "/api/v1/daily/calendar?month=%202026-02%20",
			wantArgs: []string{"2026-02-01", "2026-02-28", "2026-12-06"},
			wantDays: []lexicon.CalendarDay{},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := st.dailyCalls.Load()
			rec := get(mux, tc.path)
			if rec.Code != http.StatusOK {
				t.Fatalf("GET %s status = %d, body %s", tc.path, rec.Code, rec.Body)
			}
			if got := rec.Header().Get("Cache-Control"); got != "public, max-age=60, s-maxage=600" {
				t.Errorf("Cache-Control = %q, want public, max-age=60, s-maxage=600", got)
			}
			if rec.Header().Get("ETag") == "" {
				t.Error("ETag missing")
			}
			if !slices.Equal(st.calendarArgs, tc.wantArgs) {
				t.Errorf("store args = %v, want %v", st.calendarArgs, tc.wantArgs)
			}
			if warmed := st.dailyCalls.Load() > before; warmed != tc.wantWarmUp {
				t.Errorf("warmed up today = %t, want %t", warmed, tc.wantWarmUp)
			}

			var env calendarEnvelope
			if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
				t.Fatalf("json.Unmarshal: %v", err)
			}
			want := lexicon.DailyCalendar{
				Month:     tc.wantArgs[0][:7],
				FirstDate: "2026-11-20",
				LastDate:  "2026-12-06",
				Days:      tc.wantDays,
			}
			if diff := gocmp.Diff(want, env.Data); diff != "" {
				t.Errorf("calendar mismatch (-want +got):\n%s", diff)
			}
			if env.Meta.Count != len(tc.wantDays) || env.Meta.ServerDate != "2026-12-06" {
				t.Errorf("meta = %+v, want count %d and server date 2026-12-06", env.Meta, len(tc.wantDays))
			}
			// Empty months still carry an array so clients can iterate without a nil check.
			if len(tc.wantDays) == 0 && !strings.Contains(rec.Body.String(), `"days": []`) {
				t.Errorf("empty month body = %s, want \"days\": []", rec.Body)
			}
		})
	}
}

func TestDailyCalendarEmptyStoreOmitsBounds(t *testing.T) {
	st, mux := newCalendarFixture(t)
	st.calendarDays = nil
	rec := get(mux, "/api/v1/daily/calendar")
	var env calendarEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("GET calendar = %d %s (%v)", rec.Code, rec.Body, err)
	}
	if strings.Contains(rec.Body.String(), "first_date") || env.Data.Days == nil || len(env.Data.Days) != 0 {
		t.Errorf("empty calendar body = %s, want no bounds and an empty days array", rec.Body)
	}
}

func TestDailyCalendarFormats(t *testing.T) {
	_, mux := newCalendarFixture(t)

	csvRec := get(mux, "/api/v1/daily/calendar.csv?month=2026-11")
	wantCSV := "date,word,cefr,zh_def\n2026-11-20,pragmatic,B2,务实的\n2026-11-30,'=SUM(A1),,\"公式, 注入\"\n"
	if csvRec.Code != http.StatusOK || csvRec.Body.String() != wantCSV ||
		!strings.HasPrefix(csvRec.Header().Get("Content-Type"), "text/csv") {
		t.Errorf("CSV = %d %q %q, want %q", csvRec.Code, csvRec.Header().Get("Content-Type"), csvRec.Body, wantCSV)
	}

	yamlRec := get(mux, "/api/v1/daily/calendar?month=2026-11&format=yml")
	if yamlRec.Code != http.StatusOK || !strings.Contains(yamlRec.Body.String(), "month: 2026-11\n") ||
		!strings.Contains(yamlRec.Body.String(), "first_date: \"2026-11-20\"") {
		t.Errorf("YAML = %d %s", yamlRec.Code, yamlRec.Body)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/daily/calendar", nil)
	req.Header.Set("Accept", "text/markdown")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotAcceptable {
		t.Errorf("Accept: text/markdown status = %d, want 406", rec.Code)
	}
}

func TestDailyCalendarRejectsBadQueries(t *testing.T) {
	st, mux := newCalendarFixture(t)
	const monthDetail = "month must be YYYY-MM not exceeding server local month"
	for _, tc := range []struct{ path, title, detail string }{
		{"/api/v1/daily/calendar?month=2027-01", "Invalid Month Parameter", monthDetail},
		{"/api/v1/daily/calendar?month=2026-13", "Invalid Month Parameter", monthDetail},
		{"/api/v1/daily/calendar?month=2026-1", "Invalid Month Parameter", monthDetail},
		{"/api/v1/daily/calendar?month=2026-12-01", "Invalid Month Parameter", monthDetail},
		{"/api/v1/daily/calendar?month=Dec", "Invalid Month Parameter", monthDetail},
		{"/api/v1/daily/calendar?days=7", "Invalid Query Parameter", `unknown query parameter "days"`},
		{"/api/v1/daily/calendar?format=xml", "Unsupported Format", `unsupported format parameter: "xml"`},
		{"/api/v1/daily/calendar.md", "Unsupported Format", `unsupported format parameter: ".md"`},
	} {
		t.Run(tc.path, func(t *testing.T) {
			st.calendarArgs = nil
			checkProblem(t, get(mux, tc.path), http.StatusBadRequest, tc.title, tc.detail)
			if st.calendarArgs != nil {
				t.Errorf("store queried for a rejected request: %v", st.calendarArgs)
			}
		})
	}

	unready := handler.New(st, memSnapProvider{}, fakeClock{now: time.Now(), tz: "UTC"}, handler.Options{}).Routes()
	checkProblem(t, get(unready, "/api/v1/daily/calendar"), http.StatusServiceUnavailable,
		"Dataset Not Ready", "The service is temporarily unavailable.")
}

func TestDailyCalendarErrors(t *testing.T) {
	st, mux := newCalendarFixture(t)
	logs := captureLogs(t)

	// A failed warm-up is logged; the stored editions are still listed.
	want := get(mux, "/api/v1/daily/calendar").Body.String()
	st.dailyErr = errors.New("daily materialization denied")
	got := get(mux, "/api/v1/daily/calendar")
	if got.Code != http.StatusOK || got.Body.String() != want {
		t.Errorf("calendar after failed warm-up = %d %s, want 200 %s", got.Code, got.Body, want)
	}
	if !strings.Contains(logs.String(), `"msg":"Daily calendar warm-up failed"`) ||
		!strings.Contains(logs.String(), `"error":"daily materialization denied"`) {
		t.Errorf("warm-up failure log = %s", logs)
	}

	logs.Reset()
	cause := errors.New("db-b1.internal: SELECT from daily_editions failed")
	st.calendarErr = cause
	rec := get(mux, "/api/v1/daily/calendar?month=2026-11")
	checkProblem(t, rec, http.StatusInternalServerError, "Calendar Query Error", "An internal error occurred.")
	if !strings.Contains(logs.String(), `"operation":"daily calendar query"`) ||
		!strings.Contains(logs.String(), cause.Error()) {
		t.Errorf("query failure log = %s", logs)
	}
}
