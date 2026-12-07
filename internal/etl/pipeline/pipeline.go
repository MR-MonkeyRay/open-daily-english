// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package pipeline orchestrates ETL from input selection to snapshot verification.
package pipeline

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"os"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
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
	LockTimeout int
	ConfigPath  string
}

// Runner executes against one database session. Fetch defaults to source.FetchAll;
// tests can supply local paths and their digests without contacting upstream.
type Runner struct {
	Fetch func(context.Context, string, source.FetchOptions) ([]source.FetchResult, error)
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
	if opts.Command == Import {
		if err := validateModeInputs(cfg.ETL, mode); err != nil {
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
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	if opts.Command == VerifyOnly {
		return publish.Verify(ctx, conn)
	}

	release, err := publish.Lock(ctx, conn, opts.LockTimeout)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err := release(); err != nil {
			// Match Python: report a release failure and close the session;
			// it does not invalidate a completed import.
			slog.ErrorContext(ctx, err.Error())
		}
	}()
	if err := publish.Migrate(ctx, conn, cfg.ETL.InitSchema); err != nil {
		return nil, err
	}

	switch opts.Command {
	case MigrateOnly:
		return migrationResult{Migrated: true}, nil
	case Bootstrap:
		return r.bootstrap(ctx, conn, cfg.ETL, mode)
	case Import:
		result, err := r.importCorpus(ctx, conn, cfg.ETL, mode, "mode:"+mode, opts.Force)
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

const bootstrapTag = "bootstrap:seed"

func (r Runner) bootstrap(ctx context.Context, conn *sql.Conn, cfg config.JobSettings, targetMode string) (bootstrapResult, error) {
	meta, err := publish.DatasetMeta(ctx, conn)
	if err != nil {
		return bootstrapResult{}, err
	}
	status := "initialized"
	if meta.Version == 0 {
		if _, err := r.importCorpus(ctx, conn, cfg, config.ModeSeed, bootstrapTag, true); err != nil {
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
	pending := targetMode != config.ModeSeed && meta.SourceTag != nil && *meta.SourceTag == bootstrapTag
	return bootstrapResult{status, meta.Version, pending, targetMode}, nil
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

func (r Runner) importCorpus(ctx context.Context, conn *sql.Conn, cfg config.JobSettings, mode, tag string, force bool) (any, error) {
	if err := validateModeInputs(cfg, mode); err != nil {
		return nil, err
	}
	var fetched []source.FetchResult
	if mode == config.ModeIncremental || mode == config.ModeFull {
		fetch := r.Fetch
		if fetch == nil {
			fetch = source.FetchAll
		}
		opts := source.FetchOptions{UserAgent: source.DefaultUserAgent}
		if cfg.HTTPUserAgent != nil && *cfg.HTTPUserAgent != "" {
			opts.UserAgent = *cfg.HTTPUserAgent
		}
		if cfg.ManyThingsSHA256 != nil {
			opts.ManyThingsSHA256 = *cfg.ManyThingsSHA256
		}
		slog.InfoContext(ctx, "Fetching upstream corpora into "+cfg.DataDir)
		var err error
		fetched, err = fetch(ctx, cfg.DataDir, opts)
		if err != nil {
			return nil, err
		}
	}

	paths := make(map[string]string, len(fetched))
	digests := make(map[string]string, len(fetched))
	for _, result := range fetched {
		paths[result.Source], digests[result.Source] = result.Path, result.SHA256
	}
	rev, err := pipelineRevision()
	if err != nil {
		return nil, err
	}
	doc, err := newFingerprintDocument(cfg, mode, tag, rev, digests)
	if err != nil {
		return nil, err
	}
	fp, err := fingerprint(doc)
	if err != nil {
		return nil, err
	}
	if !force {
		prior, unchanged, err := publish.UnchangedDataset(ctx, conn, fp)
		if err != nil {
			return nil, err
		}
		if unchanged {
			slog.InfoContext(ctx, fmt.Sprintf("inputs unchanged since dataset version %d; skipping publish (use --force to republish)", prior.Version))
			return skipped(prior), nil
		}
	}

	in, err := corpusInput(cfg, mode, tag, fp, paths)
	if err != nil {
		return nil, err
	}

	summary, err := publish.Publish(ctx, conn, in)
	if err != nil {
		return nil, err
	}
	return imported(summary), nil
}

func corpusInput(cfg config.JobSettings, mode, tag, fp string, paths map[string]string) (publish.Input, error) {
	in := publish.Input{
		Mode: mode, SourceTag: tag, Fingerprint: &fp,
		Words: seed.Words(), Examples: seed.Examples(), Quotes: seed.Quotes(),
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
		if mode == config.ModeFull && cfg.KaikkiJSONLPath != nil {
			in.Words = corpus.Concat(upstream, source.ParseKaikki(*cfg.KaikkiJSONLPath, nil), in.Words)
		} else {
			in.Words = corpus.Concat(upstream, in.Words)
		}
		in.Examples = corpus.Concat(source.ParseManyThings(paths["manythings_cmn"], cfg.MaxUpstreamExamples), in.Examples)
	}

	return in, nil
}
