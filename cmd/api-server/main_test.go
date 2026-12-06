package main

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

func TestDefaultConfigPathFallback(t *testing.T) {
	origWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("os.Getwd() failed: %v", err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	tmp := t.TempDir()
	if err := os.Chdir(tmp); err != nil {
		t.Fatalf("os.Chdir(%q) failed: %v", tmp, err)
	}

	if got, want := defaultConfigPath(), "deployments/configs/api.example.yaml"; got != want {
		t.Errorf("defaultConfigPath() without local config = %q, want %q", got, want)
	}

	cfgDir := filepath.Join(tmp, "deployments", "configs")
	if err := os.MkdirAll(cfgDir, 0o755); err != nil {
		t.Fatalf("os.MkdirAll() failed: %v", err)
	}
	activeCfg := filepath.Join(cfgDir, "api.yaml")
	if err := os.WriteFile(activeCfg, []byte("server:\n  port: 10621\n"), 0o600); err != nil {
		t.Fatalf("os.WriteFile() failed: %v", err)
	}

	if got, want := defaultConfigPath(), "deployments/configs/api.yaml"; got != want {
		t.Errorf("defaultConfigPath() with deployments/configs/api.yaml = %q, want %q", got, want)
	}
}

func TestWarnIfDefaultDailySecretSalt(t *testing.T) {
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	warnIfDefaultDailySecretSalt(config.Default().Lexicon.DailySecretSalt)
	got := logs.String()
	if strings.Count(got, "\n") != 1 || !strings.Contains(got, `"level":"WARN","msg":"lexicon.daily_secret_salt uses the public default`) {
		t.Errorf("default salt should log one warning; got %q", got)
	}
	if !strings.Contains(got, "dates not yet stored in daily_editions; stored editions stay unchanged") {
		t.Errorf("warning should explain the effect of changing the salt; got %q", got)
	}
	if strings.Contains(got, config.DefaultDailySecretSalt) {
		t.Error("warning should not log the salt")
	}

	logs.Reset()
	warnIfDefaultDailySecretSalt("custom-salt")
	if logs.Len() != 0 {
		t.Error("custom salt should not log a warning")
	}
}

func TestRunFlagsConfigAndDatabaseErrors(t *testing.T) {
	ctx := context.Background()

	// 1. --version prints banner and exits cleanly.
	var verOut bytes.Buffer
	if err := run(ctx, []string{"--version"}, &verOut); err != nil {
		t.Fatalf("run(--version) unexpected error: %v", err)
	}
	if got, want := verOut.String(), version.Current().String()+"\n"; got != want {
		t.Errorf("run(--version) output = %q, want %q", got, want)
	}

	// 2. Unknown CLI flag returns parse error.
	if err := run(ctx, []string{"--unknown-flag"}, &verOut); err == nil {
		t.Error("run(--unknown-flag) succeeded, want flag parse error")
	}

	// 3. Missing config file returns load config error.
	if err := run(ctx, []string{"--config", filepath.Join(t.TempDir(), "missing.yaml")}, &verOut); err == nil {
		t.Error("run(--config missing) succeeded, want load config error")
	}

	// 4. Unreachable database port fails fast on ping.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen() failed: %v", err)
	}
	closedPort := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	badDBCfg := filepath.Join(t.TempDir(), "api.yaml")
	yamlBody := fmt.Sprintf(`server:
  host: "127.0.0.1"
  port: 10621
  timezone: "Asia/Shanghai"
database:
  host: "127.0.0.1"
  port: %d
  name: "open_daily_english"
  user: "ode_api_ro"
  password: "secret"
`, closedPort)
	if err := os.WriteFile(badDBCfg, []byte(yamlBody), 0o600); err != nil {
		t.Fatalf("os.WriteFile() failed: %v", err)
	}

	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := run(pingCtx, []string{"--config", badDBCfg}, &verOut); err == nil || !strings.Contains(err.Error(), "database ping") {
		t.Errorf("run(closed DB port) error = %v, want database ping error", err)
	}
}

func TestRunFullServerLifecycleWithLiveMySQL(t *testing.T) {
	mysqlPort := os.Getenv("TEST_MYSQL_PORT")
	if mysqlPort == "" {
		t.Skip("TEST_MYSQL_PORT not set; skipping live server lifecycle test")
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen() failed: %v", err)
	}
	httpPort := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	cfgPath := filepath.Join(t.TempDir(), "api-live.yaml")
	yamlBody := fmt.Sprintf(`server:
  host: "127.0.0.1"
  port: %d
  timezone: "Asia/Shanghai"
database:
  host: "127.0.0.1"
  port: %s
  name: "open_daily_english"
  user: "ode_api_ro"
  password: "api_pass_test"
lexicon:
  daily_secret_salt: "lifecycle-test-salt"
  reload_poll_interval: 30s
security:
  cors_allow_origin: "*"
  rate_limit:
    enabled: false
`, httpPort, mysqlPort)
	if err := os.WriteFile(cfgPath, []byte(yamlBody), 0o600); err != nil {
		t.Fatalf("os.WriteFile() failed: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	doneCh := make(chan error, 1)
	go func() {
		var out bytes.Buffer
		doneCh <- run(ctx, []string{"--config", cfgPath}, &out)
	}()

	healthURL := fmt.Sprintf("http://127.0.0.1:%d/healthz", httpPort)
	deadline := time.Now().Add(5 * time.Second)
	var ready bool
	for time.Now().Before(deadline) {
		resp, reqErr := http.Get(healthURL)
		if reqErr == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				ready = true
				break
			}
		}
		time.Sleep(40 * time.Millisecond)
	}
	if !ready {
		cancel()
		t.Fatalf("api-server did not become healthy at %s within 5s", healthURL)
	}

	cancel()
	if err := <-doneCh; err != nil {
		t.Fatalf("run() returned error on graceful shutdown: %v", err)
	}
}
