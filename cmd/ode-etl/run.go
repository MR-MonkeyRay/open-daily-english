// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pipeline"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

type commandRunner interface {
	Run(context.Context, config.Config, pipeline.Options) (any, error)
}

func runWith(ctx context.Context, args []string, stdout, stderr io.Writer, runner commandRunner) int {
	opts, err := parseArgs(args)
	if err != nil {
		_, _ = fmt.Fprint(stderr, usageLine)
		_, _ = fmt.Fprintf(stderr, "ode-etl: error: %s\n", err)
		return 2
	}
	if opts.help {
		writeHelp(stdout)
		return 0
	}
	if opts.showVersion {
		_, _ = fmt.Fprintln(stdout, version.Current())
		return 0
	}

	restore := configureLogging(stderr)
	defer restore()
	cfg, err := config.Load(opts.configPath)
	if err == nil {
		result, runErr := runner.Run(ctx, cfg, pipeline.Options{
			Mode: opts.mode, Command: opts.command, Force: opts.force, AllowShrink: opts.allowShrink,
			LockTimeout: opts.lockTimeout, ConfigPath: opts.configPath, PendingOnly: opts.pendingOnly,
		})
		err = runErr
		if err == nil {
			encoder := json.NewEncoder(stdout)
			encoder.SetEscapeHTML(false)
			if opts.command == pipeline.Import || opts.command == pipeline.VerifyOnly {
				encoder.SetIndent("", "  ")
			}
			if encodeErr := encoder.Encode(result); encodeErr != nil {
				err = fmt.Errorf("write result: %w", encodeErr)
			}
		}
	}
	if err == nil {
		return 0
	}
	if ctx.Err() != nil && errors.Is(err, ctx.Err()) {
		if !errors.Is(err, context.Canceled) || err.Error() != context.Canceled.Error() {
			slog.Error(err.Error())
		}
		return 130
	}
	slog.Error(err.Error())
	if errors.Is(err, publish.ErrLocked) {
		return 75
	}
	return 1
}
