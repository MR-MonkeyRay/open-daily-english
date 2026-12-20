// Package clock provides local timezone resolution and midnight rollover utilities.
package clock

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Host reads the authoritative clock for daily edition rollover.
type Host struct {
	loc    *time.Location
	tzName string
}

// New returns a Host bound to timezone (IANA name), or the system local timezone if empty.
func New(timezone string) (*Host, error) {
	if tz := strings.TrimSpace(timezone); tz != "" {
		loc, err := time.LoadLocation(tz)
		if err != nil {
			return nil, fmt.Errorf("load timezone %q: %w", tz, err)
		}
		return &Host{
			loc:    loc,
			tzName: tz,
		}, nil
	}
	now := time.Now()
	loc := now.Location()
	return &Host{
		loc:    loc,
		tzName: detectTimezoneName(loc),
	}, nil
}

// Now returns the current time in the host's configured location.
func (h *Host) Now() time.Time {
	return time.Now().In(h.loc)
}

// TimezoneName returns the resolved IANA timezone identifier or UTC offset label.
func (h *Host) TimezoneName() string {
	return h.tzName
}

// FormatDate formats t as an ISO-8601 calendar date (YYYY-MM-DD) in t's location.
func FormatDate(t time.Time) string {
	return t.Format(time.DateOnly)
}

// FormatUTCOffset formats t's timezone offset as "+HH:MM" or "-HH:MM".
func FormatUTCOffset(t time.Time) string {
	_, offsetSec := t.Zone()
	sign := "+"
	if offsetSec < 0 {
		sign = "-"
		offsetSec = -offsetSec
	}
	hours := offsetSec / 3600
	mins := (offsetSec % 3600) / 60
	return fmt.Sprintf("%s%02d:%02d", sign, hours, mins)
}

// NextRollover returns the exact instant of the next local calendar date
// change, including changes at timezone offset transitions.
func NextRollover(now time.Time) time.Time {
	y, m, d := now.Date()
	tomorrow := time.Date(y, m, d+1, 0, 0, 0, 0, time.UTC)
	for at := now; ; {
		_, offset := at.Zone()
		next := tomorrow.Add(-time.Duration(offset) * time.Second)
		_, end := at.ZoneBounds()
		// Extrapolated zone bounds can end at or before at on a leap year's last day.
		if end.IsZero() || !end.After(at) || next.Before(end) {
			return next.In(now.Location())
		}
		ey, em, ed := end.Date()
		if ey != y || em != m || ed != d {
			return end.In(now.Location())
		}
		at = end
	}
}

// SecondsUntilNextMidnight returns the remaining seconds (>= 1) until
// the next local calendar date change, including changes at offset transitions.
func SecondsUntilNextMidnight(now time.Time) int {
	return max(1, int(NextRollover(now).Sub(now).Seconds()))
}

func detectTimezoneName(loc *time.Location) string {
	if name := loc.String(); name != "" && name != "Local" {
		return name
	}
	if raw, err := os.ReadFile("/etc/timezone"); err == nil {
		if tz := strings.TrimSpace(string(raw)); tz != "" {
			return tz
		}
	}
	if target, err := filepath.EvalSymlinks("/etc/localtime"); err == nil {
		const marker = "zoneinfo/"
		if idx := strings.Index(target, marker); idx >= 0 {
			if tz := target[idx+len(marker):]; tz != "" {
				return tz
			}
		}
	}
	return "Local (" + FormatUTCOffset(time.Now().In(loc)) + ")"
}
