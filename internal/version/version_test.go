package version

import (
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
)

func TestCurrent(t *testing.T) {
	const wantVer = "dev"
	info := Current()
	if diff := cmp.Diff(wantVer, info.Version); diff != "" {
		t.Errorf("Current().Version mismatch (-want +got):\n%s", diff)
	}
	if info.GoVersion == "" || info.Platform == "" {
		t.Errorf("Current() missing runtime metadata: %+v", info)
	}
	if got := info.String(); !strings.Contains(got, wantVer) {
		t.Errorf("Info.String() = %q, want substring %q", got, wantVer)
	}
}

func TestInfoString(t *testing.T) {
	info := Info{
		Version:   "v1.2.3",
		GitCommit: "0123456789ab",
		BuildTime: "2026-11-29T12:00:00Z",
		GoVersion: "go1.27.4",
		Platform:  "linux/amd64",
	}
	const want = "open-daily-english v1.2.3 (commit=0123456789ab, built=2026-11-29T12:00:00Z, go=go1.27.4, platform=linux/amd64)"
	if got := info.String(); got != want {
		t.Errorf("Info.String(%+v) = %q, want %q", info, got, want)
	}
}

func TestNormalizeVersion(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		mainMod string
		want    string
	}{
		{
			name:    "explicit_release_not_overwritten_by_pseudo_version",
			raw:     "v0.1.1",
			mainMod: "v0.0.0-20261129100535-bb285bb53b51+dirty",
			want:    "v0.1.1",
		},
		{
			name:    "adds_missing_v_prefix",
			raw:     "0.2.0",
			mainMod: "(devel)",
			want:    "v0.2.0",
		},
		{
			name:    "empty_raw_uses_tagged_module_version",
			raw:     "",
			mainMod: "v1.2.3",
			want:    "v1.2.3",
		},
		{
			name:    "dev_uses_tagged_module_version",
			raw:     "dev",
			mainMod: "v1.2.3",
			want:    "v1.2.3",
		},
		{
			name:    "empty_raw_ignores_pseudo_version",
			mainMod: "v0.0.0-20261129100535-bb285bb53b51",
			want:    "dev",
		},
		{
			name:    "dev_ignores_devel_module_version",
			raw:     "dev",
			mainMod: "(devel)",
			want:    "dev",
		},
		{
			name:    "blank_raw_ignores_dirty_tag",
			raw:     "  ",
			mainMod: "v1.2.3+dirty",
			want:    "dev",
		},
		{
			name: "empty_raw_without_module_version",
			want: "dev",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := normalizeVersion(tc.raw, tc.mainMod)
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("normalizeVersion(%q, %q) mismatch (-want +got):\n%s", tc.raw, tc.mainMod, diff)
			}
		})
	}
}
