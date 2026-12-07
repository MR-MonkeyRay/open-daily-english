// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"syscall"
	"testing"
	"time"
)

func TestSignalScopeKeepsCleanupProtected(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix signal behavior")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestSignalHelper$")
	cmd.Env = append(os.Environ(), "ODE_ETL_SIGNAL_HELPER=1")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	waited := false
	defer func() {
		if !waited {
			cancel()
			_ = cmd.Wait()
		}
	}()
	scanner := bufio.NewScanner(stdout)
	if !scanner.Scan() || scanner.Text() != "READY" {
		t.Fatalf("helper did not become ready: %q (%v)", scanner.Text(), scanner.Err())
	}
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	if !scanner.Scan() || scanner.Text() != "CLEANUP" {
		t.Fatalf("helper did not start cleanup: %q (%v)", scanner.Text(), scanner.Err())
	}
	if err := cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	var lines []string
	for scanner.Scan() {
		lines = append(lines, scanner.Text())
	}
	err = cmd.Wait()
	waited = true
	if err != nil {
		t.Fatalf("second signal escaped signal scope: %v", err)
	}
	if !slices.Contains(lines, "DONE") {
		t.Fatalf("cleanup output = %q, want DONE", lines)
	}
}

func TestSignalHelper(t *testing.T) {
	if os.Getenv("ODE_ETL_SIGNAL_HELPER") != "1" {
		return
	}
	ctx, stop := signalContext(t.Context())
	defer stop()
	fmt.Println("READY")
	<-ctx.Done()
	fmt.Println("CLEANUP")
	time.Sleep(150 * time.Millisecond)
	fmt.Println("DONE")
}
