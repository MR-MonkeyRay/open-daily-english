package bootstrap

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
)

type fakeExecutor struct {
	result Result
	err    error
	calls  atomic.Int32
	cfg    config.BootstrapConfig
}

func (f *fakeExecutor) Run(_ context.Context, cfg config.BootstrapConfig, _ bool) (Result, error) {
	f.calls.Add(1)
	f.cfg = cfg
	return f.result, f.err
}

type fakeReloader struct{ calls chan struct{} }

func (f fakeReloader) CheckAndReloadOnce(context.Context) bool {
	f.calls <- struct{}{}
	return true
}

func TestPrepareSkipAndFailurePaths(t *testing.T) {
	configDir := t.TempDir()
	configFile := filepath.Join(configDir, "etl.yaml")
	writeFile(t, configFile, "database: {}\n", 0o600)
	command := filepath.Join(t.TempDir(), "ode-etl")
	writeFile(t, command, "#!/bin/sh\nexit 0\n", 0o700)
	nonExecutableCommand := filepath.Join(t.TempDir(), "ode-etl")
	writeFile(t, nonExecutableCommand, "#!/bin/sh\nexit 0\n", 0o600)
	commandDir := t.TempDir()

	for _, tc := range []struct {
		name      string
		cfg       config.BootstrapConfig
		wantCalls int32
	}{
		{name: "disabled", cfg: config.BootstrapConfig{Enabled: false}},
		{name: "config missing", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile + ".missing", ETLCommand: command}},
		{name: "config is directory", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configDir, ETLCommand: command}},
		{name: "command missing", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile, ETLCommand: command + ".missing"}},
		{name: "command is not executable", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile, ETLCommand: nonExecutableCommand}},
		{name: "command is directory", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile, ETLCommand: commandDir}},
		{name: "sync failure is reported", cfg: config.BootstrapConfig{Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command}, wantCalls: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			executor := &fakeExecutor{err: errors.New("boom")}
			_, err := Prepare(t.Context(), tc.cfg, executor)
			wantFailure := tc.wantCalls > 0
			if executor.calls.Load() != tc.wantCalls || (err != nil) != wantFailure {
				t.Errorf("Prepare() = err %v, calls %d; want failure %v, calls %d", err, executor.calls.Load(), wantFailure, tc.wantCalls)
			}
		})
	}
}

func TestCommandExecutorBootstrapAndArguments(t *testing.T) {
	dir := t.TempDir()
	argsFile := filepath.Join(dir, "args")
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, command, fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' \"$@\" > %q\nprintf '%%s\\n' '{\"bootstrap\":\"seeded\",\"dataset_version\":1,\"upstream_pending\":true,\"upstream_mode\":\"full\"}'\n", argsFile), 0o700)
	cfg := config.BootstrapConfig{Mode: "full", ETLCommand: command, ETLConfig: filepath.Join(dir, "etl.yaml"), LockTimeout: 10 * time.Minute}

	writeFile(t, cfg.ETLConfig, "database: {}\n", 0o600)
	cfg.Enabled = true
	result, err := Prepare(t.Context(), cfg, CommandExecutor{})
	if err != nil {
		t.Fatalf("Prepare() failed: %v", err)
	}
	if result.Bootstrap != "seeded" || result.DatasetVersion != 1 || !result.UpstreamPending || result.UpstreamMode != "full" {
		t.Errorf("CommandExecutor.Run() = %+v", result)
	}
	args, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	want := "--config\n" + cfg.ETLConfig + "\n--bootstrap\n--mode\nfull\n--lock-timeout\n30\n"
	if string(args) != want {
		t.Errorf("arguments = %q, want %q", args, want)
	}
}

func TestCommandExecutorRoundsPositiveLockTimeoutUpToWholeSeconds(t *testing.T) {
	dir := t.TempDir()
	argsFile := filepath.Join(dir, "args")
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, command, fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' \"$@\" > %q\n", argsFile), 0o700)
	cfg := config.BootstrapConfig{
		Mode: "full", ETLCommand: command, ETLConfig: filepath.Join(dir, "etl.yaml"), LockTimeout: time.Nanosecond,
	}

	if _, err := (CommandExecutor{}).Run(t.Context(), cfg, false); err != nil {
		t.Fatalf("CommandExecutor.Run() failed: %v", err)
	}
	args, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	if want := "--config\n" + cfg.ETLConfig + "\n--pending-only\n--mode\nfull\n--lock-timeout\n1\n"; string(args) != want {
		t.Errorf("arguments = %q, want %q", args, want)
	}
}

func TestPrepareResolvesCommandFromPath(t *testing.T) {
	dir := t.TempDir()
	configFile := filepath.Join(dir, "etl.yaml")
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, configFile, "database: {}\n", 0o600)
	writeFile(t, command, "#!/bin/sh\nexit 0\n", 0o700)
	t.Setenv("PATH", dir)
	executor := &fakeExecutor{result: Result{Bootstrap: "initialized"}}

	_, err := Prepare(t.Context(), config.BootstrapConfig{
		Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: "ode-etl", LockTimeout: 2 * time.Second,
	}, executor)
	if err != nil || executor.calls.Load() != 1 {
		t.Fatalf("Prepare() = err %v, calls %d; want nil, 1", err, executor.calls.Load())
	}
	if executor.cfg.ETLCommand != command {
		t.Errorf("resolved command = %q, want %q", executor.cfg.ETLCommand, command)
	}
	if executor.cfg.LockTimeout != 2*time.Second {
		t.Errorf("bootstrap timeout = %s, want the shorter configured 2s", executor.cfg.LockTimeout)
	}
}

func TestPrepareCancellationLogsStopped(t *testing.T) {
	dir := t.TempDir()
	configFile := filepath.Join(dir, "etl.yaml")
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, configFile, "database: {}\n", 0o600)
	writeFile(t, command, "#!/bin/sh\nexit 0\n", 0o700)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	_, err := Prepare(ctx, config.BootstrapConfig{
		Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command,
	}, &fakeExecutor{err: context.Canceled})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Prepare() = %v, want context.Canceled", err)
	}
	if got := logs.String(); !strings.Contains(got, "level=INFO") || !strings.Contains(got, "Dataset bootstrap stopped") {
		t.Errorf("logs = %q, want INFO bootstrap stopped", got)
	}
	if strings.Contains(logs.String(), "level=ERROR") {
		t.Errorf("logs = %q, did not want ERROR", logs.String())
	}
}

func TestPrepareExit75Warns(t *testing.T) {
	dir := t.TempDir()
	configFile := filepath.Join(dir, "etl.yaml")
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, configFile, "database: {}\n", 0o600)
	writeFile(t, command, "#!/bin/sh\nexit 75\n", 0o700)
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	_, err := Prepare(t.Context(), config.BootstrapConfig{
		Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command,
	}, CommandExecutor{})
	if !errors.Is(err, ErrLockBusy) {
		t.Fatalf("Prepare() = %v, want ErrLockBusy", err)
	}
	if got := logs.String(); !strings.Contains(got, "level=WARN") || !strings.Contains(got, "another ETL run holds the lock") {
		t.Errorf("logs = %q, want lock warning", got)
	}
	if strings.Contains(logs.String(), "level=ERROR") {
		t.Errorf("logs = %q, did not want ERROR", logs.String())
	}
}

func TestPrepareAndStartPendingUpstream(t *testing.T) {
	for _, pending := range []bool{false, true} {
		t.Run(fmt.Sprintf("pending=%t", pending), func(t *testing.T) {
			dir := t.TempDir()
			configFile := filepath.Join(dir, "etl.yaml")
			command := filepath.Join(dir, "ode-etl")
			argsFile := filepath.Join(dir, "upstream-args")
			writeFile(t, configFile, "database: {}\n", 0o600)
			writeFile(t, command, fmt.Sprintf(`#!/bin/sh
case " $* " in
  *" --bootstrap "*) printf '%%s\n' '{"bootstrap":"initialized","dataset_version":1,"upstream_pending":%t,"upstream_mode":"full"}' ;;
  *) printf '%%s\n' "$@" > %q ;;
esac
`, pending, argsFile), 0o700)
			cfg := config.BootstrapConfig{
				Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command, LockTimeout: 10 * time.Minute,
			}
			executor := CommandExecutor{}

			result, err := Prepare(t.Context(), cfg, executor)
			if err != nil || result.UpstreamPending != pending || result.DatasetVersion != 1 {
				t.Fatalf("Prepare() = (%+v, %v), want upstream_pending=%t and version 1", result, err, pending)
			}
			if _, err := os.Stat(argsFile); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("upstream ran during Prepare: %v", err)
			}
			if !result.UpstreamPending {
				return
			}
			reloads := make(chan struct{}, 1)
			done := StartUpstream(t.Context(), cfg, executor, fakeReloader{calls: reloads})
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				t.Fatal("StartUpstream did not finish")
			}
			select {
			case <-reloads:
			default:
				t.Error("successful upstream import did not reload")
			}
			args, err := os.ReadFile(argsFile)
			if err != nil {
				t.Fatal(err)
			}
			if want := "--config\n" + configFile + "\n--pending-only\n--mode\nfull\n--lock-timeout\n600\n"; string(args) != want {
				t.Errorf("upstream arguments = %q, want %q", args, want)
			}
		})
	}
}

func TestStartUpstreamRetriesExit75(t *testing.T) {
	dir := t.TempDir()
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, command, "#!/bin/sh\nexit 75\n", 0o700)
	exitErr := exec.CommandContext(t.Context(), command).Run()
	var status *exec.ExitError
	if !errors.As(exitErr, &status) || status.ExitCode() != 75 {
		t.Fatalf("fixture did not exit 75: %v", exitErr)
	}
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		attempts := make(chan time.Duration, 2)
		reloads := make(chan struct{}, 1)
		var logs bytes.Buffer
		previous := slog.Default()
		slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
		defer slog.SetDefault(previous)
		executor := upstreamFunc(func(context.Context, config.BootstrapConfig, bool) (Result, error) {
			attempts <- time.Since(start)
			if len(attempts) == 1 {
				return Result{}, exitErr
			}
			return Result{}, nil
		})
		<-StartUpstream(t.Context(), config.BootstrapConfig{Mode: "full"}, executor, fakeReloader{calls: reloads})
		if len(attempts) != 2 || <-attempts != 0 || <-attempts != time.Minute || len(reloads) != 1 {
			t.Fatal("want a retry after one minute and a single reload")
		}
		if !strings.Contains(logs.String(), "another ETL run holds the lock") {
			t.Errorf("logs = %q, want lock warning", logs.String())
		}
	})
}

func TestCommandExecutorCancellationSendsInterrupt(t *testing.T) {
	dir := t.TempDir()
	started := filepath.Join(dir, "started")
	interrupted := filepath.Join(dir, "interrupted")
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, command, fmt.Sprintf("#!/bin/sh\ntrap 'echo yes > %q; exit 0' INT\necho yes > %q\nwhile :; do sleep 1; done\n", interrupted, started), 0o700)
	cfg := config.BootstrapConfig{Mode: "full", ETLCommand: command, ETLConfig: filepath.Join(dir, "etl.yaml")}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := (CommandExecutor{WaitDelay: 2 * time.Second}).Run(ctx, cfg, false)
		done <- err
	}()
	waitForFile(t, started)
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Error("canceled command returned nil error")
		}
	case <-time.After(4 * time.Second):
		t.Fatal("canceled command did not return")
	}
	waitForFile(t, interrupted)
}

func writeFile(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
}

func waitForFile(t *testing.T, path string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(path); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("file %s was not created", path)
}

type upstreamFunc func(context.Context, config.BootstrapConfig, bool) (Result, error)

func (f upstreamFunc) Run(ctx context.Context, cfg config.BootstrapConfig, bootstrap bool) (Result, error) {
	return f(ctx, cfg, bootstrap)
}

func TestStartUpstreamRetriesWithCappedDelay(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		attempts := make(chan time.Duration, 7)
		reloads := make(chan struct{}, 1)
		executor := upstreamFunc(func(context.Context, config.BootstrapConfig, bool) (Result, error) {
			attempts <- time.Since(start)
			if len(attempts) < cap(attempts) {
				return Result{}, errors.New("transient download error")
			}
			return Result{}, nil
		})
		<-StartUpstream(t.Context(), config.BootstrapConfig{Mode: "full"}, executor, fakeReloader{calls: reloads})
		for _, minutes := range []int{0, 1, 6, 21, 81, 141, 201} {
			select {
			case got := <-attempts:
				if want := time.Duration(minutes) * time.Minute; got != want {
					t.Errorf("attempt at %s, want %s", got, want)
				}
			default:
				t.Fatalf("no attempt at minute %d", minutes)
			}
		}
		if len(reloads) != 1 {
			t.Fatal("expected one reload")
		}
	})
}

func TestStartUpstreamStopsDuringBackoff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		calls := 0
		executor := upstreamFunc(func(context.Context, config.BootstrapConfig, bool) (Result, error) {
			calls++
			return Result{}, errors.New("transient download error")
		})
		reloads := make(chan struct{}, 1)
		done := StartUpstream(ctx, config.BootstrapConfig{Mode: "full"}, executor, fakeReloader{calls: reloads})
		synctest.Wait()
		cancel()
		<-done
		if calls != 1 || len(reloads) != 0 {
			t.Fatalf("attempts=%d, reloads=%d; want 1, 0", calls, len(reloads))
		}
	})
}
