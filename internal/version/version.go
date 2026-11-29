// Package version provides build-time and runtime version metadata for Open Daily English.
package version

import (
	"fmt"
	"runtime"
	"runtime/debug"
	"strings"
)

// Linker-overridable variables populated via -ldflags "-X ...".
var (
	version   = "v0.1.0"
	gitCommit = "unknown"
	buildTime = "unknown"
)

// Info describes the semantic version, VCS revision, and Go toolchain metadata.
type Info struct {
	Version   string `json:"version" yaml:"version"`
	GitCommit string `json:"git_commit" yaml:"git_commit"`
	BuildTime string `json:"build_time" yaml:"build_time"`
	GoVersion string `json:"go_version" yaml:"go_version"`
	Platform  string `json:"platform" yaml:"platform"`
}

// String formats i as a single-line human-readable version banner.
func (i Info) String() string {
	return fmt.Sprintf(
		"open-daily-english %s (commit=%s, built=%s, go=%s, platform=%s)",
		i.Version,
		i.GitCommit,
		i.BuildTime,
		i.GoVersion,
		i.Platform,
	)
}

// Current returns the active build metadata, falling back to Go VCS build info when uninjected.
func Current() Info {
	ver := strings.TrimSpace(version)
	if ver == "" {
		ver = "v0.1.0"
	} else if !strings.HasPrefix(ver, "v") {
		ver = "v" + ver
	}

	commit := gitCommit
	built := buildTime

	if bi, ok := debug.ReadBuildInfo(); ok {
		if (ver == "v0.1.0" || ver == "") && bi.Main.Version != "" && bi.Main.Version != "(devel)" {
			ver = bi.Main.Version
		}
		for _, s := range bi.Settings {
			switch s.Key {
			case "vcs.revision":
				if commit == "unknown" && s.Value != "" {
					if len(s.Value) > 12 {
						commit = s.Value[:12]
					} else {
						commit = s.Value
					}
				}
			case "vcs.time":
				if built == "unknown" && s.Value != "" {
					built = s.Value
				}
			}
		}
	}

	return Info{
		Version:   ver,
		GitCommit: commit,
		BuildTime: built,
		GoVersion: runtime.Version(),
		Platform:  runtime.GOOS + "/" + runtime.GOARCH,
	}
}
