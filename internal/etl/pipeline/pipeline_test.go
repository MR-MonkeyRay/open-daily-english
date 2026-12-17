// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package pipeline

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/seed"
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
	runner := goldenFixtureRunner(t, goldenFixtureDir)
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
			in, err := runner.prepareImport(t.Context(), cfg, tc.mode, "mode:"+tc.mode)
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
			if tc.mode == config.ModeIncremental && (len(words) != 51 || words[1] != "serendipity") {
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
			checkFixtureQuotes(t, in.Quotes)
			counts := []string{"Seed: 50 words", "Seed: 23 examples", "Seed: 12 quotes", "Merged: 41 quotes"}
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
			result, err := goldenFixtureRunner(t, dir).Run(t.Context(), cfg, Options{})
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

func collectQuotes(t *testing.T, quotes corpus.Quotes) []corpus.Quote {
	t.Helper()
	var rows []corpus.Quote
	for q, err := range quotes {
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, q)
	}
	return rows
}

func checkFixtureQuotes(t *testing.T, quotes corpus.Quotes) {
	t.Helper()
	got := collectQuotes(t, quotes)
	wantSeed := collectQuotes(t, seed.Quotes())
	if len(got) != 41 || len(wantSeed) != 12 || !slices.Equal(got[:12], wantSeed) {
		t.Fatalf("want 41 quotes with seed in positions 1–12, got %+v", got)
	}
	// Tatoeba yields three records, two with the same Chinese text.
	for _, group := range []struct {
		start, end int
		source     string
	}{
		{12, 16, "classics"}, {16, 18, "tatoeba_proverb"},
		{18, 34, "cc_cedict"}, {34, 41, "wiktionary"},
	} {
		for i := group.start; i < group.end; i++ {
			if got[i].Source != group.source {
				t.Fatalf("quote %d = %+v, want source %s", i+1, got[i], group.source)
			}
		}
	}
	if got[12].Author != "Zengzi" || !strings.HasPrefix(got[12].Attribution, "Analects 1.2 ") ||
		!strings.HasPrefix(got[15].Attribution, "Analects 2.3 ") ||
		!strings.HasPrefix(got[16].Attribution, "Tatoeba #2 (Ada) & #25 (Mei)") || got[17].ZH != "静夜闻龙息。" {
		t.Fatalf("unexpected Analects alignment or Tatoeba translation: %+v", got[12:18])
	}
}

func TestSeedQuotesOffline(t *testing.T) {
	runner := Runner{Fetch: func(context.Context, string, source.FetchOptions) ([]source.FetchResult, error) {
		t.Fatal("seed fetched upstream")
		return nil, nil
	}}
	in, err := runner.prepareImport(t.Context(), config.JobSettings{}, config.ModeSeed, "mode:seed")
	if err != nil {
		t.Fatal(err)
	}
	if got := collectQuotes(t, in.Quotes); len(got) != 12 || !slices.Equal(got, collectQuotes(t, seed.Quotes())) {
		t.Fatalf("seed quotes = %+v", got)
	}
}

func TestQuotePrecedenceAndEmptyUpstream(t *testing.T) {
	// Make every Wiktionary record collide with a higher-priority source.
	// A valid but fully deduplicated source must not trigger the empty guard.
	var input strings.Builder
	for _, zh := range []string{"静水流深", "灯灭而星明", "风过桥留", "细水长流"} {
		fmt.Fprintf(&input, `{"pos":"proverb","lang_code":"zh","word":"%s","categories":["Mandarin proverbs"],"senses":[{"glosses":["A competing gloss."]}]}`+"\n", zh)
	}
	path := filepath.Join(t.TempDir(), "proverbs.jsonl")
	if err := os.WriteFile(path, []byte(input.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	runner := goldenFixtureRunner(t, goldenFixtureDir)
	fetch := runner.Fetch
	runner.Fetch = func(ctx context.Context, dir string, opts source.FetchOptions) ([]source.FetchResult, error) {
		files, err := fetch(ctx, dir, opts)
		for i := range files {
			if files[i].Source == "kaikki_zh_proverb" {
				files[i].Path = path
			}
		}
		return files, err
	}
	prepare := func() (publish.Input, error) {
		return runner.prepareImport(t.Context(), config.JobSettings{}, config.ModeFull, "mode:full")
	}
	in, err := prepare()
	if err != nil {
		t.Fatal(err)
	}
	// Consumption must not reopen any quote file.
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	got := collectQuotes(t, in.Quotes)
	if len(got) != 34 || slices.ContainsFunc(got, func(q corpus.Quote) bool { return q.Source == "wiktionary" }) {
		t.Fatalf("lower-priority source replaced an earlier quote: %+v", got)
	}
	if _, err := prepare(); err == nil || err.Error() != "upstream Wiktionary yielded no usable quotes" {
		t.Fatalf("empty Wiktionary: %v", err)
	}
}

func TestAnalectsProductionAndFixture(t *testing.T) {
	runner := goldenFixtureRunner(t, goldenFixtureDir)
	// The same inputs without the fixture override must fail production's
	// 20-book validation, rather than silently importing a partial edition.
	production := Runner{Fetch: runner.Fetch}
	if _, err := production.prepareImport(t.Context(), config.JobSettings{}, config.ModeIncremental, "mode:incremental"); err == nil ||
		!strings.Contains(err.Error(), "got 2 books, want 20") {
		t.Fatalf("production Analects: %v", err)
	}
	runner.parseAnalects = func(string, []string) corpus.Quotes { return corpus.Slice[corpus.Quote](nil) }
	if _, err := runner.prepareImport(t.Context(), config.JobSettings{}, config.ModeIncremental, "mode:incremental"); err == nil ||
		err.Error() != "upstream Analects yielded no usable quotes" {
		t.Fatalf("empty Analects: %v", err)
	}
}

func TestQuoteFetchAndFingerprint(t *testing.T) {
	runner := goldenFixtureRunner(t, goldenFixtureDir)
	files, err := runner.Fetch(t.Context(), "", source.FetchOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for book := 3; book <= 20; book++ {
		name := fmt.Sprintf("legge_analects_%d", book)
		files = append(files, source.FetchResult{Source: name, Path: name, SHA256: "fixture:" + name})
	}
	digests := make(map[string]string)
	for _, file := range files {
		digests[file.Source] = file.SHA256
	}
	for _, src := range source.Manifest {
		if digests[src.Name] == "" {
			t.Fatalf("missing fixture digest for %s", src.Name)
		}
	}
	cfg := config.JobSettings{UpstreamSHA256: map[string]string{"cc_cedict": strings.Repeat("a", 64)}}
	runner.Fetch = func(_ context.Context, _ string, opts source.FetchOptions) ([]source.FetchResult, error) {
		if !maps.Equal(opts.RollingSHA256, cfg.UpstreamSHA256) {
			t.Fatalf("rolling pins = %v", opts.RollingSHA256)
		}
		return files, nil
	}
	parse := runner.parseAnalects
	runner.parseAnalects = func(lunyu string, chapters []string) corpus.Quotes {
		if len(chapters) != 20 {
			t.Fatalf("got %d chapter paths", len(chapters))
		}
		for i, path := range chapters[2:] {
			if path != fmt.Sprintf("legge_analects_%d", i+3) {
				t.Fatalf("chapter %d = %q", i+3, path)
			}
		}
		return parse(lunyu, chapters)
	}
	in, err := runner.prepareImport(t.Context(), cfg, config.ModeIncremental, "mode:incremental")
	if err != nil {
		t.Fatal(err)
	}
	rev, err := pipelineRevision()
	if err != nil {
		t.Fatal(err)
	}
	want, err := fingerprint(fingerprintDocument{
		Mode: config.ModeIncremental, SourceTag: "mode:incremental", PipelineRevision: rev, UpstreamSHA256: digests,
	})
	if err != nil || *in.Fingerprint != want {
		t.Fatalf("fingerprint = %s, want %s from all observed digests (%v)", *in.Fingerprint, want, err)
	}
}
