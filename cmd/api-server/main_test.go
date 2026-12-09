package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

const mainChildArg = "api-server-test-child"

func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == mainChildArg {
		os.Args = os.Args[1:]
		main()
		return
	}
	os.Exit(m.Run())
}

func TestDefaultConfigPathFallback(t *testing.T) {
	const systemConfig = "/etc/open-daily-english/api.yaml"
	if _, err := os.Stat(systemConfig); err == nil {
		if got := defaultConfigPath(); got != systemConfig {
			t.Errorf("defaultConfigPath() = %q, want %q", got, systemConfig)
		}
		return
	}
	t.Chdir(t.TempDir())
	if got, want := defaultConfigPath(), "deployments/configs/api.example.yaml"; got != want {
		t.Errorf("defaultConfigPath() without local config = %q, want %q", got, want)
	}

	cfgDir := filepath.Join("deployments", "configs")
	if err := os.MkdirAll(cfgDir, 0o755); err != nil {
		t.Fatalf("os.MkdirAll(%q) = %v, want nil", cfgDir, err)
	}
	activeCfg := filepath.Join(cfgDir, "api.yaml")
	if err := os.WriteFile(activeCfg, []byte("server: null"), 0o600); err != nil {
		t.Fatalf("os.WriteFile(%q) = %v, want nil", activeCfg, err)
	}
	if got := defaultConfigPath(); got != "deployments/configs/api.yaml" {
		t.Errorf("defaultConfigPath() with local config = %q, want deployments/configs/api.yaml", got)
	}

	var stdout bytes.Buffer
	err := run(t.Context(), nil, &stdout)
	want := fmt.Sprintf("load config: validate config %q: config field %q must not be null (line 1); comment out unused options instead", "deployments/configs/api.yaml", "server")
	checkRunError(t, err, want)
	checkStdout(t, stdout.String(), "")
}

func TestWarnIfDefaultDailySecretSalt(t *testing.T) {
	var logs bytes.Buffer
	setTestLogger(t, slog.NewJSONHandler(&logs, nil))

	warnIfDefaultDailySecretSalt(config.Default().Lexicon.DailySecretSalt)
	got := logs.String()
	if strings.Count(got, "\n") != 1 || !strings.Contains(got, `"level":"WARN","msg":"lexicon.daily_secret_salt uses the public default`) {
		t.Errorf("warnIfDefaultDailySecretSalt(default) = %q, want one WARN about the public default", got)
	}
	if !strings.Contains(got, "dates not yet stored in daily_editions; stored editions stay unchanged") {
		t.Errorf("warnIfDefaultDailySecretSalt(default) = %q, want explanation of the effect on stored editions", got)
	}
	if strings.Contains(got, config.DefaultDailySecretSalt) {
		t.Error("warnIfDefaultDailySecretSalt(default) logged the salt, want the salt omitted")
	}

	logs.Reset()
	warnIfDefaultDailySecretSalt("custom-salt")
	if logs.Len() != 0 {
		t.Errorf("warnIfDefaultDailySecretSalt(custom) = %q, want no warning", logs.String())
	}
}

func TestWarnIfStatsMemoryOnly(t *testing.T) {
	var logs bytes.Buffer
	setTestLogger(t, slog.NewJSONHandler(&logs, nil))

	warnIfStatsMemoryOnly(config.StatsConfig{Enabled: true})
	got := logs.String()
	if strings.Count(got, "\n") != 1 || !strings.Contains(got, `"level":"WARN"`) ||
		!strings.Contains(got, "counts are memory-only and will be lost on restart") ||
		!strings.Contains(got, "Set stats.data_file to enable persistence") {
		t.Errorf("warnIfStatsMemoryOnly(enabled without file) = %q, want one actionable WARN", got)
	}

	for _, cfg := range []config.StatsConfig{
		{Enabled: false},
		{Enabled: true, DataFile: "/var/lib/open-daily-english/stats.json"},
	} {
		logs.Reset()
		warnIfStatsMemoryOnly(cfg)
		if logs.Len() != 0 {
			t.Errorf("warnIfStatsMemoryOnly(%+v) = %q, want no warning", cfg, logs.String())
		}
	}
}

func TestRunVersion(t *testing.T) {
	for _, arg := range []string{"--version", "-version", "--version=true"} {
		t.Run(arg, func(t *testing.T) {
			var stdout bytes.Buffer
			args := []string{"--config", filepath.Join(t.TempDir(), "missing.yaml"), arg}
			if err := run(t.Context(), args, &stdout); err != nil {
				t.Fatalf("run(%v) = %v, want nil", args, err)
			}
			checkStdout(t, stdout.String(), version.Current().String()+"\n")
		})
	}
	sentinel := errors.New("stdout unavailable")
	out := &failedWriter{err: sentinel}
	err := run(t.Context(), []string{"--version"}, out)
	if !errors.Is(err, sentinel) {
		t.Errorf("run(--version, failing writer) = %v, want %v", err, sentinel)
	}
	checkStdout(t, out.attempt, version.Current().String()+"\n")
}

func TestHealthcheckExitCode(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, status := range []int{http.StatusOK, http.StatusFound, http.StatusServiceUnavailable} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/readyz" {
					t.Errorf("request = %s %s, want GET /readyz", r.Method, r.URL.Path)
				}
				if status == http.StatusFound {
					http.Redirect(w, r, "/livez", status)
					return
				}
				w.WriteHeader(status)
			})
			server := &httptest.Server{Listener: listenLoopback(t), Config: &http.Server{Handler: handler}}
			server.Start()
			defer server.Close()
			_, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			path := writeTestConfig(t, fmt.Sprintf("server: {host: 0.0.0.0, port: %s}\n", port))
			cmd := exec.CommandContext(t.Context(), executable, mainChildArg, "-healthcheck", "-config", path)
			setChildCoverage(cmd)
			output, err := cmd.CombinedOutput()
			if status == http.StatusOK {
				if err != nil || len(output) != 0 {
					t.Errorf("api-server -healthcheck = (%v, %s), want exit 0 and no output", err, output)
				}
			} else {
				var exit *exec.ExitError
				if !errors.As(err, &exit) || exit.ExitCode() != 1 || !bytes.Contains(output, []byte(http.StatusText(status))) {
					t.Errorf("api-server -healthcheck = (%v, %s), want exit 1 with %s", err, output, http.StatusText(status))
				}
			}
		})
	}
}

func TestHealthcheckBypassesDefaultProxy(t *testing.T) {
	previous := http.DefaultTransport
	transport := previous.(*http.Transport).Clone()
	transport.Proxy = func(*http.Request) (*url.URL, error) {
		return nil, errors.New("healthcheck consulted the proxy")
	}
	dialErr := errors.New("direct connection attempted")
	transport.DialContext = func(_ context.Context, _, addr string) (net.Conn, error) {
		if addr != "api.internal:10621" {
			return nil, fmt.Errorf("dialed %q, want api.internal:10621", addr)
		}
		return nil, dialErr
	}
	http.DefaultTransport = transport
	t.Cleanup(func() { http.DefaultTransport = previous })

	cfg := config.Default()
	cfg.Server.Host = "api.internal"
	cfg.Server.Port = 10621
	if err := runHealthcheck(t.Context(), cfg); !errors.Is(err, dialErr) {
		t.Fatalf("runHealthcheck() = %v, want a direct connection attempt", err)
	}
}

func TestHealthcheckURLWildcardHosts(t *testing.T) {
	for _, tc := range []struct {
		host, want string
	}{
		{host: "", want: "http://127.0.0.1:10621/readyz"},
		{host: "0.0.0.0", want: "http://127.0.0.1:10621/readyz"},
		{host: "::", want: "http://[::1]:10621/readyz"},
	} {
		if got := healthcheckURL(config.ServerConfig{Host: tc.host, Port: 10621}); got != tc.want {
			t.Errorf("healthcheckURL(host %q) = %q, want %q", tc.host, got, tc.want)
		}
	}
}

type failedWriter struct {
	err     error
	attempt string
}

func (w *failedWriter) Write(p []byte) (int, error) {
	w.attempt += string(p)
	return 0, w.err
}

func TestRunFlagErrors(t *testing.T) {
	tests := []struct {
		arg  string
		want string
	}{
		{"--unknown-flag", "flag provided but not defined: -unknown-flag"},
		{"--config", "flag needs an argument: -config"},
		{"--version=maybe", `invalid boolean value "maybe" for -version: parse error`},
	}
	for _, tc := range tests {
		t.Run(tc.arg, func(t *testing.T) {
			var stdout bytes.Buffer
			err := run(t.Context(), []string{tc.arg}, &stdout)
			checkRunError(t, err, "parse flags: "+tc.want)
			checkStdout(t, stdout.String(), "")
		})
	}
}

func TestRunHelpPrintsUsage(t *testing.T) {
	for _, arg := range []string{"-h", "--help"} {
		t.Run(arg, func(t *testing.T) {
			var stdout bytes.Buffer
			if err := run(t.Context(), []string{arg}, &stdout); err != nil {
				t.Fatalf("run(%s) = %v, want nil", arg, err)
			}
			for _, want := range []string{"Usage of api-server:", "-config string", "Path to YAML configuration file", "-version"} {
				if !strings.Contains(stdout.String(), want) {
					t.Errorf("run(%s) stdout = %q, want it to contain %q", arg, stdout.String(), want)
				}
			}
		})
	}
}

func TestRunConfigErrors(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing.yaml")
	empty := writeTestConfig(t, "\n")
	nonPEM := writeTestConfig(t, "not a PEM certificate")
	for _, tc := range []struct {
		name, yaml, stage, message string
		cause                      error
	}{
		{name: "empty path", message: "configuration file path must not be empty"},
		{name: "missing file", stage: "open config", message: "no such file or directory", cause: os.ErrNotExist},
		{name: "invalid YAML", yaml: "server: [", stage: "decode yaml config", message: "yaml:"},
		{name: "null field", yaml: "server: null", stage: "validate config", message: `config field "server" must not be null`},
		{name: "null list element", yaml: "security: {trusted_proxy_cidrs: [null]}", stage: "validate config", message: `must not be null`},
		{name: "unknown field", yaml: "server: {unknown: true}", stage: "decode yaml config", message: "field unknown not found"},
		{name: "server port", yaml: "server: {port: 0}", stage: "validate config", message: "server.port must be between 1 and 65535"},
		{name: "timezone", yaml: "server: {timezone: No/Such_Zone}", stage: "validate config", message: `invalid server.timezone "No/Such_Zone"`},
		{name: "HTTP timeout", yaml: "server: {read_timeout: 0s}", stage: "validate config", message: "server HTTP timeouts must be positive durations"},
		{name: "database host", yaml: `database: {host: ""}`, stage: "validate config", message: "database.host must not be empty"},
		{name: "database port", yaml: "database: {port: 65536}", stage: "validate config", message: "database.port must be between 1 and 65535"},
		{name: "database name", yaml: `database: {name: ""}`, stage: "validate config", message: "database.name must not be empty"},
		{name: "database user", yaml: `database: {user: ""}`, stage: "validate config", message: "database.user must not be empty"},
		{name: "database pool", yaml: "database: {max_open_conns: 0}", stage: "validate config", message: "database pool limits must be non-negative and max_open_conns >= 1"},
		{name: "reload interval", yaml: "lexicon: {reload_poll_interval: 1ms}", stage: "validate config", message: "lexicon.reload_poll_interval must be at least 100ms"},
		{name: "daily salt", yaml: `lexicon: {daily_secret_salt: ""}`, stage: "validate config", message: "lexicon.daily_secret_salt must not be empty"},
		{name: "rate limit", yaml: "security: {rate_limit: {enabled: true, burst: 0}}", stage: "validate config", message: "security.rate_limit requires positive requests_per_second and burst >= 1 when enabled"},
		{name: "proxy CIDR", yaml: "security: {trusted_proxy_cidrs: [0.0.0.0/0]}", stage: "validate config", message: "invalid security.trusted_proxy_cidrs"},
		{name: "password file", yaml: fmt.Sprintf("database: {password_file: %q}", missing), stage: "validate config", message: "read database.password_file", cause: os.ErrNotExist},
		{name: "conflicting credentials", yaml: "database: {password: secret, password_file: secret.txt}", stage: "validate config", message: "database.password and database.password_file cannot both be set"},
		{name: "empty password file", yaml: fmt.Sprintf("database: {password_file: %q}", empty), stage: "validate config", message: fmt.Sprintf("database.password_file %q is empty", empty)},
		{name: "missing CA", yaml: fmt.Sprintf("database: {tls: {mode: verify-full, ca_file: %q}}", missing), stage: "validate config", message: "read database.tls.ca_file", cause: os.ErrNotExist},
		{name: "invalid CA", yaml: fmt.Sprintf("database: {tls: {mode: verify-full, ca_file: %q}}", nonPEM), stage: "validate config", message: "contains no valid PEM certificates"},
		{name: "CA without verification", yaml: "database: {tls: {mode: skip-verify, ca_file: ca.pem}}", stage: "validate config", message: "require database.tls.mode verify-full"},
		{name: "TLS mode", yaml: "database: {tls: {mode: unknown}}", stage: "validate config", message: "invalid database.tls.mode"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var path string
			switch {
			case tc.yaml != "":
				path = writeTestConfig(t, tc.yaml)
			case tc.stage == "open config":
				path = missing
			}
			var stdout bytes.Buffer
			err := run(t.Context(), []string{"--version=false", "--config=" + path}, &stdout)
			prefix := "load config: "
			if tc.stage != "" {
				prefix += fmt.Sprintf("%s %q: ", tc.stage, path)
			}
			if err == nil || !strings.HasPrefix(err.Error(), prefix) || !strings.Contains(err.Error(), tc.message) {
				t.Errorf("run(--config=%q) = %v, want prefix %q and detail %q", path, err, prefix, tc.message)
			}
			if tc.cause != nil && !errors.Is(err, tc.cause) {
				t.Errorf("run(--config=%q) = %v, want wrapped %v", path, err, tc.cause)
			}
			checkStdout(t, stdout.String(), "")
		})
	}
}

func TestRunDatabaseInitializationFailure(t *testing.T) {
	path := writeTestConfig(t, "database: {host: '127.0.0.1@invalid'}")
	var stdout bytes.Buffer
	err := run(t.Context(), []string{"--config", path}, &stdout)
	if err == nil || !strings.HasPrefix(err.Error(), "initialize mysql: open mysql: ") ||
		!strings.Contains(err.Error(), "default addr for network") {
		t.Errorf("run(malformed database host) = %v, want MySQL initialization error for an invalid DSN", err)
	}
	checkStdout(t, stdout.String(), "")
}

func TestRunDatabasePingFailure(t *testing.T) {
	dbPort := availableLoopbackPort(t)
	path := writeTestConfig(t, fmt.Sprintf("database: {host: 127.0.0.1, port: %d}\n", dbPort))

	ctx, cancel := context.WithTimeout(t.Context(), testWait)
	defer cancel()
	var stdout bytes.Buffer
	err := run(ctx, []string{"--config", path}, &stdout)
	prefix := fmt.Sprintf("database ping (127.0.0.1:%d/open_daily_english): ping mysql: ", dbPort)
	if !errors.Is(err, syscall.ECONNREFUSED) || !strings.HasPrefix(err.Error(), prefix) {
		t.Errorf("run(closed database port) = %v, want prefix %q wrapping ECONNREFUSED", err, prefix)
	}
	checkStdout(t, stdout.String(), "")
	checkRunWorkersStopped(t)
}

func TestMainCommand(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable() = %v, want nil", err)
	}
	for _, tc := range []struct {
		arg, stdout, errorLog string
	}{
		{arg: "--version", stdout: version.Current().String() + "\n"},
		{arg: "--unknown-flag", errorLog: `"level":"ERROR","msg":"API server stopped","error":"parse flags: flag provided but not defined: -unknown-flag"`},
	} {
		t.Run(tc.arg, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), testWait)
			defer cancel()
			cmd := exec.CommandContext(ctx, executable, mainChildArg, tc.arg)
			setChildCoverage(cmd)
			var stdout, stderr bytes.Buffer
			cmd.Stdout, cmd.Stderr = &stdout, &stderr
			err := cmd.Run()
			if tc.errorLog == "" {
				if err != nil || stderr.Len() != 0 {
					t.Errorf("api-server %s = (%v, stderr %q), want exit 0 and empty stderr", tc.arg, err, stderr.String())
				}
			} else {
				var exit *exec.ExitError
				if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(stderr.String(), tc.errorLog) {
					t.Errorf("api-server %s = (%v, stderr %q), want exit 1 with %s", tc.arg, err, stderr.String(), tc.errorLog)
				}
			}
			checkStdout(t, stdout.String(), tc.stdout)
		})
	}
}

// Merge subprocess counters into the parent go test coverage report.
func setChildCoverage(cmd *exec.Cmd) {
	if f := flag.Lookup("test.gocoverdir"); f != nil && f.Value.String() != "" {
		cmd.Env = append(cmd.Environ(), "GOCOVERDIR="+f.Value.String())
	}
}

func writeTestConfig(t *testing.T, yaml string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "api.yaml")
	if err := os.WriteFile(path, []byte(yaml), 0o600); err != nil {
		t.Fatalf("os.WriteFile(%q) = %v, want nil", path, err)
	}
	return path
}

func checkRunError(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil || err.Error() != want {
		t.Errorf("run() = %v, want %q", err, want)
	}
}

func checkStdout(t *testing.T, got, want string) {
	t.Helper()
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("stdout = %q, want %q (-want +got):\n%s", got, want, diff)
	}
}

func closeTestResource(t *testing.T, c io.Closer) {
	t.Helper()
	if err := c.Close(); err != nil {
		t.Errorf("%T.Close() = %v, want nil", c, err)
	}
}

func listenLoopback(t *testing.T) net.Listener {
	t.Helper()
	var lc net.ListenConfig
	ln, err := lc.Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen(127.0.0.1:0) = %v, want nil", err)
	}
	return ln
}

func setTestLogger(t *testing.T, handler slog.Handler) {
	t.Helper()
	previous := slog.Default()
	writer, flags := log.Writer(), log.Flags()
	slog.SetDefault(slog.New(handler))
	t.Cleanup(func() {
		slog.SetDefault(previous)
		log.SetOutput(writer)
		log.SetFlags(flags)
	})
}

func TestWarnIfNonLoopbackBind(t *testing.T) {
	var logs bytes.Buffer
	setTestLogger(t, slog.NewJSONHandler(&logs, nil))
	for _, tc := range []struct {
		host             string
		exposed, limiter bool
	}{
		{"127.0.0.1", false, false}, {"::1", false, false},
		{"::ffff:127.0.0.1", false, false}, {"localhost", false, false},
		{"0.0.0.0", true, false}, {"::", true, true}, {"", true, false},
	} {
		logs.Reset()
		warnIfNonLoopbackBind(config.ServerConfig{Host: tc.host, Port: config.DefaultAPIPort}, tc.limiter)
		got := logs.String()
		if !tc.exposed {
			if got != "" {
				t.Errorf("loopback host %q warned: %s", tc.host, got)
			}
		} else if !strings.Contains(got, `"level":"WARN"`) ||
			!strings.Contains(got, "/metrics and all routes are reachable without the gateway") ||
			!strings.Contains(got, fmt.Sprintf(`"go_rate_limiter_enabled":%t`, tc.limiter)) {
			t.Errorf("host %q lacks the exposure warning and limiter state: %s", tc.host, got)
		}
	}
}
