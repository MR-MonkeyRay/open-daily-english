// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package pipeline

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

func TestFingerprintEncoding(t *testing.T) {
	limit := 5
	for _, tc := range []struct {
		name     string
		document fingerprintDocument
		want     string
	}{
		{"seed", fingerprintDocument{Mode: "seed", PipelineRevision: "r1", SourceTag: "mode:seed", UpstreamSHA256: map[string]string{}},
			`{"kaikki":null,"max_upstream_examples":null,"max_upstream_words":null,"mode":"seed","pipeline_revision":"r1","source_tag":"mode:seed","upstream_sha256":{}}`},
		{"incremental", fingerprintDocument{Mode: "incremental", PipelineRevision: "r2", SourceTag: "mode:incremental", MaxUpstreamWords: &limit,
			UpstreamSHA256: map[string]string{"manythings_cmn": "b", "ecdict": "a"}},
			`{"kaikki":null,"max_upstream_examples":null,"max_upstream_words":5,"mode":"incremental","pipeline_revision":"r2","source_tag":"mode:incremental","upstream_sha256":{"ecdict":"a","manythings_cmn":"b"}}`},
		{"full", fingerprintDocument{Mode: "full", PipelineRevision: "r3", SourceTag: "mode:full",
			Kaikki:         &kaikkiFingerprint{Path: "/<>&/é/中/😀/\u2028\u2029/\x7f/\x1f/\t\b\f\r\n/\"\\", Size: 43, MtimeNS: 1700000000123456789},
			UpstreamSHA256: map[string]string{"😀": "b", "\ue000": "a"}},
			`{"kaikki":{"mtime_ns":1700000000123456789,"path":"/<>&/\u00e9/\u4e2d/\ud83d\ude00/\u2028\u2029/\u007f/\u001f/\t\b\f\r\n/\"\\","size":43},"max_upstream_examples":null,"max_upstream_words":null,"mode":"full","pipeline_revision":"r3","source_tag":"mode:full","upstream_sha256":{"\ue000":"a","\ud83d\ude00":"b"}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := encodeFingerprint(tc.document)
			if err != nil || string(got) != tc.want {
				t.Fatalf("encodeFingerprint = %s (%v), want %s", got, err, tc.want)
			}
		})
	}
}

func TestPipelineRevision(t *testing.T) {
	files := fstest.MapFS{
		"sql/schema.sql":         {Data: []byte("schema")},
		"sql/migrations/001.sql": {Data: []byte("m1")},
	}
	info := version.Info{Version: "v1.2.3", GitCommit: "abc"}
	const want = "c7ff17f8928b38f86408758cb70734ca050bef6a237f376dc63db930156067c7"
	get := func(quoteRules string) string {
		t.Helper()
		got, err := revision(files, []byte("[]"), []byte("{}"), "1", "2", quoteRules, info)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := get("1"); got != want {
		t.Fatalf("revision = %s, want %s", got, want)
	}
	if got := get("2"); got == want {
		t.Error("quote parser rules did not change revision")
	}
	info.BuildTime, info.GoVersion, info.Platform = "other", "other", "other"
	if got := get("1"); got != want {
		t.Errorf("unrelated build metadata changed revision to %s", got)
	}
	info.GitCommit = "def"
	if got := get("1"); got == want {
		t.Error("commit did not change revision")
	}
	a, err := pipelineRevision()
	if err != nil {
		t.Fatal(err)
	}
	b, err := pipelineRevision()
	if err != nil || len(a) != 64 || a != b {
		t.Fatalf("embedded revision unstable: %q, %q, %v", a, b, err)
	}
}

func TestFingerprintKaikkiMetadata(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "real", "nested"), 0o700); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "real", "corpus.jsonl")
	if err := os.WriteFile(target, []byte("jsonl"), 0o600); err != nil {
		t.Fatal(err)
	}
	stamp := time.Unix(1_700_000_000, 123_456_789)
	if err := os.Chtimes(target, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("real", "nested"), filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	t.Chdir(dir)
	path := "link/../corpus.jsonl" // Resolve the symlink before interpreting the ..
	cfg := config.JobSettings{KaikkiJSONLPath: &path}
	doc, err := newFingerprintDocument(cfg, config.ModeFull, "mode:full", "r1", nil)
	if err != nil {
		t.Fatal(err)
	}
	want := kaikkiFingerprint{Path: target, Size: 5, MtimeNS: stamp.UnixNano()}
	if doc.Kaikki == nil || *doc.Kaikki != want {
		t.Fatalf("Kaikki = %+v, want %+v", doc.Kaikki, want)
	}
	first, err := fingerprint(doc)
	if err != nil {
		t.Fatal(err)
	}
	doc.Kaikki.MtimeNS++
	second, err := fingerprint(doc)
	if err != nil || first == second {
		t.Fatalf("mtime did not affect the fingerprint: %v", err)
	}

	missing := "missing"
	cfg.KaikkiJSONLPath = &missing
	doc, err = newFingerprintDocument(cfg, config.ModeIncremental, "mode:incremental", "r1", nil)
	if err != nil || doc.Kaikki != nil {
		t.Fatalf("incremental should ignore Kaikki: %+v, %v", doc.Kaikki, err)
	}
	if _, err := newFingerprintDocument(cfg, config.ModeFull, "mode:full", "r1", nil); err == nil || !strings.Contains(err.Error(), "missing") {
		t.Fatalf("missing Kaikki: %v", err)
	}
}
