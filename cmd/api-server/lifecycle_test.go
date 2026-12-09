package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/pprof"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

const testWait = 10 * time.Second

func TestRunDatabaseAuthenticationFailureWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	path := writeTestConfig(t, fmt.Sprintf(`database:
  host: 127.0.0.1
  port: %d
  name: open_daily_english
  user: ode_api_ro
  password: wrong-test-password
`, mysqlPort))

	ctx, cancel := context.WithTimeout(t.Context(), testWait)
	defer cancel()
	var stdout bytes.Buffer
	err := run(ctx, []string{"--config", path}, &stdout)
	var dbErr *mysql.MySQLError
	prefix := fmt.Sprintf("database ping (127.0.0.1:%d/open_daily_english): ping mysql: ", mysqlPort)
	if !errors.As(err, &dbErr) || dbErr.Number != 1045 || !strings.HasPrefix(err.Error(), prefix) {
		t.Errorf("run(wrong database password) = %v, want %q wrapping MySQL access denied (1045)", err, prefix)
	}
	checkStdout(t, stdout.String(), "")
	checkRunWorkersStopped(t)
}

func TestRunSnapshotFailureWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	port := availableLoopbackPort(t)
	path := liveConfig(t, port, mysqlPort, "information_schema", time.Second)

	ctx, cancel := context.WithTimeout(t.Context(), testWait)
	defer cancel()
	var stdout bytes.Buffer
	err := run(ctx, []string{"--config", path}, &stdout)
	var dbErr *mysql.MySQLError
	if !errors.As(err, &dbErr) || string(dbErr.SQLState[:]) != "42S02" ||
		!strings.HasPrefix(err.Error(), "load initial snapshot (mount etl.yaml for automatic bootstrap or run ode-etl manually): query dataset_meta summary: ") {
		t.Errorf("run(information_schema) = %v, want initial snapshot failure wrapping MySQL table-not-found", err)
	}
	checkStdout(t, stdout.String(), "")
	checkServerStopped(t, httpAddr(port))
	checkRunWorkersStopped(t)
}

func TestRunAfterBootstrapLockBusyWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	for _, database := range []string{"open_daily_english", "information_schema"} {
		t.Run(database, func(t *testing.T) {
			dir := t.TempDir()
			command := filepath.Join(dir, "ode-etl")
			if err := os.WriteFile(command, []byte("#!/bin/sh\nexit 75\n"), 0o700); err != nil {
				t.Fatal(err)
			}
			port := availableLoopbackPort(t)
			path := withBootstrapConfig(t, liveConfig(t, port, mysqlPort, database, time.Second), command)
			server, cancel := startTestRun(t, path, func() {})
			addr := httpAddr(port)
			if database == "open_daily_english" {
				waitForReadiness(t, testHTTPClient(t), addr, server.done)
				cancel()
				awaitTestDone(t, server.done, "shutdown")
				if server.err != nil {
					t.Fatalf("run() = %v, want clean shutdown", server.err)
				}
			} else {
				awaitTestDone(t, server.done, "startup failure")
				var dbErr *mysql.MySQLError
				if !errors.As(server.err, &dbErr) || string(dbErr.SQLState[:]) != "42S02" ||
					!strings.Contains(server.err.Error(), "load initial snapshot (ETL lock busy;") {
					t.Fatalf("run() = %v, want ETL lock busy and missing dataset error", server.err)
				}
				checkServerStopped(t, addr)
			}
		})
	}
}

func withBootstrapConfig(t *testing.T, path, command string) string {
	t.Helper()
	yaml, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	writerCfg := filepath.Join(t.TempDir(), "etl.yaml")
	if err := os.WriteFile(writerCfg, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	return writeTestConfig(t, string(yaml)+fmt.Sprintf("bootstrap: {enabled: true, etl_command: %q, etl_config: %q}\n", command, writerCfg))
}

func TestRunStopsWhenBootstrapIsCanceledWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	dir := t.TempDir()
	command := filepath.Join(dir, "ode-etl")
	started := filepath.Join(dir, "started")
	t.Setenv("TEST_BOOTSTRAP_STARTED", started)
	if err := os.WriteFile(command, []byte(`#!/bin/sh
trap 'exit 130' INT
touch "$TEST_BOOTSTRAP_STARTED"
while :; do sleep 0.05; done
`), 0o700); err != nil {
		t.Fatal(err)
	}
	// information_schema has no snapshot to load. Reaching Init would
	// therefore turn cancellation during bootstrap into a startup error.
	port := availableLoopbackPort(t)
	path := withBootstrapConfig(t, liveConfig(t, port, mysqlPort, "information_schema", time.Second), command)
	server, cancel := startTestRun(t, path, func() {})
	waitForETLMarker(t, started, server)
	cancel()
	awaitTestDone(t, server.done, "bootstrap cancellation")
	if server.err != nil {
		t.Errorf("run() after cancellation during bootstrap = %v, want nil", server.err)
	}
	checkServerStopped(t, httpAddr(port))
}

func waitForETLMarker(t *testing.T, path string, server *testRun) {
	t.Helper()
	timeout := time.NewTimer(testWait)
	defer timeout.Stop()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		if _, err := os.Stat(path); err == nil {
			break
		} else if !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		select {
		case <-server.done:
			t.Fatalf("run() ended before %s was created: %v", path, server.err)
		case <-timeout.C:
			t.Fatalf("%s was not created", path)
		case <-ticker.C:
		}
	}
}

func TestRunListenFailureWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	ln := listenLoopback(t)
	defer closeTestResource(t, ln)
	port := ln.Addr().(*net.TCPAddr).Port
	path := liveConfig(t, port, mysqlPort, "open_daily_english", time.Second)

	// Outlive checkRunWorkersStopped so caller cancellation cannot stop the workers.
	ctx, cancel := context.WithTimeout(t.Context(), 3*testWait)
	defer cancel()
	var stdout bytes.Buffer
	err := run(ctx, []string{"--config", path}, &stdout)
	var opErr *net.OpError
	if !errors.Is(err, syscall.EADDRINUSE) || !errors.As(err, &opErr) ||
		opErr.Op != "listen" || opErr.Addr.String() != ln.Addr().String() ||
		!strings.HasPrefix(err.Error(), "http server: ") {
		t.Errorf("run(occupied HTTP address %s) = %v, want http server listen error wrapping EADDRINUSE", ln.Addr(), err)
	}
	checkStdout(t, stdout.String(), "")
	// run owns its workers: they stop even though the caller's context is still live.
	checkRunWorkersStopped(t)
	if ctx.Err() != nil {
		t.Errorf("caller context = %v, want still live while checking workers", ctx.Err())
	}
}

func TestRunFullServerLifecycleWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	for _, tc := range []struct {
		name    string
		timeout time.Duration
		want    error
	}{
		{"drain active request", 5 * time.Second, nil},
		{"shutdown deadline", 100 * time.Millisecond, context.DeadlineExceeded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			port := availableLoopbackPort(t)
			addr := httpAddr(port)
			path := liveConfig(t, port, mysqlPort, "open_daily_english", tc.timeout)
			var started, interrupted string
			if tc.want == nil {
				dir := t.TempDir()
				command := filepath.Join(dir, "ode-etl")
				started = filepath.Join(dir, "started")
				interrupted = filepath.Join(dir, "interrupted")
				t.Setenv("TEST_ETL_STARTED", started)
				t.Setenv("TEST_ETL_INTERRUPTED", interrupted)
				if err := os.WriteFile(command, []byte(`#!/bin/sh
case " $* " in
  *" --bootstrap "*) echo '{"bootstrap":"initialized","dataset_version":1,"upstream_pending":true}'; exit 0 ;;
esac
trap 'touch "$TEST_ETL_INTERRUPTED"; exit 130' INT
touch "$TEST_ETL_STARTED"
while :; do sleep 0.05; done
`), 0o700); err != nil {
					t.Fatal(err)
				}
				path = withBootstrapConfig(t, path, command)
			}
			release, entered := holdLiveRequest(t)

			server, cancel := startTestRun(t, path, release)
			client := testHTTPClient(t)
			waitForReadiness(t, client, addr, server.done)
			if started != "" {
				waitForETLMarker(t, started, server)
			}

			requestDone := make(chan struct{})
			var requestErr error
			go func() {
				status, body, err := getTestEndpoint(t.Context(), client, addr, "/livez")
				requestErr = err
				if err == nil && (status != http.StatusOK || body != "{\"status\":\"ok\"}\n") {
					requestErr = fmt.Errorf("GET /livez = (%d, %q), want (200, status ok)", status, body)
				}
				close(requestDone)
			}()
			t.Cleanup(func() {
				release()
				awaitTestDone(t, requestDone, "GET /livez cleanup")
			})

			awaitTestDone(t, entered, "in-flight /livez handler")
			shutdownStart := time.Now()
			cancel()
			checkServerStopped(t, addr)
			if tc.want == nil {
				// The ETL child must receive SIGINT before the HTTP request drains.
				waitForETLMarker(t, interrupted, server)
				select {
				case <-server.done:
					t.Errorf("run() returned %v while a request was active, want it to drain the request", server.err)
				default:
				}
				release()
			}
			awaitTestDone(t, server.done, "run() shutdown")
			if !errors.Is(server.err, tc.want) {
				t.Errorf("run() after cancellation = %v, want %v", server.err, tc.want)
			}
			if elapsed := time.Since(shutdownStart); tc.want != nil && elapsed < tc.timeout {
				t.Errorf("run() shut down in %s, want to wait at least %s for the active request", elapsed, tc.timeout)
			}
			checkStdout(t, server.stdout.String(), "")
			if tc.want != nil {
				// A timed-out shutdown closes the connection; the handler is still held.
				awaitTestDone(t, requestDone, "GET /livez after shutdown deadline")
				var netErr net.Error
				if requestErr == nil || errors.As(requestErr, &netErr) && netErr.Timeout() {
					t.Errorf("GET /livez after shutdown deadline = %v, want the server to close the connection", requestErr)
				}
			}
			release()
			awaitTestDone(t, requestDone, "GET /livez after shutdown")
			if tc.want == nil && requestErr != nil {
				t.Errorf("GET /livez after graceful shutdown = %v, want a complete 200 response", requestErr)
			}
		})
	}
}

// The access log runs before the handler returns, so holding just /livez keeps
// one request active without depending on TCP buffering or the database driver.
func holdLiveRequest(t *testing.T) (func(), <-chan struct{}) {
	t.Helper()
	entered := make(chan struct{})
	release := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	setTestLogger(t, &gatedRequestLog{Handler: slog.NewTextHandler(os.Stderr, nil), entered: entered, release: release})
	t.Cleanup(unblock)
	return unblock, entered
}

type gatedRequestLog struct {
	slog.Handler
	entered chan struct{}
	release <-chan struct{}
	once    sync.Once
}

func (h *gatedRequestLog) Handle(ctx context.Context, record slog.Record) error {
	if record.Message == "HTTP request" {
		record.Attrs(func(attr slog.Attr) bool {
			if attr.Key == "path" && attr.Value.String() == "/livez" {
				h.once.Do(func() { close(h.entered) })
				<-h.release
				return false
			}
			return true
		})
	}
	return h.Handler.Handle(ctx, record)
}

func TestMainSignalWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	executable, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable() = %v, want nil", err)
	}
	for _, sig := range []os.Signal{os.Interrupt, syscall.SIGTERM} {
		t.Run(sig.String(), func(t *testing.T) {
			port := availableLoopbackPort(t)
			addr := httpAddr(port)
			path := liveConfig(t, port, mysqlPort, "open_daily_english", time.Second)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			cmd := exec.CommandContext(ctx, executable, mainChildArg, "--config", path)
			setChildCoverage(cmd)
			var stdout, stderr bytes.Buffer
			cmd.Stdout, cmd.Stderr = &stdout, &stderr
			if err := cmd.Start(); err != nil {
				t.Fatalf("api-server child start = %v, want nil", err)
			}
			done := make(chan struct{})
			var waitErr error
			go func() {
				waitErr = cmd.Wait()
				close(done)
			}()
			t.Cleanup(func() {
				cancel()
				awaitTestDone(t, done, "api-server child cleanup")
			})

			waitForReadiness(t, testHTTPClient(t), addr, done)
			if err := cmd.Process.Signal(sig); err != nil {
				t.Fatalf("api-server child Signal(%s) = %v, want nil", sig, err)
			}
			awaitTestDone(t, done, "api-server child shutdown")
			if waitErr != nil || !strings.Contains(stderr.String(), `"msg":"Shutting down API server"`) ||
				strings.Contains(stderr.String(), `"msg":"API server stopped"`) {
				t.Errorf("api-server after %s = (%v, stderr %q), want clean exit with shutdown log", sig, waitErr, stderr.String())
			}
			checkStdout(t, stdout.String(), "")
			checkServerStopped(t, addr)
		})
	}
}

func liveMySQLPort(t *testing.T) int {
	t.Helper()
	raw := os.Getenv("TEST_MYSQL_PORT")
	if raw == "" {
		t.Skip("TEST_MYSQL_PORT not set")
	}
	port, err := strconv.Atoi(raw)
	if err != nil || port < 1 || port > 65535 {
		t.Fatalf("TEST_MYSQL_PORT = %q, want a TCP port", raw)
	}
	return port
}

func liveConfig(t *testing.T, httpPort, mysqlPort int, database string, shutdown time.Duration) string {
	t.Helper()
	return writeTestConfig(t, fmt.Sprintf(`server:
  host: 127.0.0.1
  port: %d
  timezone: Asia/Shanghai
  shutdown_timeout: %s
database:
  host: 127.0.0.1
  port: %d
  name: %q
  user: ode_api_ro
  password: api_pass_test
lexicon:
  daily_secret_salt: lifecycle-test-salt
  reload_poll_interval: 30s
`, httpPort, shutdown, mysqlPort, database))
}

func availableLoopbackPort(t *testing.T) int {
	t.Helper()
	ln := listenLoopback(t)
	port := ln.Addr().(*net.TCPAddr).Port
	closeTestResource(t, ln)
	return port
}

func httpAddr(port int) string {
	return net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
}

type testRun struct {
	done   chan struct{}
	err    error
	stdout bytes.Buffer
}

func startTestRun(t *testing.T, path string, release func()) (*testRun, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	server := &testRun{done: make(chan struct{})}
	go func() {
		server.err = run(ctx, []string{"--config", path}, &server.stdout)
		close(server.done)
	}()
	t.Cleanup(func() {
		release()
		cancel()
		awaitTestDone(t, server.done, "run() cleanup")
		checkRunWorkersStopped(t)
	})
	return server, cancel
}

func testHTTPClient(t *testing.T) *http.Client {
	t.Helper()
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: testWait}
	t.Cleanup(client.CloseIdleConnections)
	return client
}

func getTestEndpoint(ctx context.Context, client *http.Client, addr, path string) (int, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+addr+path, nil)
	if err != nil {
		return 0, "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, "", err
	}
	body, readErr := io.ReadAll(resp.Body)
	closeErr := resp.Body.Close()
	return resp.StatusCode, string(body), errors.Join(readErr, closeErr)
}

func waitForReadiness(t *testing.T, client *http.Client, addr string, exited <-chan struct{}) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), testWait)
	defer cancel()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		status, body, err := getTestEndpoint(ctx, client, addr, "/readyz")
		if err == nil && status == http.StatusOK {
			var got, want struct {
				Status         string `json:"status"`
				Version        string `json:"version"`
				DatasetVersion uint64 `json:"dataset_version"`
				ServerTimezone string `json:"server_timezone"`
			}
			if err := json.Unmarshal([]byte(body), &got); err != nil {
				t.Fatalf("GET /readyz body = %q (%v), want readiness JSON", body, err)
			}
			want.Status = "ok"
			want.Version = version.Current().Version
			want.DatasetVersion = got.DatasetVersion
			want.ServerTimezone = "Asia/Shanghai"
			if diff := cmp.Diff(want, got); got.DatasetVersion == 0 || diff != "" {
				t.Errorf("GET /readyz = %+v, want status ok, nonzero dataset version, version %q and timezone Asia/Shanghai (-want +got):\n%s", got, want.Version, diff)
			}
			return
		}
		select {
		case <-exited:
			t.Fatalf("GET /readyz = (%d, %q, %v), want ready before server exited", status, body, err)
		case <-ctx.Done():
			t.Fatalf("GET /readyz = (%d, %q, %v), want ready within %s", status, body, err, testWait)
		case <-ticker.C:
		}
	}
}

func checkServerStopped(t *testing.T, addr string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), testWait)
	defer cancel()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	var dial net.Dialer
	for {
		conn, err := dial.DialContext(ctx, "tcp", addr)
		if errors.Is(err, syscall.ECONNREFUSED) {
			return
		}
		if err == nil {
			closeTestResource(t, conn)
		}
		select {
		case <-ctx.Done():
			t.Fatalf("Dial(%s) = %v, want ECONNREFUSED", addr, err)
		case <-ticker.C:
		}
	}
}

func checkRunWorkersStopped(t *testing.T) {
	t.Helper()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.NewTimer(testWait)
	defer deadline.Stop()
	for {
		var buf bytes.Buffer
		if err := pprof.Lookup("goroutine").WriteTo(&buf, 2); err != nil {
			t.Fatalf("goroutine profile = %v, want nil", err)
		}
		var active []string
		for _, stack := range strings.Split(buf.String(), "\n\n") {
			if strings.Contains(stack, "internal/store.(*Reloader).") ||
				strings.Contains(stack, "database/sql.(*DB).connectionOpener(") ||
				strings.Contains(stack, "main.run in goroutine ") ||
				strings.Contains(stack, "net/http.(*conn).serve(") {
				active = append(active, stack)
			}
		}
		if len(active) == 0 {
			return
		}
		select {
		case <-deadline.C:
			t.Errorf("run() workers still active = %s, want none", strings.Join(active, "\n\n"))
			return
		case <-ticker.C:
		}
	}
}

func awaitTestDone(t *testing.T, done <-chan struct{}, event string) {
	t.Helper()
	timer := time.NewTimer(testWait)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		t.Fatalf("%s = still running after %s, want completion", event, testWait)
	}
}

func TestRunPersistsUsageOnGracefulShutdownWithLiveMySQL(t *testing.T) {
	mysqlPort := liveMySQLPort(t)
	port := availableLoopbackPort(t)
	base := liveConfig(t, port, mysqlPort, "open_daily_english", 5*time.Second)
	configBytes, err := os.ReadFile(base)
	if err != nil {
		t.Fatal(err)
	}
	dataFile := filepath.Join(t.TempDir(), "usage.json")
	path := writeTestConfig(t, string(configBytes)+fmt.Sprintf(`
bootstrap:
  enabled: false
stats:
  enabled: true
  flush_interval: 1h
  data_file: %q
`, dataFile))
	server, cancel := startTestRun(t, path, func() {})
	client := testHTTPClient(t)
	addr := httpAddr(port)
	waitForReadiness(t, client, addr, server.done)
	status, body, err := getTestEndpoint(t.Context(), client, addr, "/api/v1/dictionary?q=serendipity")
	if err != nil || status != http.StatusOK {
		t.Fatalf("counted dictionary request = %d, %q, %v", status, body, err)
	}
	if _, err := os.Stat(dataFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stat before shutdown = %v, want no usage file yet", err)
	}

	cancel()
	awaitTestDone(t, server.done, "run() graceful shutdown")
	if server.err != nil {
		t.Fatal(server.err)
	}
	clk, err := clock.New("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	restored := usagestats.New(usagestats.Options{Enabled: true, Clock: clk, DataFile: dataFile})
	summary := restored.Snapshot().Summarize("7d", clk.Now())
	if summary == nil || summary.TotalRequests != 1 || len(summary.ByEndpoint) != 1 ||
		summary.ByEndpoint[0].Name != "dictionary_search" || summary.ByEndpoint[0].Count != 1 {
		t.Fatalf("restored summary = %+v, want 1 dictionary search", summary)
	}
}
