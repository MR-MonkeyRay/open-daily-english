// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package pipeline orchestrates ETL from input selection to snapshot verification.
package pipeline

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"iter"
	"log/slog"
	"os"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/quotemerge"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/seed"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/source"
)

// Command selects an ETL operation after CLI validation.
type Command uint8

const (
	Import Command = iota
	VerifyOnly
	MigrateOnly
	Bootstrap
)

// Options contains command-line overrides. An empty Mode uses cfg.ETL.Mode.
type Options struct {
	Mode        string
	Command     Command
	Force       bool
	AllowShrink bool
	LockTimeout int
	ConfigPath  string
	PendingOnly bool
}

// Runner executes against one database session. Fetch defaults to source.FetchAll;
// tests can supply local paths and their digests without contacting upstream.
type Runner struct {
	Fetch func(context.Context, string, source.FetchOptions) ([]source.FetchResult, error)

	// Tests use a two-book alignment; production always uses the full edition.
	parseAnalects func(string, []string) corpus.Quotes
}

type datasetCounts struct {
	DatasetVersion int64 `json:"dataset_version"`
	WordCount      int64 `json:"word_count"`
	ExampleCount   int64 `json:"example_count"`
	QuoteCount     int64 `json:"quote_count"`
}

type importResult struct {
	datasetCounts
	Version int64 `json:"version"`
}

type skippedResult struct {
	datasetCounts
	Skipped bool `json:"skipped"`
}

type bootstrapResult struct {
	Bootstrap       string `json:"bootstrap"`
	DatasetVersion  int64  `json:"dataset_version"`
	UpstreamPending bool   `json:"upstream_pending"`
	UpstreamMode    string `json:"upstream_mode"`
}

type migrationResult struct {
	Migrated bool `json:"migrated"`
}

func imported(s publish.Summary) importResult {
	return importResult{datasetCounts{s.Version, s.WordCount, s.ExampleCount, s.QuoteCount}, s.Version}
}

func skipped(s publish.Summary) skippedResult {
	return skippedResult{datasetCounts{s.Version, s.WordCount, s.ExampleCount, s.QuoteCount}, true}
}

// Run returns the command's stdout document on success, after releasing the
// lock and closing the connection. Verify-only uses the same checks without
// acquiring the advisory lock or migrating the schema.
func (r Runner) Run(ctx context.Context, cfg config.Config, opts Options) (any, error) {
	mode := opts.Mode
	if mode == "" {
		mode = cfg.ETL.Mode
	}
	var input publish.Input
	if opts.Command == Import {
		if opts.PendingOnly {
			// A short locked probe avoids downloads after a peer has finished.
			// Close that session before doing any network or file work.
			result, err := probePending(ctx, cfg, opts, mode)
			if err != nil {
				return nil, err
			}
			if result.Skipped {
				return result, nil
			}
		}
		var err error
		input, err = r.prepareImport(ctx, cfg.ETL, mode, "mode:"+mode)
		if err != nil {
			return nil, err
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	displayMode := mode
	switch opts.Command {
	case VerifyOnly:
		displayMode = "verify-only"
	case MigrateOnly:
		displayMode = "migrate-only"
	}
	dbCfg := cfg.Database
	slog.InfoContext(ctx, fmt.Sprintf("Connecting to MySQL %s:%d/%s as %s (mode=%s, config=%s)",
		dbCfg.Host, dbCfg.Port, dbCfg.Name, dbCfg.User, displayMode, opts.ConfigPath))
	db, err := publish.Open(dbCfg)
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	conn, err := publish.Connect(ctx, db)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	if opts.Command == VerifyOnly {
		return publish.Verify(ctx, conn)
	}

	release, err := lockAndRecover(ctx, conn, cfg, opts)
	if err != nil {
		return nil, err
	}
	defer release()
	if opts.PendingOnly {
		// A peer may have completed while we were preparing input.
		result, err := checkPending(ctx, conn, mode, cfg.ETL.VerifyAfterImport)
		if err != nil {
			return nil, err
		}
		if result.Skipped {
			return result, nil
		}
	}

	switch opts.Command {
	case MigrateOnly:
		return migrationResult{Migrated: true}, nil
	case Bootstrap:
		return r.bootstrap(ctx, conn, cfg.ETL, mode)
	case Import:
		input.AllowShrink = opts.AllowShrink
		result, err := importCorpus(ctx, conn, input, opts.Force)
		if err != nil {
			return nil, err
		}
		if cfg.ETL.VerifyAfterImport {
			verifyCtx := ctx
			if _, published := result.(importResult); published {
				verifyCtx = context.WithoutCancel(ctx)
			}
			if err := verifyAfter(verifyCtx, conn, "Post-import"); err != nil {
				return nil, err
			}
		}
		return result, nil
	default:
		return nil, fmt.Errorf("unknown ETL command: %d", opts.Command)
	}
}

func lockAndRecover(ctx context.Context, conn *sql.Conn, cfg config.Config, opts Options) (func(), error) {
	unlock, err := publish.Lock(ctx, conn, opts.LockTimeout)
	if err != nil {
		return nil, err
	}
	release := func() {
		if err := unlock(); err != nil {
			slog.ErrorContext(ctx, err.Error())
		}
	}
	if err := publish.Migrate(ctx, conn, cfg.ETL.InitSchema); err != nil {
		release()
		return nil, err
	}
	if err := publish.RecoverSwap(ctx, conn); err != nil {
		release()
		return nil, err
	}
	return release, nil
}

func probePending(ctx context.Context, cfg config.Config, opts Options, mode string) (skippedResult, error) {
	db, err := publish.Open(cfg.Database)
	if err != nil {
		return skippedResult{}, err
	}
	defer func() { _ = db.Close() }()
	conn, err := publish.Connect(ctx, db)
	if err != nil {
		return skippedResult{}, err
	}
	defer func() { _ = conn.Close() }()
	release, err := lockAndRecover(ctx, conn, cfg, opts)
	if err != nil {
		return skippedResult{}, err
	}
	defer release()
	return checkPending(ctx, conn, mode, cfg.ETL.VerifyAfterImport)
}

func checkPending(ctx context.Context, conn *sql.Conn, mode string, verify bool) (skippedResult, error) {
	meta, err := publish.DatasetMeta(ctx, conn)
	if err != nil || upstreamPending(meta, mode) {
		return skippedResult{}, err
	}
	// The source tag commits before verification, so it cannot prove a prior attempt passed.
	if verify && meta.SourceTag != nil && (*meta.SourceTag == "mode:"+config.ModeFull || *meta.SourceTag == "mode:"+config.ModeIncremental) {
		if err := verifyAfter(ctx, conn, "Post-import"); err != nil {
			return skippedResult{}, err
		}
	}
	slog.InfoContext(ctx, "Background upstream import no longer pending")
	return skipped(meta.Summary), nil
}

const bootstrapTag = "bootstrap:seed"

func (r Runner) bootstrap(ctx context.Context, conn *sql.Conn, cfg config.JobSettings, targetMode string) (bootstrapResult, error) {
	meta, err := publish.DatasetMeta(ctx, conn)
	if err != nil {
		return bootstrapResult{}, err
	}
	status := "initialized"
	if meta.Version == 0 {
		input, err := r.prepareImport(ctx, cfg, config.ModeSeed, bootstrapTag)
		if err != nil {
			return bootstrapResult{}, err
		}
		if _, err := importCorpus(ctx, conn, input, true); err != nil {
			return bootstrapResult{}, err
		}
		ctx = context.WithoutCancel(ctx) // The seed snapshot has committed.
		meta, err = publish.DatasetMeta(ctx, conn)
		if err != nil {
			return bootstrapResult{}, err
		}
		status = "seeded"
		if cfg.VerifyAfterImport {
			if err := verifyAfter(ctx, conn, "Post-bootstrap"); err != nil {
				return bootstrapResult{}, err
			}
		}
	}
	pending := upstreamPending(meta, targetMode)
	return bootstrapResult{status, meta.Version, pending, targetMode}, nil
}

func upstreamPending(meta publish.Meta, mode string) bool {
	return mode != config.ModeSeed && meta.SourceTag != nil && (*meta.SourceTag == bootstrapTag || *meta.SourceTag == publish.UnconfirmedSourceTag)
}

func verifyAfter(ctx context.Context, conn *sql.Conn, label string) error {
	report, err := publish.Verify(ctx, conn)
	if err == nil {
		slog.InfoContext(ctx, fmt.Sprintf("%s verification passed: {'status': '%s', 'dataset_version': %d, 'word_count': %d, 'example_count': %d, 'quote_count': %d}",
			label, report.Status, report.DatasetVersion, report.WordCount, report.ExampleCount, report.QuoteCount))
	}
	return err
}

func validateModeInputs(cfg config.JobSettings, mode string) error {
	if mode != config.ModeFull {
		return nil
	}
	if cfg.MaxUpstreamWords != nil || cfg.MaxUpstreamExamples != nil {
		return errors.New("debug row limits would prune the corpus in full mode")
	}
	if path := cfg.KaikkiJSONLPath; path != nil {
		if st, err := os.Stat(*path); err != nil || !st.Mode().IsRegular() {
			return fmt.Errorf("configured Kaikki JSONL is not an existing regular file: %s", *path)
		}
	}
	return nil
}

func (r Runner) prepareImport(ctx context.Context, cfg config.JobSettings, mode, tag string) (publish.Input, error) {
	if err := validateModeInputs(cfg, mode); err != nil {
		return publish.Input{}, err
	}
	var fetched []source.FetchResult
	if mode == config.ModeIncremental || mode == config.ModeFull {
		fetch := r.Fetch
		if fetch == nil {
			fetch = source.FetchAll
		}
		opts := source.FetchOptions{UserAgent: source.DefaultUserAgent, RollingSHA256: cfg.UpstreamSHA256}
		if cfg.HTTPUserAgent != nil && *cfg.HTTPUserAgent != "" {
			opts.UserAgent = *cfg.HTTPUserAgent
		}
		slog.InfoContext(ctx, "Fetching upstream corpora into "+cfg.DataDir)
		var err error
		fetched, err = fetch(ctx, cfg.DataDir, opts)
		if err != nil {
			return publish.Input{}, err
		}
	}

	paths := make(map[string]string, len(fetched))
	digests := make(map[string]string, len(fetched))
	for _, result := range fetched {
		paths[result.Source], digests[result.Source] = result.Path, result.SHA256
	}
	rev, err := pipelineRevision()
	if err != nil {
		return publish.Input{}, err
	}
	doc, err := newFingerprintDocument(cfg, mode, tag, rev, digests)
	if err != nil {
		return publish.Input{}, err
	}
	fp, err := fingerprint(doc)
	if err != nil {
		return publish.Input{}, err
	}
	return r.corpusInput(ctx, cfg, mode, tag, fp, paths)
}

func importCorpus(ctx context.Context, conn *sql.Conn, in publish.Input, force bool) (any, error) {
	if !force {
		prior, unchanged, err := publish.UnchangedDataset(ctx, conn, *in.Fingerprint)
		if err != nil {
			return nil, err
		}
		if unchanged {
			slog.InfoContext(ctx, fmt.Sprintf("inputs unchanged since dataset version %d; skipping publish (use --force to republish)", prior.Version))
			return skipped(prior), nil
		}
	}

	summary, err := publish.Publish(ctx, conn, in)
	if err != nil {
		return nil, err
	}
	return imported(summary), nil
}

func (r Runner) corpusInput(ctx context.Context, cfg config.JobSettings, mode, tag, fp string, paths map[string]string) (publish.Input, error) {
	in := publish.Input{
		Mode: mode, SourceTag: tag, Fingerprint: &fp,
		Words:    countRecords(ctx, "Seed", "words", seed.Words()),
		Examples: countRecords(ctx, "Seed", "examples", seed.Examples()),
		Quotes:   countRecords(ctx, "Seed", "quotes", seed.Quotes()),
	}
	if mode != config.ModeSeed {
		cefr, err := source.LoadCEFRMap(paths["cefrj"], paths["octanove_c1c2"])
		if err != nil {
			return publish.Input{}, err
		}
		in.LemmaLookup, err = source.LoadLemmaLookup(paths["ecdict_lemma"])
		if err != nil {
			return publish.Input{}, err
		}
		upstream := source.ParseECDICT(paths["ecdict"], cefr, nil, cfg.MaxUpstreamWords)
		if err := requireRecords(ctx, "ECDICT", "words", upstream); err != nil {
			return publish.Input{}, err
		}
		words := []corpus.Words{countRecords(ctx, "ECDICT", "words", upstream)}
		if mode == config.ModeFull && cfg.KaikkiJSONLPath != nil {
			kaikki := source.ParseKaikki(*cfg.KaikkiJSONLPath, nil)
			if err := requireRecords(ctx, "Kaikki", "English words", kaikki); err != nil {
				return publish.Input{}, err
			}
			words = append(words, countRecords(ctx, "Kaikki", "English words", kaikki))
		}
		examples := source.ParseManyThings(paths["manythings_cmn"], cfg.MaxUpstreamExamples)
		if err := requireRecords(ctx, "ManyThings", "examples", examples); err != nil {
			return publish.Input{}, err
		}
		in.Words = corpus.Concat(append(words, in.Words)...)
		in.Examples = corpus.Concat(countRecords(ctx, "ManyThings", "examples", examples), in.Examples)
		quotes, err := r.mergedQuotes(ctx, paths, in.Quotes)
		if err != nil {
			return publish.Input{}, err
		}
		in.Quotes = countRecords(ctx, "Merged", "quotes", corpus.Slice(quotes))
	}

	return in, nil
}

func (r Runner) mergedQuotes(ctx context.Context, paths map[string]string, seedQuotes corpus.Quotes) ([]corpus.Quote, error) {
	simp, err := source.LoadCEDICTSimplifier(paths["cc_cedict"])
	if err != nil {
		return nil, err
	}
	chapters := make([]string, 20)
	for i := range chapters {
		chapters[i] = paths[fmt.Sprintf("legge_analects_%d", i+1)]
	}
	parseAnalects := r.parseAnalects
	if parseAnalects == nil {
		parseAnalects = source.ParseAnalects
	}
	tatoeba := source.TatoebaPaths{
		Tags:         paths["tatoeba_eng_tags"],
		CmnTags:      paths["tatoeba_cmn_tags"],
		Links:        paths["tatoeba_eng_cmn_links"],
		CmnSentences: paths["tatoeba_cmn_sentences"],
		EngSentences: paths["tatoeba_eng_sentences"],
	}
	return materializeQuotes(ctx, seedQuotes,
		quotemerge.Source{Name: "Analects", Quotes: parseAnalects(paths["chinese_poetry_lunyu"], chapters)},
		quotemerge.Source{Name: "Tatoeba", Quotes: source.ParseTatoebaProverbs(tatoeba, simp)},
		quotemerge.Source{Name: "CC-CEDICT", Quotes: source.ParseCEDICTQuotes(paths["cc_cedict"], nil)},
		quotemerge.Source{Name: "Wiktionary", Quotes: source.ParseWiktionaryProverbs(paths["kaikki_zh_proverb"], simp, nil)},
	)
}

// Count before deduplication: an upstream may consist entirely of valid
// duplicates. Probing it separately would scan the large Tatoeba exports twice.
func materializeQuotes(ctx context.Context, seedQuotes corpus.Quotes, upstreams ...quotemerge.Source) ([]corpus.Quote, error) {
	sources := []quotemerge.Source{{Name: "Seed", Quotes: seedQuotes}}
	counts := make([]int, len(upstreams))
	for i, src := range upstreams {
		stream := src.Quotes
		src.Quotes = func(yield func(corpus.Quote, error) bool) {
			for q, err := range stream {
				if err == nil {
					counts[i]++
				}
				if !yield(q, err) || err != nil {
					return
				}
			}
		}
		sources = append(sources, src)
	}
	var quotes []corpus.Quote
	for q, err := range quotemerge.Merge(sources...) {
		if err != nil {
			return nil, err
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		quotes = append(quotes, q)
	}
	for i, count := range counts {
		if count == 0 {
			return nil, fmt.Errorf("upstream %s yielded no usable quotes", upstreams[i].Name)
		}
	}
	return quotes, nil
}

// The parsers only yield accepted records. Probe each upstream in isolation
// before opening the database; stop at the first accepted record so even a
// full import can still stream its inputs with bounded memory.
func requireRecords[T any](ctx context.Context, name, unit string, records iter.Seq2[T, error]) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	for _, err := range records {
		return err
	}
	return fmt.Errorf("upstream %s yielded no usable %s", name, unit)
}

func countRecords[T any](ctx context.Context, source, unit string, stream iter.Seq2[T, error]) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		count := 0
		for record, err := range stream {
			if !yield(record, err) || err != nil {
				return
			}
			count++
		}
		slog.InfoContext(ctx, fmt.Sprintf("%s: %d %s", source, count, unit))
	}
}
