package config_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
)

func TestLoadDeploymentExampleConfigAndDSN(t *testing.T) {
	p := filepath.Join("..", "..", "deployments", "configs", "api.example.yaml")
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("os.ReadFile(%q) failed: %v", p, err)
	}
	if strings.Contains(string(raw), ": null") {
		t.Errorf("api.example.yaml must comment out optional keys instead of setting null")
	}

	cfg, err := config.Load(p)
	if err != nil {
		t.Fatalf("config.Load(%q) unexpected error: %v", p, err)
	}
	if got, want := cfg.Server.Port, config.DefaultAPIPort; got != want {
		t.Errorf("cfg.Server.Port = %d, want %d", got, want)
	}
	if got := cfg.Server.Timezone; got != "" {
		t.Errorf("cfg.Server.Timezone = %q, want empty (commented out by default)", got)
	}
	if cfg.Security.RateLimit.Enabled {
		t.Errorf("cfg.Security.RateLimit.Enabled = true, want false by default")
	}
	if got, want := cfg.Lexicon.ReloadPollInterval, 60*time.Second; got != want {
		t.Errorf("cfg.Lexicon.ReloadPollInterval = %v, want %v", got, want)
	}
	dsn := cfg.Database.FormatDSN()
	if !strings.Contains(dsn, "charset=utf8mb4") || !strings.Contains(dsn, "open_daily_english") {
		t.Errorf("FormatDSN() = %q, missing expected parameters", dsn)
	}
}

func TestLoadPathErrors(t *testing.T) {
	if _, err := config.Load("   "); err == nil {
		t.Error("config.Load(empty) succeeded, want error")
	}
	if _, err := config.Load(filepath.Join(t.TempDir(), "nonexistent.yaml")); err == nil {
		t.Error("config.Load(missing) succeeded, want error")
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
			name:    "comment_only_file_uses_defaults",
			yaml:    "# 全部使用默认配置\nserver:\n  host: \"127.0.0.1\"\n",
			wantErr: false,
		},
		{
			name:    "explicit_null_value_rejected",
			yaml:    "server:\n  timezone: null\n",
			wantErr: true,
		},
		{
			name:    "explicit_null_section_rejected",
			yaml:    "lexicon: null\n",
			wantErr: true,
		},
		{
			name:    "malformed_yaml_syntax_rejected",
			yaml:    "server:\n  port: [unclosed\n",
			wantErr: true,
		},
		{
			name:    "unknown_yaml_key_rejected",
			yaml:    "server:\n  port: 10621\n  unknown_field: true\n",
			wantErr: true,
		},
		{
			name:    "invalid_server_port",
			yaml:    "server:\n  port: 70000\n",
			wantErr: true,
		},
		{
			name:    "invalid_timezone",
			yaml:    "server:\n  timezone: \"Mars/Olympus_Mons\"\n",
			wantErr: true,
		},
		{
			name:    "zero_http_timeout",
			yaml:    "server:\n  read_timeout: 0s\n",
			wantErr: true,
		},
		{
			name:    "empty_db_host",
			yaml:    "database:\n  host: \"\"\n",
			wantErr: true,
		},
		{
			name:    "invalid_db_port",
			yaml:    "database:\n  port: 0\n",
			wantErr: true,
		},
		{
			name:    "empty_db_name",
			yaml:    "database:\n  name: \"\"\n",
			wantErr: true,
		},
		{
			name:    "empty_db_user",
			yaml:    "database:\n  user: \"\"\n",
			wantErr: true,
		},
		{
			name:    "invalid_db_pool_limits",
			yaml:    "database:\n  max_open_conns: 0\n",
			wantErr: true,
		},
		{
			name:    "poll_interval_too_short",
			yaml:    "lexicon:\n  reload_poll_interval: 10ms\n",
			wantErr: true,
		},
		{
			name:    "empty_daily_salt",
			yaml:    "lexicon:\n  daily_secret_salt: \"\"\n",
			wantErr: true,
		},
		{
			name: "enabled_rate_limit_with_zero_burst_rejected",
			yaml: `
security:
  rate_limit:
    enabled: true
    requests_per_second: 10
    burst: 0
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
