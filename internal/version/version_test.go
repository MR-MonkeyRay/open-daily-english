package version

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
)

var semverPattern = regexp.MustCompile(`^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`)

func TestCurrentMatchesRootVersionFile(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "VERSION"))
	if err != nil {
		t.Fatalf("os.ReadFile(../../VERSION) unexpected error: %v", err)
	}
	wantVer := strings.TrimSpace(string(raw))
	if !semverPattern.MatchString(wantVer) {
		t.Fatalf("root VERSION %q does not match Go SemVer vMAJOR.MINOR.PATCH", wantVer)
	}

	info := Current()
	if diff := cmp.Diff(wantVer, info.Version); diff != "" {
		t.Errorf("Current().Version mismatch with root VERSION (-want +got):\n%s", diff)
	}
	if info.GoVersion == "" || info.Platform == "" {
		t.Errorf("Current() missing runtime metadata: %+v", info)
	}
	if got := info.String(); !strings.Contains(got, wantVer) {
		t.Errorf("Info.String() = %q, want substring %q", got, wantVer)
	}
}

func TestNormalizeVersionIgnoresPseudoVersions(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		mainMod string
		want    string
	}{
		{
			name:    "explicit_release_not_overwritten_by_pseudo_version",
			raw:     "v0.1.0",
			mainMod: "v0.0.0-20261129100535-bb285bb53b51+dirty",
			want:    "v0.1.0",
		},
		{
			name:    "strips_missing_v_prefix",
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
			name:    "empty_raw_ignores_pseudo_version",
			raw:     "",
			mainMod: "v0.0.0-20261129100535-bb285bb53b51",
			want:    "v0.1.0",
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
