// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"errors"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestBinaryUsageAndVersion(t *testing.T) {
	binary := filepath.Join(t.TempDir(), "ode-etl")
	if runtime.GOOS == "windows" {
		binary += ".exe"
	}
	build := exec.Command("go", "build", "-o", binary, ".")
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, output)
	}

	version := exec.Command(binary, "--version")
	output, err := version.CombinedOutput()
	if err != nil {
		t.Fatalf("--version: %v\n%s", err, output)
	}
	if !strings.HasPrefix(string(output), "open-daily-english ") {
		t.Fatalf("--version = %q", output)
	}

	bad := exec.Command(binary, "--mode", "nightly")
	output, err = bad.CombinedOutput()
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 2 {
		t.Fatalf("bad mode error = %v, output=%s", err, output)
	}
	if !strings.Contains(string(output), "usage: ode-etl") || !strings.Contains(string(output), "invalid choice: 'nightly'") {
		t.Fatalf("bad mode output = %q", output)
	}
}
