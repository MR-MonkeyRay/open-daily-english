// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"bytes"
	"context"
	"errors"
	"log"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pipeline"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
)

type testRunner struct {
	result any
	err    error
	fail   *testing.T
}

func (r testRunner) Run(context.Context, config.Config, pipeline.Options) (any, error) {
	if r.fail != nil {
		r.fail.Fatal("pipeline ran")
	}
	return r.result, r.err
}

func TestParseArgs(t *testing.T) {
	tests := []struct {
		name string
		args []string
		want options
	}{
		{name: "pending import", args: []string{"--pending-only"}, want: options{configPath: config.DefaultPath(), pendingOnly: true}},
		{name: "defaults", want: options{configPath: config.DefaultPath()}},
		{name: "all import options", args: []string{"--config", "x.yaml", "--mode=full", "--force", "--lock-timeout", "08"}, want: options{configPath: "x.yaml", mode: "full", force: true, lockTimeout: 8}},
		{name: "Python decimal integer", args: []string{"--lock-timeout", " +１_０ "}, want: options{configPath: config.DefaultPath(), lockTimeout: 10}},
		{name: "verify", args: []string{"--verify-only"}, want: options{configPath: config.DefaultPath(), command: pipeline.VerifyOnly}},
		{name: "migrate", args: []string{"--migrate-only"}, want: options{configPath: config.DefaultPath(), command: pipeline.MigrateOnly}},
		{name: "bootstrap prefix", args: []string{"--boot"}, want: options{configPath: config.DefaultPath(), command: pipeline.Bootstrap}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := parseArgs(tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Fatalf("parseArgs() = %#v, want %#v", got, tt.want)
			}
		})
	}
}

func TestUsageErrors(t *testing.T) {
	for _, tt := range []struct {
		name    string
		args    []string
		message string
	}{
		{"bad mode", []string{"--mode", "nightly"}, "invalid choice: 'nightly' (choose from 'seed', 'incremental', 'full')"},
		{"negative timeout", []string{"--lock-timeout", "-1"}, "--lock-timeout must be at least 0"},
		{"exclusive commands", []string{"--verify-only", "--bootstrap"}, "argument --bootstrap: not allowed with argument --verify-only"},
		{"missing value", []string{"--config", "--force"}, "argument --config: expected one argument"},
		{"noninteger timeout", []string{"--lock-timeout", "1.5"}, "argument --lock-timeout: invalid int value: '1.5'"},
		{"single hyphen long flag", []string{"-force"}, "unrecognized arguments: -force"},
		{"position", []string{"extra"}, "unrecognized arguments: extra"},
		{"empty mode", []string{"--mode="}, "invalid choice: ''"},
		{"pending-only explicit value", []string{"--pending-only=true"}, "ignored explicit argument"},
		{"pending-only with maintenance", []string{"--migrate-only", "--pending-only"}, "--pending-only is only allowed for imports"},
		{"boolean value", []string{"--force=false"}, "ignored explicit argument"},
		{"ambiguous prefix", []string{"--ver"}, "ambiguous option"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			code := runWith(context.Background(), tt.args, &bytes.Buffer{}, &stderr, testRunner{fail: t})
			if code != 2 {
				t.Fatalf("exit = %d, want 2; stderr=%s", code, stderr.String())
			}
			if !strings.HasPrefix(stderr.String(), "usage: ode-etl ") || !strings.Contains(stderr.String(), "ode-etl: error:") || !strings.Contains(stderr.String(), tt.message) {
				t.Fatalf("unexpected stderr:\n%s", stderr.String())
			}
		})
	}
}

func TestHelpAndVersionAvoidConfigAndDatabase(t *testing.T) {
	for _, tt := range []struct {
		name     string
		args     []string
		contains string
	}{
		{"help", []string{"--help"}, "Open Daily English batch ETL command"},
		{"short help", []string{"-h"}, "--verify-only"},
		{"version", []string{"--version"}, "open-daily-english"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := runWith(context.Background(), tt.args, &stdout, &stderr, testRunner{fail: t})
			if code != 0 {
				t.Fatalf("exit = %d, stderr=%s", code, stderr.String())
			}
			if !strings.Contains(stdout.String(), tt.contains) {
				t.Fatalf("stdout %q does not contain %q", stdout.String(), tt.contains)
			}
			if stderr.Len() != 0 {
				t.Fatalf("stderr = %q", stderr.String())
			}
		})
	}
}

func TestRunJSONAndExitClassification(t *testing.T) {
	configPath := filepath.Join(t.TempDir(), "etl.yaml")
	if err := os.WriteFile(configPath, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	base := testRunner{}
	for _, tt := range []struct {
		name     string
		result   any
		err      error
		wantCode int
		wantOut  string
		wantErr  string
		command  pipeline.Command
		cancel   bool
	}{
		{name: "import", result: struct {
			DatasetVersion int `json:"dataset_version"`
			Version        int `json:"version"`
			WordCount      int `json:"word_count"`
			ExampleCount   int `json:"example_count"`
			QuoteCount     int `json:"quote_count"`
		}{2, 2, 3, 4, 5}, wantOut: "{\n  \"dataset_version\": 2,\n  \"version\": 2,\n  \"word_count\": 3,\n  \"example_count\": 4,\n  \"quote_count\": 5\n}\n"},
		{name: "migrated", command: pipeline.MigrateOnly, result: struct {
			Migrated bool `json:"migrated"`
		}{true}, wantOut: "{\"migrated\":true}\n"},
		{name: "locked", err: publish.ErrLocked, wantCode: 75, wantErr: "ERROR [ode-etl] another ETL run holds the lock"},
		{name: "interrupted", err: context.Canceled, wantCode: 130, cancel: true},
		{name: "failure", err: errors.New("boom"), wantCode: 1, wantErr: "ERROR [ode-etl] boom"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			deps := base
			deps.result, deps.err = tt.result, tt.err
			var stdout, stderr bytes.Buffer
			args := []string{"--config", configPath}
			if tt.command == pipeline.MigrateOnly {
				args = append(args, "--migrate-only")
			}
			ctx := context.Background()
			if tt.cancel {
				var cancel context.CancelFunc
				ctx, cancel = context.WithCancel(ctx)
				cancel()
			}
			code := runWith(ctx, args, &stdout, &stderr, deps)
			if code != tt.wantCode {
				t.Fatalf("exit = %d, want %d", code, tt.wantCode)
			}
			if stdout.String() != tt.wantOut {
				t.Fatalf("stdout = %q, want %q", stdout.String(), tt.wantOut)
			}
			if tt.wantErr != "" && !strings.Contains(stderr.String(), tt.wantErr) {
				t.Fatalf("stderr = %q", stderr.String())
			}
		})
	}
}

func TestLoggingUsesPythonFormat(t *testing.T) {
	var stderr bytes.Buffer
	restore := configureLogging(&stderr)
	t.Cleanup(restore)

	log.Print("Downloaded fixture")
	slog.Warn("a warning")
	slog.Debug("debug noise")
	want := regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} INFO \[ode-etl\] Downloaded fixture\n\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} WARNING \[ode-etl\] a warning\n$`)
	if !want.MatchString(stderr.String()) {
		t.Errorf("stderr = %q", &stderr)
	}
}
