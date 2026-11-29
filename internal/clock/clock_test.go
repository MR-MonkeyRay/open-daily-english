package clock_test

import (
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
)

func mustLoadLocation(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("time.LoadLocation(%q) failed: %v", name, err)
	}
	return loc
}

func TestSecondsUntilNextMidnight(t *testing.T) {
	shanghai := mustLoadLocation(t, "Asia/Shanghai")
	losAngeles := mustLoadLocation(t, "America/Los_Angeles")

	tests := []struct {
		name       string
		now        time.Time
		wantSec    int
		wantOffset string
	}{
		{
			name:       "shanghai_50s_before_midnight",
			now:        time.Date(2026, 11, 28, 23, 59, 10, 0, shanghai),
			wantSec:    50,
			wantOffset: "+08:00",
		},
		{
			name:       "los_angeles_noon",
			now:        time.Date(2026, 11, 28, 12, 0, 0, 0, losAngeles),
			wantSec:    43200,
			wantOffset: "-08:00",
		},
		{
			name:       "utc_subsecond_floor_at_one",
			now:        time.Date(2026, 11, 28, 23, 59, 59, 900_000_000, time.UTC),
			wantSec:    1,
			wantOffset: "+00:00",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := clock.SecondsUntilNextMidnight(tc.now); got != tc.wantSec {
				t.Errorf("SecondsUntilNextMidnight(%v) = %d, want %d", tc.now, got, tc.wantSec)
			}
			if got := clock.FormatUTCOffset(tc.now); got != tc.wantOffset {
				t.Errorf("FormatUTCOffset(%v) = %q, want %q", tc.now, got, tc.wantOffset)
			}
		})
	}
}
