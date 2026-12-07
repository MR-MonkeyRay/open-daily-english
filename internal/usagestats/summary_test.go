package usagestats

import (
	"testing"
	"time"
)

func TestWindowShapesAllRanges(t *testing.T) {
	loc := mustLocation(t, "America/New_York")
	now := time.Date(2026, 12, 6, 10, 25, 0, 0, loc) // Sunday.
	tests := []struct {
		name, granularity string
		points            int
		start             string
	}{
		{"24h", "hour", 24, "2026-12-05T11:00:00-05:00"},
		{"3d", "hour", 72, "2026-12-03T11:00:00-05:00"},
		{"today", "hour", 11, "2026-12-06T00:00:00-05:00"},
		{"7d", "day", 7, "2026-11-30T00:00:00-05:00"},
		{"14d", "day", 14, "2026-11-23T00:00:00-05:00"},
		{"30d", "day", 30, "2026-11-07T00:00:00-05:00"},
		{"90d", "day", 90, "2026-09-08T00:00:00-04:00"},
		{"180d", "day", 180, "2026-06-10T00:00:00-04:00"},
		{"1y", "day", 365, "2025-12-07T00:00:00-05:00"},
		{"week", "day", 7, "2026-11-30T00:00:00-05:00"},
		{"month", "day", 6, "2026-12-01T00:00:00-05:00"},
		{"year", "day", 340, "2026-01-01T00:00:00-05:00"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			w, ok := makeWindow(tc.name, now)
			if !ok {
				t.Fatal("range rejected")
			}
			if w.granularity != tc.granularity || len(w.points) != tc.points || len(w.previous) != tc.points {
				t.Fatalf("window = %s/%d/%d, want %s/%d/%d", w.granularity, len(w.points), len(w.previous), tc.granularity, tc.points, tc.points)
			}
			if got := w.points[0].Format(time.RFC3339); got != tc.start {
				t.Fatalf("start = %s, want %s", got, tc.start)
			}
			if !w.previous[len(w.previous)-1].Before(w.points[0]) {
				t.Fatal("previous window overlaps current")
			}
		})
	}
}

func TestCalendarBoundaryRanges(t *testing.T) {
	loc := mustLocation(t, "UTC")
	tests := []struct {
		name      string
		now       time.Time
		rangeName string
		points    int
	}{
		{"monday week", time.Date(2026, 12, 7, 1, 0, 0, 0, loc), "week", 1},
		{"first month", time.Date(2026, 12, 1, 1, 0, 0, 0, loc), "month", 1},
		{"jan first", time.Date(2026, 1, 1, 1, 0, 0, 0, loc), "year", 1},
		{"leap year end", time.Date(2028, 12, 31, 1, 0, 0, 0, loc), "year", 366},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			w, ok := makeWindow(tc.rangeName, tc.now)
			if !ok || len(w.points) != tc.points {
				t.Fatalf("points = %d, want %d", len(w.points), tc.points)
			}
		})
	}
}

func TestDSTHourIteration(t *testing.T) {
	loc := mustLocation(t, "America/New_York")
	tests := []struct {
		name string
		now  time.Time
		want int
	}{
		{"spring forward", time.Date(2026, 3, 8, 23, 30, 0, 0, loc), 23},
		{"fall back", time.Date(2026, 11, 1, 23, 30, 0, 0, loc), 25},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			w, ok := makeWindow("today", tc.now)
			if !ok || len(w.points) != tc.want {
				t.Fatalf("points = %d, want %d", len(w.points), tc.want)
			}
		})
	}
}

func TestHalfHourDSTHourIteration(t *testing.T) {
	loc := mustLocation(t, "Australia/Lord_Howe")
	spring := time.Date(2026, 10, 4, 2, 45, 0, 0, loc)
	if got := hourStart(spring).Format(time.RFC3339); got != "2026-10-04T02:30:00+11:00" {
		t.Fatalf("spring hour start = %s", got)
	}
	points := hourPointsBetween(dayStart(spring), hourStart(time.Date(2026, 10, 4, 23, 45, 0, 0, loc)))
	if len(points) != 24 {
		t.Fatalf("spring local clock buckets = %d, want 24", len(points))
	}
	fall := time.Date(2026, 4, 5, 1, 45, 0, 0, loc)
	if got := hourStart(fall).Format(time.RFC3339); got != "2026-04-05T01:30:00+10:30" {
		t.Fatalf("fall hour start = %s", got)
	}
}

func TestAddLocalDaysSkipsNonexistentCivilDate(t *testing.T) {
	loc := mustLocation(t, "Pacific/Apia")
	dec29 := dayStart(time.Date(2011, 12, 29, 12, 0, 0, 0, loc))
	dec31 := addLocalDays(dec29, 1)
	if got := dec31.Format(time.DateOnly); got != "2011-12-31" {
		t.Fatalf("forward day = %s, want 2011-12-31", got)
	}
	if got := addLocalDays(dec31, -1).Format(time.DateOnly); got != "2011-12-29" {
		t.Fatalf("backward day = %s, want 2011-12-29", got)
	}
}

func TestSummarizeCountsSortsAndThresholds(t *testing.T) {
	loc := mustLocation(t, "Asia/Shanghai")
	now := time.Date(2026, 12, 6, 10, 30, 0, 0, loc)
	h1 := &bucket{RandomCEFR: map[string]uint64{"B1": 2}, RandomTag: map[string]uint64{"cet4": 2}, Words: map[string]wordCount{"alpha": {Count: 2, CEFR: "A1"}}}
	h1.Requests[3][0] = 2
	h2 := &bucket{RandomCEFR: map[string]uint64{"B1": 1, "C1": 9}, RandomTag: map[string]uint64{"cet4": 1}, Words: map[string]wordCount{"alpha": {Count: 1, CEFR: "A1"}}}
	h2.Requests[0][1] = 1
	first := now.Add(-time.Hour).Truncate(time.Hour)
	s := Snapshot{
		hours:    map[string]*bucket{first.Format(time.RFC3339): h1, first.Add(time.Hour).Format(time.RFC3339): h2},
		days:     map[string]*dayBucket{now.Format(time.DateOnly): {FirstHour: first}},
		timezone: "Asia/Shanghai", enabled: true, persistence: PersistenceMemory,
		retentionDays: 400, hourlyRetentionHours: 168,
	}
	got := s.Summarize("24h", now)
	if got == nil || got.TotalRequests != 3 {
		t.Fatalf("total = %v", got)
	}
	if len(got.ByEndpoint) != 2 || got.ByEndpoint[0].Name != "random_words" || got.ByEndpoint[0].Count != 2 {
		t.Fatalf("by_endpoint = %#v", got.ByEndpoint)
	}
	if len(got.HotFilters.CEFR) != 1 || got.HotFilters.CEFR[0] != (NameCount{Name: "B1", Count: 3}) {
		t.Fatalf("hot cefr = %#v", got.HotFilters.CEFR)
	}
	if len(got.HotWords) != 1 || got.HotWords[0].Name != "alpha" || got.HotWords[0].Count != 3 || got.HotWords[0].CEFR == nil || *got.HotWords[0].CEFR != "A1" {
		t.Fatalf("hot words = %#v", got.HotWords)
	}
	if got.HourOfDay[9] != 2 || got.HourOfDay[10] != 1 {
		t.Fatalf("hour_of_day = %#v", got.HourOfDay)
	}
}

func TestCoverageEdgesAndPreviousNull(t *testing.T) {
	loc := mustLocation(t, "UTC")
	now := time.Date(2026, 12, 6, 10, 30, 0, 0, loc)
	first := now.AddDate(0, 0, -500)
	s := Snapshot{
		hours: map[string]*bucket{}, days: map[string]*dayBucket{}, timezone: "UTC", enabled: true,
		firstCollectedAt: first, retentionDays: 400, hourlyRetentionHours: 144,
	}
	// firstCollection is deliberately older than both retention boundaries.
	s.days[first.Format(time.DateOnly)] = &dayBucket{FirstHour: first}

	hourInside := hoursBefore(hourStart(now), 143)
	h := &bucket{}
	h.Requests[0][0] = 2
	s.hours[hourInside.Format(time.RFC3339)] = h
	hourSummary := s.Summarize("3d", now)
	if hourSummary.Series[0].Count == nil || *hourSummary.Series[0].Count != 0 {
		t.Fatalf("inside hour = %#v, want zero", hourSummary.Series[0].Count)
	}
	if hourSummary.PreviousTotalRequests == nil || *hourSummary.PreviousTotalRequests != 2 {
		t.Fatalf("previous hour total = %#v, want 2", hourSummary.PreviousTotalRequests)
	}

	// With a shorter effective retention, the first current bucket is outside.
	s.hourlyRetentionHours = 71
	hourSummary = s.Summarize("3d", now)
	if hourSummary.Series[0].Count != nil {
		t.Fatalf("outside hour = %#v, want null", hourSummary.Series[0].Count)
	}
	if hourSummary.PreviousTotalRequests != nil {
		t.Fatalf("previous hour = %#v, want null", hourSummary.PreviousTotalRequests)
	}

	dayInside := dayStart(now).AddDate(0, 0, -399)
	d := &dayBucket{FirstHour: dayInside}
	d.Requests[0][0] = 3
	s.days[dayInside.Format(time.DateOnly)] = d
	daySummary := s.Summarize("1y", now)
	if daySummary.Series[0].Count == nil {
		t.Fatal("inside day is null")
	}
	if daySummary.PreviousTotalRequests != nil {
		t.Fatal("1y previous should exceed day retention")
	}
	s.retentionDays = 364
	daySummary = s.Summarize("1y", now)
	if daySummary.Series[0].Count != nil {
		t.Fatal("day ending at the coverage boundary should be null")
	}
	s.retentionDays = 400

	// Move coverage into the first series bucket: containing bucket stays counted.
	s.days = map[string]*dayBucket{
		now.Format(time.DateOnly): {FirstHour: dayStart(now).Add(5 * time.Hour)},
	}
	s.firstCollectedAt = dayStart(now).Add(5 * time.Hour)
	today := s.Summarize("today", now)
	for i, point := range today.Series {
		if (i < 5) != (point.Count == nil) {
			t.Fatalf("point %d null = %v", i, point.Count == nil)
		}
	}
	seven := s.Summarize("7d", now)
	if seven.Series[len(seven.Series)-1].Count == nil {
		t.Fatal("day containing first collection should not be null")
	}
}

func TestEmptySnapshotNullsAndDefaultRange(t *testing.T) {
	now := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	s := Snapshot{hours: map[string]*bucket{}, days: map[string]*dayBucket{}, timezone: "UTC", enabled: true, retentionDays: 400, hourlyRetentionHours: 168}
	if s.Since(now) != nil {
		t.Fatal("empty since should be nil")
	}
	got := s.Summarize("", now)
	if got.Range != "7d" || got.PreviousTotalRequests != nil {
		t.Fatalf("summary = %#v", got)
	}
	for _, point := range got.Series {
		if point.Count != nil {
			t.Fatal("empty snapshot series should be null")
		}
	}
	if s.Summarize("bad", now) != nil {
		t.Fatal("unknown range accepted")
	}
	s.enabled = false
	if s.Summarize("7d", now) != nil {
		t.Fatal("disabled summary should be nil")
	}
}

func mustLocation(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("load location: %v", err)
	}
	return loc
}
