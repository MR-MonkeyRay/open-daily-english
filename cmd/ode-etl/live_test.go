// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
)

func TestLiveCommandLifecycle(t *testing.T) {
	cfg, conn := liveDatabase(t)
	dir := t.TempDir()
	missing := filepath.Join(dir, "missing.jsonl")
	configPath := writeLiveConfig(t, cfg, map[string]any{"mode": "full", "kaikki_jsonl_path": missing})

	invoke := func(wantCode int, args ...string) (map[string]any, string) {
		t.Helper()
		var stdout, stderr bytes.Buffer
		status := run(t.Context(), append([]string{"--config", configPath}, args...), &stdout, &stderr)
		out := stdout.Bytes()
		if status != wantCode {
			t.Fatalf("%v: exit=%d, want %d\nstdout: %s\nstderr: %s", args, status, wantCode, out, &stderr)
		}
		if status != 0 {
			if len(out) != 0 {
				t.Fatalf("%v: failure wrote stdout: %q", args, out)
			}
			return nil, stderr.String()
		}
		var result map[string]any
		if err := json.Unmarshal(out, &result); err != nil {
			t.Fatalf("%v: stdout %q: %v", args, out, err)
		}
		return result, stderr.String()
	}
	wantDocument := func(got map[string]any, want string) {
		t.Helper()
		encoded, err := json.Marshal(got)
		if err != nil || string(encoded) != want {
			t.Fatalf("stdout = %s (%v), want %s", encoded, err, want)
		}
	}

	// A bad full target is rejected for import, not for dedicated commands.
	if _, log := invoke(1); !strings.Contains(log, "configured Kaikki JSONL is not an existing regular file: "+missing) || strings.Contains(log, "Connecting to MySQL") {
		t.Fatalf("Kaikki guard log: %s", log)
	}
	configPath = writeLiveConfig(t, cfg, map[string]any{
		"mode": "full", "max_upstream_examples": 1, "kaikki_jsonl_path": missing,
	})
	if _, log := invoke(1); !strings.Contains(log, "debug row limits would prune the corpus in full mode") || strings.Contains(log, "Connecting to MySQL") {
		t.Fatalf("full guard log: %s", log)
	}
	got, log := invoke(0, "--migrate-only", "--force")
	wantDocument(got, `{"migrated":true}`)
	if !strings.Contains(log, "Applying idempotent schema from embedded sql/schema.sql") {
		t.Fatalf("migrate-only log: %s", log)
	}
	meta, err := publish.DatasetMeta(t.Context(), conn)
	if err != nil || meta.Version != 0 {
		t.Fatalf("migrate-only published data: %+v, %v", meta, err)
	}

	got, log = invoke(0, "--bootstrap")
	wantDocument(got, `{"bootstrap":"seeded","dataset_version":1,"upstream_mode":"full","upstream_pending":true}`)
	if !strings.Contains(log, "Post-bootstrap verification passed:") || strings.Contains(log, "Fetching upstream") {
		t.Fatalf("bootstrap log: %s", log)
	}
	for _, want := range []string{
		"Copying words into words_staging (elapsed ",
		"Copying word_senses into word_senses_staging (elapsed ",
		"Copying examples into examples_staging (elapsed ",
		"Copying word_example_map into word_example_map_staging (elapsed ",
		"Copying daily_quotes into daily_quotes_staging (elapsed ",
		"Staging words and senses (elapsed ", "Staging examples and alignments (elapsed ",
		"Staging quotes (elapsed ", "Recomputing daily eligibility (elapsed ",
		"Swapping corpus tables (elapsed ", "Cleaning up old corpus tables (elapsed ",
		"Seed: 36 words", "Seed: 23 examples", "Seed: 12 quotes",
	} {
		if !strings.Contains(log, want) {
			t.Errorf("bootstrap log missing %q: %s", want, log)
		}
	}
	got, log = invoke(0, "--bootstrap", "--force")
	wantDocument(got, `{"bootstrap":"initialized","dataset_version":1,"upstream_mode":"full","upstream_pending":true}`)
	if strings.Contains(log, "Post-bootstrap verification passed:") {
		t.Fatalf("initialized bootstrap verified unnecessarily: %s", log)
	}
	// Probe and apply an actual pending migration without bumping the version.
	if _, err := conn.ExecContext(t.Context(), "ALTER TABLE dataset_meta DROP COLUMN etl_fingerprint"); err != nil {
		t.Fatal(err)
	}
	got, log = invoke(0, "--migrate-only")
	wantDocument(got, `{"migrated":true}`)
	if !strings.Contains(log, "Applying migration migrations/006_add_etl_fingerprint.sql") {
		t.Fatalf("migration log: %s", log)
	}
	meta, err = publish.DatasetMeta(t.Context(), conn)
	if err != nil || meta.Version != 1 || meta.Fingerprint != nil {
		t.Fatalf("migration changed dataset unexpectedly: %+v, %v", meta, err)
	}

	got, _ = invoke(0, "--bootstrap", "--mode", "seed")
	wantDocument(got, `{"bootstrap":"initialized","dataset_version":1,"upstream_mode":"seed","upstream_pending":false}`)

	func() {
		release, err := publish.Lock(t.Context(), conn, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := release(); err != nil {
				t.Error(err)
			}
		}()
		_, log := invoke(75, "--mode", "seed", "--lock-timeout", "1")
		if !regexp.MustCompile(`(?m)^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3} ERROR \[ode-etl\] another ETL run holds the lock$`).MatchString(log) {
			t.Fatalf("lock log: %s", log)
		}
		// Verify succeeds even with a writer holding the advisory lock.
		verify, _ := invoke(0, "--verify-only")
		if verify["status"] != "OK" || verify["dataset_version"] != float64(1) || len(verify) != 5 {
			t.Fatalf("verify-only result: %v", verify)
		}
	}()

	result, _ := invoke(0, "--mode", "seed")
	if result["dataset_version"] != float64(2) || result["version"] != float64(2) {
		t.Fatalf("first ordinary seed import should replace the bootstrap fingerprint: %v", result)
	}
	skip, log := invoke(0, "--mode", "seed")
	if skip["skipped"] != true || skip["dataset_version"] != float64(2) || len(skip) != 5 ||
		!strings.Contains(log, "inputs unchanged since dataset version 2; skipping publish") ||
		!strings.Contains(log, "Post-import verification passed:") {
		t.Fatalf("fingerprint skip: %v\n%s", skip, log)
	}
	forced, _ := invoke(0, "--mode", "seed", "--force")
	if forced["version"] != float64(3) {
		t.Fatalf("--force did not publish: %v", forced)
	}

	if _, err := conn.ExecContext(t.Context(), "CREATE TABLE words_staging LIKE words"); err != nil {
		t.Fatal(err)
	}
	repaired, _ := invoke(0, "--mode", "seed")
	if repaired["version"] != float64(4) {
		t.Fatalf("matching fingerprint with stale staging did not republish: %v", repaired)
	}
	got, _ = invoke(0, "--bootstrap")
	wantDocument(got, `{"bootstrap":"initialized","dataset_version":4,"upstream_mode":"full","upstream_pending":false}`)
	// A retry must stand down before fetching or validating upstream input.
	// The still-configured full mode has invalid input settings.
	standDown, log := invoke(0, "--pending-only")
	if standDown["skipped"] != true || standDown["dataset_version"] != float64(4) ||
		strings.Contains(log, "Fetching upstream") {
		t.Fatalf("pending-only result = %v, log = %s", standDown, log)
	}

}

func TestLiveStartupCommandsRecoverSwap(t *testing.T) {
	for _, flag := range []string{"--bootstrap", "--migrate-only"} {
		t.Run(flag, func(t *testing.T) {
			cfg, conn := liveDatabase(t)
			path := writeLiveConfig(t, cfg, map[string]any{"mode": "full"})
			var output, logs bytes.Buffer
			invoke := func(flag string) {
				t.Helper()
				output.Reset()
				logs.Reset()
				if status := run(t.Context(), []string{"--config", path, flag}, &output, &logs); status != 0 {
					t.Fatalf("%s: exit %d: %s", flag, status, &logs)
				}
			}
			invoke("--bootstrap")
			// Leave one old table, as can happen after an interrupted cleanup.
			if _, err := conn.ExecContext(t.Context(), "CREATE TABLE examples_old LIKE examples"); err != nil {
				t.Fatal(err)
			}
			invoke(flag)
			meta, err := publish.DatasetMeta(t.Context(), conn)
			if err != nil || meta.Version != 2 || meta.SourceTag == nil || *meta.SourceTag != "bootstrap:seed" || meta.Fingerprint != nil {
				t.Fatalf("recovered metadata = %+v, %v", meta, err)
			}
			if strings.Contains(logs.String(), "Fetching upstream") {
				t.Fatalf("unexpected download: %s", &logs)
			}
			invoke("--verify-only")
		})
	}
}

func TestLiveBootstrapRecoversUncommittedFirstSnapshot(t *testing.T) {
	cfg, conn := liveDatabase(t)
	path := writeLiveConfig(t, cfg, map[string]any{"mode": "full"})
	var output, logs bytes.Buffer
	invoke := func() {
		t.Helper()
		output.Reset()
		logs.Reset()
		if status := run(t.Context(), []string{"--config", path, "--bootstrap"}, &output, &logs); status != 0 {
			t.Fatalf("bootstrap exit %d: %s", status, &logs)
		}
	}
	invoke()
	// Model the first seed RENAME succeeding before dataset_meta committed.
	for _, setup := range []string{"UPDATE dataset_meta SET version=0, etl_source_ts=NULL", "DELETE FROM dataset_meta"} {
		for _, query := range []string{setup, "CREATE TABLE examples_old LIKE examples", "COMMIT"} {
			if _, err := conn.ExecContext(t.Context(), query); err != nil {
				t.Fatal(err)
			}
		}
		invoke()
		var result struct {
			Bootstrap string `json:"bootstrap"`
			Version   int    `json:"dataset_version"`
			Pending   bool   `json:"upstream_pending"`
		}
		if err := json.Unmarshal(output.Bytes(), &result); err != nil || result.Bootstrap != "initialized" ||
			result.Version != 1 || !result.Pending {
			t.Fatalf("bootstrap after %s = %s, %v", setup, &output, err)
		}
		meta, err := publish.DatasetMeta(t.Context(), conn)
		if err != nil || meta.SourceTag == nil || *meta.SourceTag != publish.UnconfirmedSourceTag {
			t.Fatalf("metadata after %s = %+v, %v", setup, meta, err)
		}
	}
}

func TestLiveCancellationCleansStaging(t *testing.T) {
	cfg, observer := liveDatabase(t)
	configPath := writeLiveConfig(t, cfg, map[string]any{"mode": "seed"})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	// Cancel at a deterministic point after staging and before rename.
	// Inspect from another session so this cannot pass by canceling too early.
	staged := false
	var stdout bytes.Buffer
	stderr := lineWriter(func(line string) {
		if strings.Contains(line, "Staged ") {
			staged = true
			if n := liveStagingCount(t, observer); n != 5 {
				t.Errorf("while staging: found %d staging tables, want 5", n)
			}
			release, err := publish.Lock(t.Context(), observer, 0)
			if err == nil {
				if err := release(); err != nil {
					t.Error(err)
				}
				t.Error("the ETL did not hold the lock while staging")
			} else if !errors.Is(err, publish.ErrLocked) {
				t.Errorf("check staging lock: %v", err)
			}
			cancel()
		}
	})
	if code := run(ctx, []string{"--config", configPath}, &stdout, stderr); !staged || code != 130 || stdout.Len() != 0 {
		t.Fatalf("want cancellation after staging without JSON; staged=%t, exit=%d, stdout=%q", staged, code, &stdout)
	}
	if n := liveStagingCount(t, observer); n != 0 {
		t.Errorf("after cancellation: found %d staging tables, want 0", n)
	}
	meta, err := publish.DatasetMeta(t.Context(), observer)
	if err != nil || meta.Version != 0 {
		t.Fatalf("canceled pipeline published: %+v, %v", meta, err)
	}
	release, err := publish.Lock(t.Context(), observer, 0)
	if err != nil {
		t.Fatalf("ETL lock still held: %v", err)
	}
	if err := release(); err != nil {
		t.Error(err)
	}
}

func TestLiveCancellationAfterCommitSucceeds(t *testing.T) {
	cfg, observer := liveDatabase(t)
	configPath := writeLiveConfig(t, cfg, map[string]any{"mode": "seed"})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	var stdout bytes.Buffer
	stderr := lineWriter(func(line string) {
		if strings.Contains(line, "Cleaning up old corpus tables") {
			meta, err := publish.DatasetMeta(t.Context(), observer)
			if err != nil || meta.Version != 1 {
				t.Errorf("cleanup started before commit: %+v, %v", meta, err)
			}
			cancel()
		}
	})
	if code := run(ctx, []string{"--config", configPath}, &stdout, stderr); code != 0 || ctx.Err() == nil {
		t.Fatalf("want successful publish despite cancellation at cleanup; exit=%d, stdout=%q", code, &stdout)
	}
	var got struct {
		Version int64 `json:"version"`
	}
	if err := json.Unmarshal(stdout.Bytes(), &got); err != nil || got.Version != 1 {
		t.Fatalf("missing committed version: %q, %v", &stdout, err)
	}
	if _, err := publish.Verify(t.Context(), observer); err != nil {
		t.Fatal(err)
	}
}

type lineWriter func(string)

func (write lineWriter) Write(p []byte) (int, error) {
	write(string(p))
	return len(p), nil
}

func liveStagingCount(t *testing.T, conn *sql.Conn) int {
	t.Helper()
	var n int
	if err := conn.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM information_schema.TABLES
		WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN
		('words_staging','word_senses_staging','examples_staging','word_example_map_staging','daily_quotes_staging')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(t.Context(), "COMMIT"); err != nil {
		t.Fatal(err)
	}
	return n
}

// These tests reset ETL-owned tables. TEST_MYSQL_DB must name a disposable
// schema. Serialize live packages when they share that schema (go test -p 1).
func liveDatabase(t *testing.T) (config.DatabaseSettings, *sql.Conn) {
	t.Helper()
	rawPort, name := os.Getenv("TEST_MYSQL_PORT"), os.Getenv("TEST_MYSQL_DB")
	if rawPort == "" || name == "" {
		t.Skip("TEST_MYSQL_PORT and TEST_MYSQL_DB must identify a disposable live-test database")
	}
	port, err := strconv.Atoi(rawPort)
	if err != nil || port < 1 || port > 65535 {
		t.Fatalf("TEST_MYSQL_PORT = %q, want a TCP port", rawPort)
	}
	env := func(name, fallback string) string {
		if value, ok := os.LookupEnv(name); ok {
			return value
		}
		return fallback
	}
	cfg := config.DatabaseSettings{
		Name: name, Port: port, Host: env("TEST_MYSQL_HOST", "127.0.0.1"),
		User: env("TEST_MYSQL_RW_USER", "ode_etl_rw"), Password: env("TEST_MYSQL_RW_PASS", "etl_pass_test"),
	}
	db, err := publish.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	conn, err := db.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := conn.Close(); err != nil {
			t.Error(err)
		}
	})
	exec := func(query string) {
		t.Helper()
		if _, err := conn.ExecContext(t.Context(), query); err != nil {
			t.Fatal(err)
		}
	}
	exec(`DROP TABLE IF EXISTS
		words, word_senses, examples, word_example_map, daily_quotes, dataset_meta,
		words_staging, word_senses_staging, examples_staging, word_example_map_staging, daily_quotes_staging,
		words_old, word_senses_old, examples_old, word_example_map_old, daily_quotes_old,
		word_random_buckets, word_random_buckets_staging, word_random_buckets_old`)
	var editions int
	if err := conn.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM information_schema.TABLES
		WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='daily_editions'`).Scan(&editions); err != nil {
		t.Fatal(err)
	}
	if editions == 1 {
		exec("DELETE FROM daily_editions")
	}
	exec("COMMIT")
	return cfg, conn
}

func writeLiveConfig(t *testing.T, db config.DatabaseSettings, etl map[string]any) string {
	t.Helper()
	// JSON is accepted as YAML and keeps test credentials correctly quoted.
	path := filepath.Join(t.TempDir(), "etl.yaml")
	data, err := json.Marshal(map[string]any{
		"database": map[string]any{
			"host": db.Host, "port": db.Port, "name": db.Name, "user": db.User, "password": db.Password,
		},
		"etl": etl,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}
