package bootstrap

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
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
		wantRun   bool
		wantCalls int32
	}{
		{name: "disabled", cfg: config.BootstrapConfig{Enabled: false}},
		{name: "config missing", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile + ".missing", ETLCommand: command}},
		{name: "config is directory", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configDir, ETLCommand: command}},
		{name: "command missing", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile, ETLCommand: command + ".missing"}},
		{name: "command is not executable", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile, ETLCommand: nonExecutableCommand}},
		{name: "command is directory", cfg: config.BootstrapConfig{Enabled: true, ETLConfig: configFile, ETLCommand: commandDir}},
		{name: "sync failure is nonfatal", cfg: config.BootstrapConfig{Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command}, wantRun: true, wantCalls: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			executor := &fakeExecutor{err: errors.New("boom")}
			_, ran := Prepare(t.Context(), tc.cfg, executor)
			if ran != tc.wantRun || executor.calls.Load() != tc.wantCalls {
				t.Errorf("Prepare() = ran %v, calls %d; want %v, %d", ran, executor.calls.Load(), tc.wantRun, tc.wantCalls)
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

	result, err := (CommandExecutor{}).Run(t.Context(), cfg, true)
	if err != nil {
		t.Fatalf("CommandExecutor.Run() failed: %v", err)
	}
	if result.Bootstrap != "seeded" || result.DatasetVersion != 1 || !result.UpstreamPending || result.UpstreamMode != "full" {
		t.Errorf("CommandExecutor.Run() = %+v", result)
	}
	args, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	want := "--config\n" + cfg.ETLConfig + "\n--bootstrap\n--mode\nfull\n--lock-timeout\n600\n"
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
	if want := "--config\n" + cfg.ETLConfig + "\n--mode\nfull\n--lock-timeout\n1\n"; string(args) != want {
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

	_, ran := Prepare(t.Context(), config.BootstrapConfig{
		Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: "ode-etl",
	}, executor)
	if !ran || executor.calls.Load() != 1 {
		t.Fatalf("Prepare() = ran %v, calls %d; want true, 1", ran, executor.calls.Load())
	}
	if executor.cfg.ETLCommand != command {
		t.Errorf("resolved command = %q, want %q", executor.cfg.ETLCommand, command)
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

	_, ran := Prepare(ctx, config.BootstrapConfig{
		Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command,
	}, &fakeExecutor{err: context.Canceled})
	if !ran {
		t.Fatal("Prepare() did not run")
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

	_, ran := Prepare(t.Context(), config.BootstrapConfig{
		Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command,
	}, CommandExecutor{})
	if !ran {
		t.Fatal("Prepare() did not run")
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
				Enabled: true, Mode: "full", ETLConfig: configFile, ETLCommand: command, LockTimeout: 2 * time.Second,
			}
			executor := CommandExecutor{}

			result, ran := Prepare(t.Context(), cfg, executor)
			if !ran || result.UpstreamPending != pending || result.DatasetVersion != 1 {
				t.Fatalf("Prepare() = (%+v, %v), want upstream_pending=%t and version 1", result, ran, pending)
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
			if want := "--config\n" + configFile + "\n--mode\nfull\n--lock-timeout\n2\n"; string(args) != want {
				t.Errorf("upstream arguments = %q, want %q", args, want)
			}
		})
	}
}

func TestStartUpstreamExit75WarnsWithoutReload(t *testing.T) {
	dir := t.TempDir()
	command := filepath.Join(dir, "ode-etl")
	writeFile(t, command, "#!/bin/sh\nexit 75\n", 0o700)
	cfg := config.BootstrapConfig{Mode: "full", ETLCommand: command, ETLConfig: filepath.Join(dir, "etl.yaml")}
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	reloads := make(chan struct{}, 1)
	<-StartUpstream(t.Context(), cfg, CommandExecutor{}, fakeReloader{calls: reloads})
	if !strings.Contains(logs.String(), "another ETL run holds the lock") {
		t.Errorf("logs = %q, want lock warning", logs.String())
	}
	select {
	case <-reloads:
		t.Error("lock-held import reloaded snapshot")
	default:
	}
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
