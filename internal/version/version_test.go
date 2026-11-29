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
