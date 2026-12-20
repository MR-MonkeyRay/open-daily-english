package config_test

import (
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
)

func TestLoadDeploymentExampleConfigAndConnection(t *testing.T) {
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
	wantProxies := []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}
	if !slices.Equal(cfg.Security.TrustedProxyPrefixes, wantProxies) {
		t.Errorf("cfg.Security.TrustedProxyPrefixes = %v, want %v", cfg.Security.TrustedProxyPrefixes, wantProxies)
	}
	if got, want := cfg.Lexicon.ReloadPollInterval, 60*time.Second; got != want {
		t.Errorf("cfg.Lexicon.ReloadPollInterval = %v, want %v", got, want)
	}
	if got, want := cfg.Stats.FlushInterval, 5*time.Minute; got != want {
		t.Errorf("cfg.Stats.FlushInterval = %v, want %v", got, want)
	}
	if got, want := cfg.Stats.RefreshInterval, 10*time.Minute; got != want {
		t.Errorf("cfg.Stats.RefreshInterval = %v, want %v", got, want)
	}
	if !cfg.Stats.Enabled || cfg.Stats.DataFile != "/var/lib/open-daily-english/stats.json" || cfg.Stats.RetentionDays != 400 || cfg.Stats.HourlyRetentionHours != 168 {
		t.Errorf("cfg.Stats = %+v, want enabled file-backed example with default retention", cfg.Stats)
	}
	if cfg.Database.QueryTimeout != 5*time.Second {
		t.Errorf("example query timeout = %v, want 5s", cfg.Database.QueryTimeout)
	}
	db := mysqlConfig(t, cfg.Database)
	if db.DBName != "open_daily_english" || db.TLS != nil {
		t.Error("the example must select open_daily_english with TLS disabled by default")
	}
	if cfg.SEO.BaseURL != "" || cfg.SEO.ShellURL != config.DefaultSEOShellURL || cfg.SEO.OGImageURL != "" {
		t.Errorf("cfg.SEO = %+v, want empty base_url, empty og_image_url, and default shell_url %q", cfg.SEO, config.DefaultSEOShellURL)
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

func TestDefaultStatsConfig(t *testing.T) {
	cfg := config.Default()
	want := config.StatsConfig{
		Enabled:              true,
		FlushInterval:        5 * time.Minute,
		RefreshInterval:      10 * time.Minute,
		RetentionDays:        400,
		HourlyRetentionHours: 168,
	}
	if diff := cmp.Diff(want, cfg.Stats); diff != "" {
		t.Errorf("default stats config mismatch (-want +got):\n%s", diff)
	}
}

func TestDefaultBootstrapConfig(t *testing.T) {
	cfg := config.Default()
	want := config.BootstrapConfig{
		Enabled:     true,
		Mode:        "full",
		ETLCommand:  "/usr/local/bin/ode-etl",
		ETLConfig:   "/etc/open-daily-english/etl.yaml",
		LockTimeout: 10 * time.Minute,
	}
	if diff := cmp.Diff(want, cfg.Bootstrap); diff != "" {
		t.Errorf("default bootstrap config mismatch (-want +got):\n%s", diff)
	}
}

func TestLoadBootstrapConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.yaml")
	writeTestFile(t, path, []byte(`bootstrap:
  enabled: false
  mode: incremental
  etl_command: /tmp/ode-etl
  etl_config: /tmp/etl.yaml
  lock_timeout: 25s
`))
	cfg, err := config.Load(path)
	if err != nil {
		t.Fatalf("config.Load() failed: %v", err)
	}
	want := config.BootstrapConfig{Enabled: false, Mode: "incremental", ETLCommand: "/tmp/ode-etl", ETLConfig: "/tmp/etl.yaml", LockTimeout: 25 * time.Second}
	if diff := cmp.Diff(want, cfg.Bootstrap); diff != "" {
		t.Errorf("bootstrap config mismatch (-want +got):\n%s", diff)
	}
}

func TestBootstrapConfigValidation(t *testing.T) {
	for _, tc := range []struct {
		name, yaml, want string
	}{
		{name: "mode", yaml: "bootstrap: {mode: delta}\n", want: "bootstrap.mode"},
		{name: "command", yaml: `bootstrap: {etl_command: ""}` + "\n", want: "bootstrap.etl_command"},
		{name: "config", yaml: `bootstrap: {etl_config: ""}` + "\n", want: "bootstrap.etl_config"},
		{name: "timeout", yaml: "bootstrap: {lock_timeout: -1s}\n", want: "bootstrap.lock_timeout"},
		{name: "unknown", yaml: "bootstrap: {extra: true}\n", want: "field extra not found"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "api.yaml")
			writeTestFile(t, path, []byte(tc.yaml))
			if _, err := config.Load(path); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("config.Load() error = %v, want text %q", err, tc.want)
			}
		})
	}
}

func TestStatsConfigBounds(t *testing.T) {
	tests := []struct {
		name                 string
		retentionDays        int
		hourlyRetentionHours int
		wantErr              string
	}{
		{name: "minimums", retentionDays: 366, hourlyRetentionHours: 144},
		{name: "maximums", retentionDays: 3660, hourlyRetentionHours: 744},
		{name: "days below minimum", retentionDays: 365, hourlyRetentionHours: 168, wantErr: "stats.retention_days must be at least 366"},
		{name: "days above maximum", retentionDays: 3661, hourlyRetentionHours: 168, wantErr: "stats.retention_days must be at most 3660"},
		{name: "hours below minimum", retentionDays: 400, hourlyRetentionHours: 143, wantErr: "stats.hourly_retention_hours must be at least 144"},
		{name: "hours above maximum", retentionDays: 400, hourlyRetentionHours: 745, wantErr: "stats.hourly_retention_hours must be at most 744"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg := config.Default()
			cfg.Stats.FlushInterval = 30 * time.Second
			cfg.Stats.RefreshInterval = time.Minute
			cfg.Stats.RetentionDays = tc.retentionDays
			cfg.Stats.HourlyRetentionHours = tc.hourlyRetentionHours
			err := cfg.Validate()
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("Config.Validate() rejected documented bounds: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("Config.Validate() error = %v, want text %q", err, tc.wantErr)
			}
		})
	}
}

func TestLoadTrustedProxyCIDRs(t *testing.T) {
	tests := []struct {
		name    string
		cidrs   string
		want    []netip.Prefix
		invalid string
	}{
		{name: "omitted"},
		{
			name:  "IPv4 and IPv6 networks and single hosts",
			cidrs: "[172.20.0.0/16, 192.0.2.1/32, 'fd00::/64', 'fd01::1/128']",
			want: []netip.Prefix{
				netip.MustParsePrefix("172.20.0.0/16"), netip.MustParsePrefix("192.0.2.1/32"),
				netip.MustParsePrefix("fd00::/64"), netip.MustParsePrefix("fd01::1/128"),
			},
		},
		{name: "IPv4 default route", cidrs: "[0.0.0.0/0]", invalid: "0.0.0.0/0"},
		{name: "IPv6 default route", cidrs: "['::/0']", invalid: "::/0"},
		{name: "IPv4 host bits", cidrs: "[172.20.0.1/16]", invalid: "172.20.0.1/16"},
		{name: "IPv6 host bits", cidrs: "['fd00::1/64']", invalid: "fd00::1/64"},
		{name: "mapped IPv4", cidrs: "['::ffff:192.0.2.0/120']", invalid: "::ffff:192.0.2.0/120"},
		{name: "garbage", cidrs: "[not-a-cidr]", invalid: "not-a-cidr"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "api.yaml")
			body := "# Use defaults\n"
			if tc.cidrs != "" {
				body = "security:\n  trusted_proxy_cidrs: " + tc.cidrs + "\n"
			}
			writeTestFile(t, path, []byte(body))
			cfg, err := config.Load(path)
			if tc.invalid != "" {
				if err == nil || !strings.Contains(err.Error(), tc.invalid) ||
					!strings.Contains(err.Error(), "trusted_proxy_cidrs") ||
					!strings.Contains(err.Error(), "/32 or /128") {
					t.Errorf("config.Load() error = %v, want invalid value %q and single-host guidance", err, tc.invalid)
				}
				return
			}
			if err != nil {
				t.Fatalf("config.Load() failed: %v", err)
			}
			if got := cfg.Security.TrustedProxyPrefixes; !slices.Equal(got, tc.want) {
				t.Errorf("trusted proxy prefixes = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestLoadRejectsNullSequenceValues(t *testing.T) {
	for _, tc := range []struct {
		name string
		yaml string
		want string
	}{
		{
			name: "null item",
			yaml: "security:\n  trusted_proxy_cidrs:\n    - 192.0.2.1/32\n    - null\n",
			want: `config element "security.trusted_proxy_cidrs[1]" must not be null (line 4)`,
		},
		{
			name: "null in nested item",
			yaml: "security:\n  trusted_proxy_cidrs:\n    - 192.0.2.1/32\n    - address: null\n",
			want: `config field "security.trusted_proxy_cidrs[1].address" must not be null (line 4); comment out unused options instead`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "api.yaml")
			writeTestFile(t, path, []byte(tc.yaml))
			if _, err := config.Load(path); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("config.Load(%q) error = %v, want text %q", tc.yaml, err, tc.want)
			}
		})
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
			name:    "comment_and_host_override",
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
		{
			name:    "enabled_rate_limit_with_nan_rate_rejected",
			yaml:    "security:\n  rate_limit: {enabled: true, requests_per_second: .nan, burst: 1}\n",
			wantErr: true,
		},
		{
			name:    "enabled_rate_limit_with_infinite_rate_rejected",
			yaml:    "security:\n  rate_limit: {enabled: true, requests_per_second: .inf, burst: 1}\n",
			wantErr: true,
		},
		{
			name:    "stats_flush_interval_too_short",
			yaml:    "stats:\n  flush_interval: 29s\n",
			wantErr: true,
		},
		{
			name:    "stats_refresh_interval_too_short",
			yaml:    "stats:\n  refresh_interval: 59s\n",
			wantErr: true,
		},
		{
			name:    "stats_retention_days_too_short",
			yaml:    "stats:\n  retention_days: 365\n",
			wantErr: true,
		},
		{
			name:    "stats_retention_days_too_long",
			yaml:    "stats:\n  retention_days: 3661\n",
			wantErr: true,
		},
		{
			name:    "stats_hourly_retention_too_short",
			yaml:    "stats:\n  hourly_retention_hours: 143\n",
			wantErr: true,
		},
		{
			name:    "stats_hourly_retention_too_long",
			yaml:    "stats:\n  hourly_retention_hours: 745\n",
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			tmp := filepath.Join(t.TempDir(), "api.yaml")
			writeTestFile(t, tmp, []byte(tc.yaml))
			cfg, err := config.Load(tmp)
			if tc.wantErr {
				if err == nil {
					t.Error("config.Load() succeeded, want error")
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

func FuzzLoad(f *testing.F) {
	f.Add([]byte(""))
	f.Add([]byte("server:\n  port: 10621\n  read_timeout: 10s\n"))
	f.Add([]byte("security:\n  trusted_proxy_cidrs: [192.0.2.1/32, 'fd00::/64']\n"))
	f.Add([]byte("server:\n  timezone: null\n"))
	f.Add([]byte("server:\n  port: [unclosed\n"))
	f.Add([]byte("server:\n  unknown_field: true\n"))
	f.Add([]byte("server:\n  port: 70000\n"))

	f.Fuzz(func(t *testing.T, data []byte) {
		path := filepath.Join(t.TempDir(), "api.yaml")
		writeTestFile(t, path, data)
		cfg, err := config.Load(path)
		if err == nil {
			if err := cfg.Validate(); err != nil {
				t.Fatalf("config.Load accepted an invalid config: %v", err)
			}
		}
	})
}

func TestDatabaseQueryTimeout(t *testing.T) {
	for _, tc := range []struct {
		name, yaml string
		want       time.Duration
	}{
		{"default", "", 5 * time.Second},
		{"write above default", "server: {write_timeout: 6s}", 5 * time.Second},
		{"write equal to default", "server: {write_timeout: 5s}", 2500 * time.Millisecond},
		{"legacy short write", "server: {write_timeout: 4s}\ndatabase: {host: localhost}", 2 * time.Second},
		{"subsecond write", "server: {write_timeout: 250ms}", 125 * time.Millisecond},
		{"configured", "server: {write_timeout: 2s}\ndatabase: {query_timeout: 500ms}", 500 * time.Millisecond},
		{"zero", "database: {query_timeout: 0s}", 0},
		{"negative", "database: {query_timeout: -2s}", 0},
		{"equal", "database: {query_timeout: 15s}", 0},
		{"explicit default equal", "server: {write_timeout: 5s}\ndatabase: {query_timeout: 5s}", 0},
		{"above", "server: {write_timeout: 4s}\ndatabase: {query_timeout: 5s}", 0},
		{"zero with short write", "server: {write_timeout: 4s}\ndatabase: {query_timeout: 0s}", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "api.yaml")
			writeTestFile(t, path, []byte(tc.yaml+"\n"))
			cfg, err := config.Load(path)
			if tc.want == 0 {
				if err == nil || !strings.Contains(err.Error(), "database.query_timeout") {
					t.Errorf("config.Load error = %v, want query timeout validation error", err)
				}
			} else if err != nil || cfg.Database.QueryTimeout != tc.want {
				t.Errorf("config.Load query timeout = %v, err %v, want %v", cfg.Database.QueryTimeout, err, tc.want)
			}
		})
	}
}

func TestServerDefaultsAndShutdownTimeout(t *testing.T) {
	if got := config.Default().Server.Host; got != "127.0.0.1" {
		t.Errorf("default host = %q, want loopback", got)
	}
	for _, timeout := range []time.Duration{0, -time.Second} {
		cfg := config.Default()
		cfg.Server.ShutdownTimeout = timeout
		if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "server.shutdown_timeout") {
			t.Errorf("shutdown timeout %v: validation error = %v", timeout, err)
		}
	}
}

func TestSEOConfigValidation(t *testing.T) {
	if got := config.Default().SEO.ShellURL; got != config.DefaultSEOShellURL {
		t.Errorf("default seo.shell_url = %q, want %q", got, config.DefaultSEOShellURL)
	}

	for _, tc := range []struct {
		name        string
		yaml        string
		wantBase    string
		wantShell   string
		wantOGImage string
		wantErr     string
	}{
		{
			name:        "defaults_when_omitted",
			yaml:        "",
			wantBase:    "",
			wantShell:   config.DefaultSEOShellURL,
			wantOGImage: "",
		},
		{
			name:        "base_url_trailing_slash_trimmed_and_og_image_valid",
			yaml:        "seo:\n  base_url: \"https://ode.example.com/\"\n  shell_url: \"http://127.0.0.1:10620/index.html\"\n  og_image_url: \"https://ode.example.com/og-image.png\"\n",
			wantBase:    "https://ode.example.com",
			wantShell:   "http://127.0.0.1:10620/index.html",
			wantOGImage: "https://ode.example.com/og-image.png",
		},
		{
			name:      "shell_url_explicitly_disabled",
			yaml:      "seo:\n  shell_url: \"\"\n",
			wantBase:  "",
			wantShell: "",
		},
		{
			name:    "base_url_rejects_path",
			yaml:    "seo:\n  base_url: \"https://ode.example.com/sub\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "base_url_rejects_query",
			yaml:    "seo:\n  base_url: \"https://ode.example.com?a=1\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "base_url_rejects_fragment",
			yaml:    "seo:\n  base_url: \"https://ode.example.com#top\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "base_url_rejects_non_http_scheme",
			yaml:    "seo:\n  base_url: \"ftp://ode.example.com\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "base_url_rejects_relative",
			yaml:    "seo:\n  base_url: \"/relative\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "base_url_rejects_empty_query_suffix",
			yaml:    "seo:\n  base_url: \"https://ode.example.com?\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "base_url_rejects_empty_fragment_suffix",
			yaml:    "seo:\n  base_url: \"https://ode.example.com#\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "base_url_rejects_empty_hostname",
			yaml:    "seo:\n  base_url: \"https://:8080\"\n",
			wantErr: "seo.base_url",
		},
		{
			name:    "shell_url_rejects_relative",
			yaml:    "seo:\n  shell_url: \"/index.html\"\n",
			wantErr: "seo.shell_url",
		},
		{
			name:    "shell_url_rejects_empty_hostname",
			yaml:    "seo:\n  shell_url: \"http://:10620/index.html\"\n",
			wantErr: "seo.shell_url",
		},
		{
			name:    "shell_url_rejects_empty_fragment",
			yaml:    "seo:\n  shell_url: \"http://127.0.0.1:10620/index.html#\"\n",
			wantErr: "seo.shell_url",
		},
		{
			name:    "shell_url_rejects_ftp",
			yaml:    "seo:\n  shell_url: \"ftp://127.0.0.1/index.html\"\n",
			wantErr: "seo.shell_url",
		},
		{
			name:    "og_image_url_rejects_relative",
			yaml:    "seo:\n  og_image_url: \"/og-image.png\"\n",
			wantErr: "seo.og_image_url",
		},
		{
			name:    "og_image_url_rejects_ftp",
			yaml:    "seo:\n  og_image_url: \"ftp://ode.example.com/og-image.png\"\n",
			wantErr: "seo.og_image_url",
		},
		{
			name:    "og_image_url_rejects_empty_hostname",
			yaml:    "seo:\n  og_image_url: \"https://:8080/og-image.png\"\n",
			wantErr: "seo.og_image_url",
		},
		{
			name:    "og_image_url_rejects_fragment",
			yaml:    "seo:\n  og_image_url: \"https://ode.example.com/og-image.png#v1\"\n",
			wantErr: "seo.og_image_url",
		},
		{
			name:    "og_image_url_rejects_empty_fragment",
			yaml:    "seo:\n  og_image_url: \"https://ode.example.com/og-image.png#\"\n",
			wantErr: "seo.og_image_url",
		},
		{
			name:        "og_image_url_http_with_query_and_whitespace",
			yaml:        "seo:\n  og_image_url: \"  http://ode.example.com/og.png?v=1  \"\n",
			wantBase:    "",
			wantShell:   config.DefaultSEOShellURL,
			wantOGImage: "http://ode.example.com/og.png?v=1",
		},
		{
			name:        "og_image_url_explicitly_empty",
			yaml:        "seo:\n  og_image_url: \"\"\n",
			wantBase:    "",
			wantShell:   config.DefaultSEOShellURL,
			wantOGImage: "",
		},
		{
			name:    "og_image_url_rejects_unencoded_space",
			yaml:    "seo:\n  og_image_url: \"https://ode.example.com/og image.png\"\n",
			wantErr: "seo.og_image_url",
		},
		{
			name:    "og_image_url_rejects_userinfo",
			yaml:    "seo:\n  og_image_url: \"https://user:pass@ode.example.com/og-image.png\"\n",
			wantErr: "seo.og_image_url",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "api.yaml")
			writeTestFile(t, path, []byte(tc.yaml+"\n"))
			cfg, err := config.Load(path)
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Errorf("config.Load error = %v, want substring %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("config.Load unexpected error: %v", err)
			}
			if cfg.SEO.BaseURL != tc.wantBase || cfg.SEO.ShellURL != tc.wantShell || cfg.SEO.OGImageURL != tc.wantOGImage {
				t.Errorf("cfg.SEO = %+v, want base=%q shell=%q og_image=%q", cfg.SEO, tc.wantBase, tc.wantShell, tc.wantOGImage)
			}
		})
	}
}
