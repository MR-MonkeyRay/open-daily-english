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
	return NewHost(), nil
}

// NewHost returns a Host bound to the current process local timezone.
func NewHost() *Host {
	now := time.Now()
	loc := now.Location()
	return &Host{
		loc:    loc,
		tzName: detectTimezoneName(loc),
	}
}

// NewFixedLocation returns a Host bound to loc for deterministic testing.
func NewFixedLocation(loc *time.Location) *Host {
	return &Host{
		loc:    loc,
		tzName: loc.String(),
	}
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
	return t.Format("2006-01-02")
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

// SecondsUntilNextMidnight returns the remaining seconds (>= 1) until local 00:00:00 tomorrow.
func SecondsUntilNextMidnight(now time.Time) int {
	y, m, d := now.Date()
	nextMidnight := time.Date(y, m, d+1, 0, 0, 0, 0, now.Location())
	sec := int(nextMidnight.Sub(now).Seconds())
	if sec < 1 {
		return 1
	}
	return sec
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
