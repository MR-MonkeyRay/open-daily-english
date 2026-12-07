// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package pipeline

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/source"
)

func TestResultJSON(t *testing.T) {
	summary := publish.Summary{Version: 3, WordCount: 7, ExampleCount: 9, QuoteCount: 1}
	for _, tc := range []struct {
		name   string
		result any
		want   string
	}{
		{"publish", imported(summary), `{"dataset_version":3,"word_count":7,"example_count":9,"quote_count":1,"version":3}`},
		{"skip", skipped(summary), `{"dataset_version":3,"word_count":7,"example_count":9,"quote_count":1,"skipped":true}`},
		{"verify", publish.Verification{Status: "OK", DatasetVersion: 3, WordCount: 7, ExampleCount: 9, QuoteCount: 1},
			`{"status":"OK","dataset_version":3,"word_count":7,"example_count":9,"quote_count":1}`},
		{"migrate", migrationResult{Migrated: true}, `{"migrated":true}`},
		{"seeded", bootstrapResult{"seeded", 1, true, "full"}, `{"bootstrap":"seeded","dataset_version":1,"upstream_pending":true,"upstream_mode":"full"}`},
		{"initialized", bootstrapResult{"initialized", 3, false, "incremental"}, `{"bootstrap":"initialized","dataset_version":3,"upstream_pending":false,"upstream_mode":"incremental"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := json.Marshal(tc.result)
			if err != nil || string(got) != tc.want {
				t.Fatalf("JSON = %s (%v), want %s", got, err, tc.want)
			}
		})
	}
}

func TestFullGuardsBeforeConnecting(t *testing.T) {
	limit := 1
	missing := t.TempDir() + "/missing"
	directory := t.TempDir()
	for _, tc := range []struct {
		settings config.JobSettings
		override string
		want     string
	}{
		{config.JobSettings{Mode: "full", MaxUpstreamWords: &limit, KaikkiJSONLPath: &missing}, "", "debug row limits would prune the corpus in full mode"},
		{config.JobSettings{Mode: "seed", MaxUpstreamExamples: &limit}, "full", "debug row limits would prune the corpus in full mode"},
		{config.JobSettings{Mode: "full", KaikkiJSONLPath: &missing}, "", "not an existing regular file: " + missing},
		{config.JobSettings{Mode: "seed", KaikkiJSONLPath: &directory}, "full", "not an existing regular file: " + directory},
	} {
		// No server is reachable at this address. The input error must come first.
		cfg := config.Config{ETL: tc.settings, Database: config.DatabaseSettings{Host: "127.0.0.1", Port: 0}}
		if result, err := (Runner{}).Run(t.Context(), cfg, Options{Mode: tc.override}); result != nil || err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("Run = %+v, %v, want %q", result, err, tc.want)
		}
	}
}

func TestCorpusStreams(t *testing.T) {
	var logs bytes.Buffer
	prior := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prior) })
	paths := make(map[string]string, len(source.Manifest))
	for _, upstream := range source.Manifest {
		paths[upstream.Name] = filepath.Join(goldenFixtureDir, upstream.Filename)
	}
	path := filepath.Join(goldenFixtureDir, "kaikki.jsonl.gz")

	for _, tc := range []struct {
		mode         string
		wantWords    []string
		wantExamples int
	}{
		// The first ECDICT record has no senses and the first ManyThings line
		// is blank. Limits count raw records, not the number yielded.
		{config.ModeIncremental, []string{"lanternfish", "serendipity"}, 1},
		{config.ModeFull, []string{"lanternfish", "Orbit", "tagged-ipa", "journey", "serendipity"}, 7},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			logs.Reset()
			cfg := config.JobSettings{KaikkiJSONLPath: &path}
			if tc.mode == config.ModeIncremental {
				limit := 2
				cfg.MaxUpstreamWords, cfg.MaxUpstreamExamples = &limit, &limit
				// Incremental must ignore even an unreadable Kaikki input.
				missing := filepath.Join(t.TempDir(), "no-kaikki")
				cfg.KaikkiJSONLPath = &missing
			}
			in, err := corpusInput(t.Context(), cfg, tc.mode, "mode:"+tc.mode, "fixture", paths)
			if err != nil {
				t.Fatal(err)
			}
			var words []string
			for word, err := range in.Words {
				if err != nil {
					t.Fatal(err)
				}
				words = append(words, word.Word)
			}
			wantAt := 0
			for _, word := range words {
				if wantAt < len(tc.wantWords) && word == tc.wantWords[wantAt] {
					wantAt++
				}
			}
			if words[0] != "lanternfish" || wantAt != len(tc.wantWords) {
				t.Errorf("words = %q; want %q in source order", words, tc.wantWords)
			}
			if tc.mode == config.ModeIncremental && (len(words) != 37 || words[1] != "serendipity") {
				t.Errorf("incremental words did not honor limit or added Kaikki: %q", words)
			}
			var examples []string
			for example, err := range in.Examples {
				if err != nil {
					t.Fatal(err)
				}
				examples = append(examples, example.EN)
			}
			if len(examples) != tc.wantExamples+23 || examples[0] != goldenDropExample ||
				!strings.Contains(examples[tc.wantExamples], "pure serendipity") {
				t.Errorf("examples are not limited upstream followed by seed: %q", examples)
			}
			if got := in.LemmaLookup["ran"]; got != "override" {
				t.Errorf("lemma lookup[ran] = %q, want override", got)
			}
			quotes := 0
			for _, err := range in.Quotes {
				if err != nil {
					t.Fatal(err)
				}
				quotes++
			}
			if quotes != 12 {
				t.Errorf("got %d quotes, want 12 seed quotes", quotes)
			}
			counts := []string{"Seed: 36 words", "Seed: 23 examples", "Seed: 12 quotes"}
			if tc.mode == config.ModeFull {
				counts = append(counts, "ECDICT: 28 words", "Kaikki: 6 English words", "ManyThings: 7 examples")
			} else {
				counts = append(counts, "ECDICT: 1 words", "ManyThings: 1 examples")
			}
			for _, want := range counts {
				if !strings.Contains(logs.String(), want) {
					t.Errorf("source counts are missing %q: %s", want, &logs)
				}
			}
		})
	}
}

func TestEmptyUpstreamsFailBeforeConnecting(t *testing.T) {
	for _, tc := range []struct{ name, mode, want string }{
		{"ECDICT", config.ModeIncremental, "upstream ECDICT yielded no usable words"},
		{"ManyThings", config.ModeFull, "upstream ManyThings yielded no usable examples"},
		{"Kaikki", config.ModeFull, "upstream Kaikki yielded no usable English words"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := goldenVariantFixtures(t, false, false)
			cfg := config.Config{ETL: config.JobSettings{Mode: tc.mode}}
			switch tc.name {
			case "ECDICT":
				limit := 1 // The fixture's first row has no usable senses.
				cfg.ETL.MaxUpstreamWords = &limit
			case "ManyThings":
				goldenRewriteManyThings(t, filepath.Join(dir, "cmn-eng.zip"), func([]byte) ([]byte, bool) {
					return nil, false
				})
			case "Kaikki":
				path := filepath.Join(dir, "no-english.jsonl")
				if err := os.WriteFile(path, []byte("{\"lang_code\":\"fr\",\"word\":\"chat\"}\n"), 0o600); err != nil {
					t.Fatal(err)
				}
				cfg.ETL.KaikkiJSONLPath = &path
			}
			// Port 0 ensures a DB connection would fail with a different error.
			result, err := goldenFixtureRunner(dir).Run(t.Context(), cfg, Options{})
			if result != nil || err == nil || err.Error() != tc.want {
				t.Fatalf("Run = %v, %v; want %q before connecting", result, err, tc.want)
			}
		})
	}
}

func TestRequireRecordsPreservesSourceError(t *testing.T) {
	boom := errors.New("parse failed")
	source := func(yield func(int, error) bool) { yield(0, boom) }
	if err := requireRecords(t.Context(), "fixture", "rows", source); !errors.Is(err, boom) {
		t.Fatalf("requireRecords = %v; want source error", err)
	}
}
