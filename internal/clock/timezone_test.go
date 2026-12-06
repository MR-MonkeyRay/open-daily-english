package clock

import (
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func TestDetectTimezoneNamePreservesNamedLocation(t *testing.T) {
	for _, tc := range []struct {
		name string
		loc  *time.Location
		want string
	}{
		{name: "UTC", loc: time.UTC, want: "UTC"},
		{name: "named half-hour zone", loc: time.FixedZone("Australia/Adelaide", 9*3600+30*60), want: "Australia/Adelaide"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := detectTimezoneName(tc.loc); got != tc.want {
				t.Errorf("detectTimezoneName(%v) = %q, want %q", tc.loc, got, tc.want)
			}
		})
	}
}

func TestDetectTimezoneNameUsesHostTimezoneFile(t *testing.T) {
	raw, err := os.ReadFile("/etc/timezone")
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrPermission) {
		t.Skipf("/etc/timezone unavailable: %v", err)
	}
	if err != nil {
		t.Fatalf("os.ReadFile(/etc/timezone) error = %v, want nil", err)
	}
	want := strings.TrimSpace(string(raw))
	if want == "" {
		t.Skip("/etc/timezone is empty")
	}

	loc := time.FixedZone("", -90*60)
	if got := detectTimezoneName(loc); got != want {
		t.Errorf("detectTimezoneName(unnamed zone) = %q, want %q", got, want)
	}
}
