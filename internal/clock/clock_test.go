package clock_test

import (
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
)

func TestNewAndTimezoneResolution(t *testing.T) {
	shClk, err := clock.New("Asia/Shanghai")
	if err != nil {
		t.Fatalf("clock.New(Asia/Shanghai) unexpected error: %v", err)
	}
	if diff := cmp.Diff("Asia/Shanghai", shClk.TimezoneName()); diff != "" {
		t.Errorf("TimezoneName() mismatch (-want +got):\n%s", diff)
	}
	if got := clock.FormatUTCOffset(shClk.Now()); got != "+08:00" {
		t.Errorf("FormatUTCOffset(Asia/Shanghai) = %q, want +08:00", got)
	}

	sysClk, err := clock.New("")
	if err != nil {
		t.Fatalf("clock.New(\"\") unexpected error: %v", err)
	}
	if sysClk.TimezoneName() == "" {
		t.Error("clock.New(\"\").TimezoneName() returned empty string")
	}

	if _, err := clock.New("Invalid/Timezone_Zone"); err == nil {
		t.Error("clock.New(invalid) succeeded, want error")
	}
}

func TestFormatDateAndUTCOffset(t *testing.T) {
	west := time.FixedZone("UTC-5", -5*3600-30*60)
	ts := time.Date(2026, 11, 29, 9, 15, 0, 0, west)
	if got, want := clock.FormatDate(ts), "2026-11-29"; got != want {
		t.Errorf("FormatDate() = %q, want %q", got, want)
	}
	if got, want := clock.FormatUTCOffset(ts), "-05:30"; got != want {
		t.Errorf("FormatUTCOffset() = %q, want %q", got, want)
	}
}

func TestSecondsUntilNextMidnight(t *testing.T) {
	shLoc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("time.LoadLocation(Asia/Shanghai) failed: %v", err)
	}
	laLoc, err := time.LoadLocation("America/Los_Angeles")
	if err != nil {
		t.Fatalf("time.LoadLocation(America/Los_Angeles) failed: %v", err)
	}

	tests := []struct {
		name string
		now  time.Time
		want int
	}{
		{
			name: "shanghai_50s_before_midnight",
			now:  time.Date(2026, 11, 28, 23, 59, 10, 0, shLoc),
			want: 50,
		},
		{
			name: "los_angeles_noon",
			now:  time.Date(2026, 11, 28, 12, 0, 0, 0, laLoc),
			want: 43200,
		},
		{
			name: "utc_subsecond_floor_at_one",
			now:  time.Date(2026, 11, 28, 23, 59, 59, 900_000_000, time.UTC),
			want: 1,
		},
		{
			name: "spring_forward_shortens_local_day",
			now:  time.Date(2026, 3, 8, 0, 0, 0, 0, laLoc),
			want: 23 * 3600,
		},
		{
			name: "fall_back_lengthens_local_day",
			now:  time.Date(2026, 11, 1, 0, 0, 0, 0, laLoc),
			want: 25 * 3600,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := clock.SecondsUntilNextMidnight(tc.now)
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("SecondsUntilNextMidnight(%v) mismatch (-want +got):\n%s", tc.now, diff)
			}
		})
	}
}

func TestDateChangesAtMidnightTransitions(t *testing.T) {
	for _, tc := range []struct {
		name, timezone, utc string
		want                int
	}{
		{"midnight skipped", "America/Santiago", "2024-09-08T03:30:00Z", 30 * 60},
		{"midnight repeated, before first occurrence", "America/Havana", "2024-11-03T03:30:00Z", 30 * 60},
		{"midnight repeated, first occurrence already passed", "America/Havana", "2024-11-03T04:30:00Z", 24*3600 + 30*60},
		{"whole date skipped", "Pacific/Apia", "2011-12-30T09:30:00Z", 30 * 60},
		{"clock crosses into previous date", "Antarctica/Casey", "2010-03-04T14:30:00Z", 30 * 60},
		{"non-advancing zone bound", "Europe/London", "2040-12-31T12:00:00Z", 43200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			loc, err := time.LoadLocation(tc.timezone)
			if err != nil {
				t.Fatal(err)
			}
			utc, err := time.Parse(time.RFC3339, tc.utc)
			if err != nil {
				t.Fatal(err)
			}
			now := utc.In(loc)
			if got := clock.SecondsUntilNextMidnight(now); got != tc.want {
				t.Errorf("SecondsUntilNextMidnight(%v) = %d, want %d", now, got, tc.want)
			}
		})
	}
}
