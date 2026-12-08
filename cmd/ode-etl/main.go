// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"context"
	"io"
	"os"
	"os/signal"
	"syscall"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pipeline"
)

func main() {
	ctx, stop := signalContext(context.Background())
	code := run(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

func signalContext(parent context.Context) (context.Context, context.CancelFunc) {
	return signal.NotifyContext(parent, os.Interrupt, syscall.SIGTERM)
}

func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return runWith(ctx, args, stdout, stderr, pipeline.Runner{})
}
