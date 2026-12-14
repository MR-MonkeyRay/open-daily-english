// Package bootstrap supervises ode-etl during API server startup.
package bootstrap

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"strconv"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
)

// Result is the machine-readable result of ode-etl --bootstrap.
type Result struct {
	Bootstrap       string `json:"bootstrap"`
	DatasetVersion  uint64 `json:"dataset_version"`
	UpstreamPending bool   `json:"upstream_pending"`
	UpstreamMode    string `json:"upstream_mode"`
}

// Executor runs an ETL command. It is implemented by CommandExecutor and test fakes.
type Executor interface {
	Run(context.Context, config.BootstrapConfig, bool) (Result, error)
}

// Reloader reloads the in-memory dataset after a successful background import.
type Reloader interface {
	CheckAndReloadOnce(context.Context) bool
}

// CommandExecutor runs ode-etl as a directly supervised child process.
type CommandExecutor struct {
	Stderr    io.Writer
	WaitDelay time.Duration
}

// Run invokes ode-etl and parses its JSON stdout for bootstrap runs.
func (e CommandExecutor) Run(ctx context.Context, cfg config.BootstrapConfig, bootstrap bool) (Result, error) {
	args := []string{"--config", cfg.ETLConfig}
	if bootstrap {
		args = append(args, "--bootstrap")
	} else {
		args = append(args, "--pending-only")
	}
	// ode-etl takes whole seconds; round a fractional timeout up, not down to "fail fast".
	wholeSeconds := int64(cfg.LockTimeout / time.Second)
	if cfg.LockTimeout > 0 && cfg.LockTimeout%time.Second != 0 {
		wholeSeconds++
	}
	args = append(args, "--mode", cfg.Mode, "--lock-timeout", strconv.FormatInt(wholeSeconds, 10))
	cmd := exec.CommandContext(ctx, cfg.ETLCommand, args...)
	cmd.Cancel = func() error {
		err := cmd.Process.Signal(os.Interrupt)
		if errors.Is(err, os.ErrProcessDone) {
			return nil
		}
		return err
	}
	cmd.WaitDelay = e.WaitDelay
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = 15 * time.Second
	}
	cmd.Stderr = e.Stderr
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil {
		return Result{}, fmt.Errorf("run %s: %w", cfg.ETLCommand, err)
	}
	if !bootstrap {
		return Result{}, nil
	}
	var result Result
	if err := json.Unmarshal(stdout.Bytes(), &result); err != nil {
		return Result{}, fmt.Errorf("parse %s bootstrap result: %w", cfg.ETLCommand, err)
	}
	return result, nil
}

// ErrLockBusy reports that the synchronous bootstrap could not acquire the ETL lock.
var ErrLockBusy = errors.New("another ETL run holds the lock")

// Prepare runs synchronous bootstrap when it is enabled and its files are available.
func Prepare(ctx context.Context, cfg config.BootstrapConfig, executor Executor) (Result, error) {
	if !cfg.Enabled {
		slog.InfoContext(ctx, "Dataset bootstrap skipped", "reason", "disabled in configuration")
		return Result{}, nil
	}
	if info, err := os.Stat(cfg.ETLConfig); err != nil || !info.Mode().IsRegular() {
		reason := "writer config not mounted as a regular file"
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			reason = err.Error()
		}
		slog.InfoContext(ctx, "Dataset bootstrap skipped", "reason", reason, "etl_config", cfg.ETLConfig)
		return Result{}, nil
	}
	resolvedCommand, err := exec.LookPath(cfg.ETLCommand)
	if err != nil {
		slog.InfoContext(ctx, "Dataset bootstrap skipped", "reason", "ETL command not found or not executable", "etl_command", cfg.ETLCommand)
		return Result{}, nil
	}
	info, err := os.Stat(resolvedCommand)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0 {
		reason := "ETL command not found or not executable"
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			reason = err.Error()
		}
		slog.InfoContext(ctx, "Dataset bootstrap skipped", "reason", reason, "etl_command", cfg.ETLCommand)
		return Result{}, nil
	}
	cfg.ETLCommand = resolvedCommand
	// Keep lock contention from consuming the startup healthcheck window.
	// Only this copy is capped; the background import gets the configured wait.
	cfg.LockTimeout = min(cfg.LockTimeout, 30*time.Second)

	result, err := executor.Run(ctx, cfg, true)
	if ctx.Err() != nil {
		slog.InfoContext(ctx, "Dataset bootstrap stopped", "error", ctx.Err())
		return Result{}, ctx.Err()
	}
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 75 {
			slog.WarnContext(ctx, "Dataset bootstrap skipped because another ETL run holds the lock",
				"command", manualCommand(cfg.Mode))
			return Result{}, ErrLockBusy
		}
		slog.ErrorContext(ctx, "Dataset bootstrap failed; run the ETL manually",
			"error", err, "command", manualCommand(cfg.Mode))
		return Result{}, err
	}
	slog.InfoContext(ctx, "Dataset bootstrap completed", "status", result.Bootstrap,
		"dataset_version", result.DatasetVersion, "upstream_pending", result.UpstreamPending)
	return result, nil
}

// StartUpstream starts the pending upstream import in the background.
func StartUpstream(ctx context.Context, cfg config.BootstrapConfig, executor Executor, reloader Reloader) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		delays := [...]time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, time.Hour}
		for attempt := 0; ctx.Err() == nil; attempt = min(attempt+1, len(delays)-1) {
			_, err := executor.Run(ctx, cfg, false)
			if ctx.Err() != nil {
				return
			}
			if err == nil {
				slog.InfoContext(ctx, "Background upstream import finished", "mode", cfg.Mode)
				reloader.CheckAndReloadOnce(ctx)
				return
			}
			delay := delays[attempt]
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) && exitErr.ExitCode() == 75 {
				slog.WarnContext(ctx, "Retrying background upstream import because another ETL run holds the lock", "retry_in", delay)
			} else {
				slog.ErrorContext(ctx, "Background upstream import failed; will retry",
					"error", err, "retry_in", delay, "command", manualCommand(cfg.Mode))
			}
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
	}()
	return done
}

func manualCommand(mode string) string {
	return "docker compose exec api-server ode-etl --mode " + mode
}
