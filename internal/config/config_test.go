package config_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
)

func TestLoadDefaultAndDeploymentExampleConfigs(t *testing.T) {
	paths := []string{
		filepath.Join("..", "..", "configs", "api.yaml"),
		filepath.Join("..", "..", "deployments", "configs", "api.example.yaml"),
	}

	var loaded []config.Config
	for _, p := range paths {
		cfg, err := config.Load(p)
		if err != nil {
			t.Fatalf("config.Load(%q) unexpected error: %v", p, err)
		}
		if got, want := cfg.Server.Port, config.DefaultAPIPort; got != want {
			t.Errorf("%s: cfg.Server.Port = %d, want %d", p, got, want)
		}
		if cfg.Security.RateLimit.Enabled {
			t.Errorf("%s: cfg.Security.RateLimit.Enabled = true, want false by default", p)
		}
		if got, want := cfg.Lexicon.ReloadPollInterval, 60*time.Second; got != want {
			t.Errorf("%s: cfg.Lexicon.ReloadPollInterval = %v, want %v", p, got, want)
		}
		loaded = append(loaded, cfg)
	}

	if diff := cmp.Diff(loaded[0], loaded[1]); diff != "" {
		t.Errorf("configs/api.yaml and deployments/configs/api.example.yaml drifted (-root +deploy):\n%s", diff)
	}
}

func TestLoadValidationAndUnknownFieldRejection(t *testing.T) {
	tests := []struct {
		name    string
		yaml    string
		wantErr bool
	}{
		{
			name: "valid_custom_override_with_rate_limit_enabled",
			yaml: `
server:
  host: "127.0.0.1"
  port: 10621
  timezone: "Asia/Shanghai"
database:
  host: "10.0.0.5"
  port: 3306
  name: "open_daily_english"
  user: "ode_api_ro"
  password: "secret"
security:
  rate_limit:
    enabled: true
    requests_per_second: 15
    burst: 30
`,
			wantErr: false,
		},
		{
			name: "unknown_yaml_key_rejected",
			yaml: `
server:
  port: 10621
  unknown_field: true
`,
			wantErr: true,
		},
		{
			name: "invalid_port_rejected",
			yaml: `
server:
  port: 70000
`,
			wantErr: true,
		},
		{
			name: "invalid_timezone_rejected",
			yaml: `
server:
  timezone: "Mars/Olympus_Mons"
`,
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			tmp := filepath.Join(t.TempDir(), "api.yaml")
			if err := os.WriteFile(tmp, []byte(tc.yaml), 0o600); err != nil {
				t.Fatalf("os.WriteFile() failed: %v", err)
			}
			cfg, err := config.Load(tmp)
			if tc.wantErr {
				if err == nil {
					t.Errorf("config.Load() succeeded with %+v, want error", cfg)
				}
				return
			}
			if err != nil {
				t.Fatalf("config.Load() unexpected error: %v", err)
			}
			if diff := cmp.Diff("127.0.0.1:10621", cfg.Server.ListenAddr()); diff != "" {
				t.Errorf("ListenAddr() mismatch (-want +got):\n%s", diff)
			}
		})
	}
}
