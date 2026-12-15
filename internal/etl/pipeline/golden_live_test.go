// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package pipeline

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/source"
)

const (
	goldenFixtureDir    = "../testdata/upstream"
	goldenOutputDir     = "../testdata/golden"
	goldenEditionDate   = "2035-01-01"
	goldenDropWord      = "lanternfish"
	goldenDropExample   = "The lanternfish glows quietly under dark ocean waves."
	goldenS5English     = "the lanternfish glows quietly under dark ocean waves."
	goldenS5Chinese     = "灯笼鱼在漆黑的海浪下安静地发光。"
	goldenS5Attribution = "Updated ManyThings attribution"

	// Pin S4 to the legacy seed quote that sorted first before upstream quotes.
	goldenEditionQuote = "Fortune favors the prepared mind."
)

// TestPipelineDatabaseGoldens exercises the complete fixture parser -> pipeline
// -> publisher path. The selected schema is reset for every scenario and must
// therefore be a disposable test database.
func TestPipelineDatabaseGoldens(t *testing.T) {
	cfg := goldenLiveConfig(t)
	for _, scenario := range []string{"S1", "S2", "S3", "S4", "S5"} {
		t.Run(scenario, func(t *testing.T) {
			goldenResetDatabase(t, cfg)
			runner := goldenFixtureRunner(t, goldenFixtureDir)
			switch scenario {
			case "S1":
				goldenRun(t, runner, cfg, config.ModeSeed)
			case "S2":
				goldenRun(t, runner, cfg, config.ModeIncremental)
			case "S3":
				goldenRun(t, runner, cfg, config.ModeIncremental)
				goldenRun(t, runner, goldenFullConfig(cfg, goldenFixtureDir), config.ModeFull)
			case "S4":
				goldenRun(t, runner, cfg, config.ModeIncremental)
				goldenInsertEdition(t, cfg)
				fixtures := goldenVariantFixtures(t, true, false)
				goldenRun(t, goldenFixtureRunner(t, fixtures), goldenFullConfig(cfg, fixtures), config.ModeFull)
			case "S5":
				goldenRun(t, runner, cfg, config.ModeIncremental)
				goldenStaleExampleMetadata(t, cfg)
				fixtures := goldenVariantFixtures(t, false, true)
				goldenRun(t, goldenFixtureRunner(t, fixtures), cfg, config.ModeIncremental)
			}
			goldenCompareDatabase(t, cfg, scenario)
		})
	}
}

func TestLivePendingOnlyImportsOnce(t *testing.T) {
	cfg := goldenLiveConfig(t)
	goldenResetDatabase(t, cfg)
	runner := goldenFixtureRunner(t, goldenFixtureDir)
	if _, err := runner.Run(t.Context(), cfg, Options{Command: Bootstrap, Mode: config.ModeIncremental}); err != nil {
		t.Fatal(err)
	}
	opts := Options{Mode: config.ModeIncremental, PendingOnly: true}
	got, err := runner.Run(t.Context(), cfg, opts)
	if result, ok := got.(importResult); err != nil || !ok || result.DatasetVersion != 2 {
		t.Fatalf("first pending import = %+v, %v", got, err)
	}
	runner.Fetch = func(context.Context, string, source.FetchOptions) ([]source.FetchResult, error) {
		t.Error("retry fetched upstream after peer publication")
		return nil, errors.New("unexpected fetch")
	}
	got, err = runner.Run(t.Context(), cfg, opts)
	if result, ok := got.(skippedResult); err != nil || !ok || result.DatasetVersion != 2 || !result.Skipped {
		t.Fatalf("second pending import = %+v, %v", got, err)
	}
}

func TestLivePendingOnlyRetriesVerification(t *testing.T) {
	cfg := goldenLiveConfig(t)
	goldenResetDatabase(t, cfg)
	runner := goldenFixtureRunner(t, goldenFixtureDir)
	opts := Options{Mode: config.ModeIncremental, PendingOnly: true}
	if _, err := runner.Run(t.Context(), cfg, Options{Command: Bootstrap, Mode: opts.Mode}); err != nil {
		t.Fatal(err)
	}
	// Incremental imports retain legacy examples that are absent from the inputs.
	_, conn := goldenDB(t, cfg)
	if _, err := conn.ExecContext(t.Context(), `INSERT INTO examples
		(source_key, en_text, zh_text, word_count, source, attribution, license)
		VALUES ('legacy', 'A legacy example sentence.', '旧例句。', 4, 'legacy', 'legacy', '')`); err != nil {
		t.Fatal(err)
	}
	goldenCommit(t, conn)
	wantFailure := func() {
		t.Helper()
		got, err := runner.Run(t.Context(), cfg, opts)
		var failure *publish.VerificationError
		if got != nil || !errors.As(err, &failure) || !strings.Contains(err.Error(), "examples contains rows missing attribution/license") {
			t.Fatalf("pending import = %+v, %v; want failed example verification", got, err)
		}
	}
	wantFailure()
	runner.Fetch = func(context.Context, string, source.FetchOptions) ([]source.FetchResult, error) {
		return nil, errors.New("unexpected fetch after committed import")
	}
	wantFailure()
	cfg.ETL.VerifyAfterImport = false
	got, err := runner.Run(t.Context(), cfg, opts)
	if result, ok := got.(skippedResult); err != nil || !ok || !result.Skipped || result.DatasetVersion != 2 {
		t.Fatalf("verification disabled = %+v, %v", got, err)
	}
	if _, err := conn.ExecContext(t.Context(), `UPDATE examples SET license='CC0-1.0' WHERE source_key='legacy'`); err != nil {
		t.Fatal(err)
	}
	goldenCommit(t, conn)
	cfg.ETL.VerifyAfterImport = true
	got, err = runner.Run(t.Context(), cfg, opts)
	if result, ok := got.(skippedResult); err != nil || !ok || !result.Skipped || result.DatasetVersion != 2 {
		t.Fatalf("retry after repair = %+v, %v", got, err)
	}
}

func TestLivePendingOnlyRechecksAfterUnlockedPreparation(t *testing.T) {
	cfg := goldenLiveConfig(t)
	goldenResetDatabase(t, cfg)
	runner := goldenFixtureRunner(t, goldenFixtureDir)
	if _, err := runner.Run(t.Context(), cfg, Options{Command: Bootstrap, Mode: config.ModeIncremental}); err != nil {
		t.Fatal(err)
	}
	peer := runner
	runner.Fetch = func(ctx context.Context, dir string, opts source.FetchOptions) ([]source.FetchResult, error) {
		// The peer can acquire the writer lock while this attempt fetches.
		if _, err := peer.Run(ctx, cfg, Options{Mode: config.ModeIncremental}); err != nil {
			return nil, err
		}
		return peer.Fetch(ctx, dir, opts)
	}
	got, err := runner.Run(t.Context(), cfg, Options{Mode: config.ModeIncremental, PendingOnly: true, Force: true})
	if result, ok := got.(skippedResult); err != nil || !ok || result.DatasetVersion != 2 || !result.Skipped {
		t.Fatalf("pending import after peer published = %+v, %v", got, err)
	}
}

func TestLivePendingOnlyVerifiesPeerPublication(t *testing.T) {
	cfg := goldenLiveConfig(t)
	goldenResetDatabase(t, cfg)
	peer := goldenFixtureRunner(t, goldenFixtureDir)
	if _, err := peer.Run(t.Context(), cfg, Options{Command: Bootstrap, Mode: config.ModeFull}); err != nil {
		t.Fatal(err)
	}
	runner := peer
	runner.Fetch = func(ctx context.Context, dir string, opts source.FetchOptions) ([]source.FetchResult, error) {
		goldenRun(t, peer, cfg, config.ModeFull)
		_, conn := goldenDB(t, cfg)
		if _, err := conn.ExecContext(ctx, "UPDATE daily_quotes SET license=''"); err != nil {
			t.Fatal(err)
		}
		goldenCommit(t, conn)
		return peer.Fetch(ctx, dir, opts)
	}
	got, err := runner.Run(t.Context(), cfg, Options{Mode: config.ModeFull, PendingOnly: true, Force: true})
	var failure *publish.VerificationError
	if got != nil || !errors.As(err, &failure) || !strings.Contains(err.Error(), "daily_quotes contains rows missing attribution/license") {
		t.Fatalf("pending import after peer published = %+v, %v; want failed quote verification", got, err)
	}
}

func goldenLiveConfig(t *testing.T) config.Config {
	t.Helper()
	rawPort := os.Getenv("TEST_MYSQL_PORT")
	database := os.Getenv("TEST_MYSQL_DB")
	if rawPort == "" || database == "" {
		t.Skip("TEST_MYSQL_PORT and TEST_MYSQL_DB are required for destructive pipeline golden tests")
	}
	port, err := strconv.Atoi(rawPort)
	if err != nil || port < 1 || port > 65535 {
		t.Fatalf("TEST_MYSQL_PORT = %q, want a TCP port", rawPort)
	}
	return config.Config{
		Database: config.DatabaseSettings{
			Host:     goldenEnv("TEST_MYSQL_HOST", "127.0.0.1"),
			Port:     port,
			Name:     database,
			User:     goldenEnv("TEST_MYSQL_RW_USER", "ode_etl_rw"),
			Password: goldenEnv("TEST_MYSQL_RW_PASS", "etl_pass_test"),
		},
		ETL: config.JobSettings{
			Mode: config.ModeSeed, DataDir: t.TempDir(), InitSchema: true,
			VerifyAfterImport: true,
		},
	}
}

func goldenEnv(name, fallback string) string {
	if value, ok := os.LookupEnv(name); ok {
		return value
	}
	return fallback
}

func goldenFixtureRunner(t *testing.T, dir string) Runner {
	t.Helper()
	alignment, err := os.ReadFile(filepath.Join(dir, "analects", "align.json"))
	if err != nil {
		t.Fatal(err)
	}
	runner := Runner{parseAnalects: func(lunyu string, chapters []string) corpus.Quotes {
		return source.ParseAnalectsWithAlignment(lunyu, chapters[:2], alignment)
	}}
	runner.Fetch = func(_ context.Context, _ string, _ source.FetchOptions) ([]source.FetchResult, error) {
		files := []struct{ name, file string }{
			{"ecdict", "ecdict.csv"},
			{"ecdict_lemma", "lemma.en.txt"},
			{"cefrj", "cefrj.csv"},
			{"octanove_c1c2", "octanove_c1c2.csv"},
			{"manythings_cmn", "cmn-eng.zip"},
			{"cc_cedict", "cedict.txt.gz"},
			{"tatoeba_eng_tags", "tatoeba/eng_tags.tsv.bz2"},
			{"tatoeba_eng_cmn_links", "tatoeba/eng-cmn_links.tsv.bz2"},
			{"tatoeba_cmn_sentences", "tatoeba/cmn_sentences_detailed.tsv.bz2"},
			{"tatoeba_eng_sentences", "tatoeba/eng_sentences_detailed.tsv.bz2"},
			{"tatoeba_cmn_tags", "tatoeba/cmn_tags.tsv.bz2"},
			{"kaikki_zh_proverb", "kaikki-zh-proverb.jsonl.gz"},
			{"chinese_poetry_lunyu", "analects/lunyu.json"},
			{"legge_analects_1", "analects/chapter-1.xhtml"},
			{"legge_analects_2", "analects/chapter-2.xhtml"},
		}
		results := make([]source.FetchResult, 0, len(files))
		for _, file := range files {
			path := filepath.Join(dir, file.file)
			if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
				if err == nil {
					err = errors.New("not a regular file")
				}
				return nil, errors.New(file.name + " fixture unavailable: " + err.Error())
			}
			results = append(results, source.FetchResult{Source: file.name, Path: path, SHA256: "fixture:" + file.file})
		}
		return results, nil
	}
	return runner
}

func goldenFullConfig(cfg config.Config, fixtures string) config.Config {
	path := filepath.Join(fixtures, "kaikki.jsonl.gz")
	cfg.ETL.KaikkiJSONLPath = &path
	return cfg
}

func goldenRun(t *testing.T, runner Runner, cfg config.Config, mode string) {
	t.Helper()
	if _, err := runner.Run(t.Context(), cfg, Options{Mode: mode, Command: Import, Force: true}); err != nil {
		t.Fatalf("run %s pipeline: %v", mode, err)
	}
}

func goldenDB(t *testing.T, cfg config.Config) (*sql.DB, *sql.Conn) {
	t.Helper()
	db, err := publish.Open(cfg.Database)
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
		if err := conn.Close(); err != nil && !errors.Is(err, sql.ErrConnDone) {
			t.Error(err)
		}
	})
	return db, conn
}

func goldenResetDatabase(t *testing.T, cfg config.Config) {
	t.Helper()
	_, conn := goldenDB(t, cfg)
	_, err := conn.ExecContext(t.Context(), `DROP TABLE IF EXISTS
		words, word_senses, examples, word_example_map, daily_quotes, dataset_meta,
		words_staging, word_senses_staging, examples_staging, word_example_map_staging, daily_quotes_staging,
		words_old, word_senses_old, examples_old, word_example_map_old, daily_quotes_old,
		word_random_buckets, word_random_buckets_staging, word_random_buckets_old`)
	if err != nil {
		t.Fatal(err)
	}
	var editions int
	if err := conn.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM information_schema.TABLES
		WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='daily_editions'`).Scan(&editions); err != nil {
		t.Fatal(err)
	}
	if editions == 1 {
		if _, err := conn.ExecContext(t.Context(), "DELETE FROM daily_editions"); err != nil {
			t.Fatal(err)
		}
	}
	goldenCommit(t, conn)
}

func goldenInsertEdition(t *testing.T, cfg config.Config) {
	t.Helper()
	_, conn := goldenDB(t, cfg)
	var wordID, quoteID uint64
	if err := conn.QueryRowContext(t.Context(), "SELECT id FROM words WHERE word = ?", goldenDropWord).Scan(&wordID); err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRowContext(t.Context(), "SELECT id FROM daily_quotes WHERE quote_hash = ?",
		normalize.SHA1Hex(goldenEditionQuote)).Scan(&quoteID); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(t.Context(),
		"INSERT INTO daily_editions (edition_date, word_id, quote_id, server_tz) VALUES (?, ?, ?, ?)",
		goldenEditionDate, wordID, quoteID, "UTC"); err != nil {
		t.Fatal(err)
	}
	goldenCommit(t, conn)
}

// Simulate stale metadata kept by an earlier importer, without changing the
// upstream key. Re-importing the fixture must refresh all four columns.
func goldenStaleExampleMetadata(t *testing.T, cfg config.Config) {
	t.Helper()
	_, conn := goldenDB(t, cfg)
	if _, err := conn.ExecContext(t.Context(), `UPDATE examples SET word_count=4,
		source='legacy', source_ref_id='legacy-ref', audio_url='https://example.com/legacy'
		WHERE en_text=?`, goldenDropExample); err != nil {
		t.Fatal(err)
	}
	goldenCommit(t, conn)
}

func goldenCommit(t *testing.T, conn *sql.Conn) {
	t.Helper()
	if _, err := conn.ExecContext(t.Context(), "COMMIT"); err != nil {
		t.Fatal(err)
	}
}

func goldenVariantFixtures(t *testing.T, prune, s5 bool) string {
	t.Helper()
	destination := filepath.Join(t.TempDir(), "upstream")
	if err := os.CopyFS(destination, os.DirFS(goldenFixtureDir)); err != nil {
		t.Fatal(err)
	}
	if prune {
		goldenFilterECDICT(t, filepath.Join(destination, "ecdict.csv"), goldenDropWord)
		goldenRewriteManyThings(t, filepath.Join(destination, "cmn-eng.zip"), func(line []byte) ([]byte, bool) {
			return line, !bytes.HasPrefix(line, []byte(goldenDropExample+"\t"))
		})
	}
	if s5 {
		goldenAppendS5Word(t, filepath.Join(destination, "ecdict.csv"))
		goldenRewriteManyThings(t, filepath.Join(destination, "cmn-eng.zip"), func(line []byte) ([]byte, bool) {
			if !bytes.HasPrefix(line, []byte(goldenDropExample+"\t")) {
				return line, true
			}
			columns := bytes.Split(line, []byte{'\t'})
			columns[0], columns[1] = []byte(goldenS5English), []byte(goldenS5Chinese)
			return bytes.Join(append(columns[:2], []byte(goldenS5Attribution)), []byte{'\t'}), true
		})
	}
	return destination
}

func goldenFilterECDICT(t *testing.T, path, word string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := bytes.SplitAfter(data, []byte{'\n'})
	lines = filterGoldenLines(lines, func(line []byte) bool { return !bytes.HasPrefix(line, []byte(word+",")) })
	if err := os.WriteFile(path, bytes.Join(lines, nil), 0o644); err != nil {
		t.Fatal(err)
	}
}

func filterGoldenLines(lines [][]byte, keep func([]byte) bool) [][]byte {
	result := lines[:0]
	for _, line := range lines {
		if keep(line) {
			result = append(result, line)
		}
	}
	return result
}

func goldenAppendS5Word(t *testing.T, path string) {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	r := csv.NewReader(f)
	header, err := r.Read()
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	values := map[string]string{
		"word": "fixturecomet", "definition": "n. a synthetic comet used in a fixture",
		"translation": "n. 测试彗星", "phonetic": "fɪkstʃəkɒmɪt", "collins": "1",
		"tag": "gre", "exchange": "s:fixturecomets",
	}
	row := make([]string, len(header))
	for i, name := range header {
		row[i] = values[name]
	}
	var encoded bytes.Buffer
	w := csv.NewWriter(&encoded)
	w.UseCRLF = false
	if err := w.Write(row); err != nil {
		t.Fatal(err)
	}
	w.Flush()
	if err := w.Error(); err != nil {
		t.Fatal(err)
	}
	out, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	if info, err := out.Stat(); err != nil {
		t.Fatal(err)
	} else if info.Size() > 0 {
		if _, err := out.Write([]byte{'\n'}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := out.Write(encoded.Bytes()); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}

func goldenRewriteManyThings(t *testing.T, path string, rewrite func([]byte) ([]byte, bool)) {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	zw := zip.NewWriter(&output)
	selected := false
	for _, member := range zr.File {
		r, err := member.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(r)
		_ = r.Close()
		if err != nil {
			t.Fatal(err)
		}
		if !selected && strings.HasSuffix(member.Name, ".txt") && !strings.Contains(strings.ToLower(member.Name), "about") {
			selected = true
			lines := bytes.SplitAfter(data, []byte{'\n'})
			kept := lines[:0]
			for _, line := range lines {
				ending := []byte(nil)
				body := line
				if bytes.HasSuffix(body, []byte{'\n'}) {
					ending, body = []byte{'\n'}, body[:len(body)-1]
				}
				if bytes.HasSuffix(body, []byte{'\r'}) {
					ending, body = []byte{'\r', '\n'}, body[:len(body)-1]
				}
				body, keep := rewrite(body)
				if keep {
					kept = append(kept, append(body, ending...))
				}
			}
			data = bytes.Join(kept, nil)
		}
		header := member.FileHeader
		w, err := zw.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zr.Close(); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, output.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func goldenCompareDatabase(t *testing.T, cfg config.Config, scenario string) {
	t.Helper()
	path := filepath.Join(goldenOutputDir, "db_"+scenario+".json")
	_, conn := goldenDB(t, cfg)
	got := make(map[string]any, len(goldenQueries))
	for _, table := range goldenQueries {
		got[table.name] = goldenDumpTable(t, conn, table.name, table.query)
	}
	if os.Getenv("ODE_UPDATE_GOLDEN") == "1" {
		goldenWriteDatabase(t, path, got)
		return
	}

	wantData, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]any
	decoder := json.NewDecoder(bytes.NewReader(wantData))
	decoder.UseNumber()
	if err := decoder.Decode(&want); err != nil {
		t.Fatal(err)
	}
	for _, table := range goldenQueries {
		if diff := cmp.Diff(want[table.name], got[table.name]); diff != "" {
			t.Errorf("%s (-Python +Go):\n%s", table.name, diff)
		}
	}
}

func goldenWriteDatabase(t *testing.T, path string, snapshot map[string]any) {
	t.Helper()
	var data bytes.Buffer
	encoder := json.NewEncoder(&data)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(snapshot); err != nil {
		t.Fatalf("encode %s: %v", path, err)
	}
	if err := os.WriteFile(path, data.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("updated %s", path)
}

// Match the columns and row order in the frozen database goldens. Comparing
// IDs as well as natural keys catches changes in parser and stream precedence.
var goldenQueries = []struct{ name, query string }{
	{"words", `SELECT id, word, sw, word_len, ipa_uk, ipa_us, cefr, cefr_source,
		ngsl_tier, collins, oxford_3000, pos_mask, tag_csv, exchange_json,
		is_daily_eligible FROM words ORDER BY word`},
	{"word_senses", `SELECT s.id, s.word_id, w.word, s.pos, s.zh_def, s.en_def, s.source,
		s.sort_order FROM word_senses s LEFT JOIN words w ON w.id = s.word_id
		ORDER BY w.word, s.pos, s.sort_order, s.id`},
	{"examples", `SELECT id, source_key, en_text, zh_text, word_count, source, source_ref_id,
		attribution, license, audio_url FROM examples ORDER BY source_key`},
	{"word_example_map", `SELECT m.word_id, w.word, m.example_id, e.source_key, m.rank_score
		FROM word_example_map m LEFT JOIN words w ON w.id = m.word_id
		LEFT JOIN examples e ON e.id = m.example_id
		ORDER BY w.word, e.source_key, m.rank_score, m.word_id, m.example_id`},
	{"daily_quotes", `SELECT id, quote_hash, en_quote, zh_quote, author, category, char_len, source,
		attribution, license FROM daily_quotes ORDER BY quote_hash`},
	{"daily_editions", `SELECT d.edition_date, d.word_id, w.word, d.quote_id, q.quote_hash, d.server_tz
		FROM daily_editions d LEFT JOIN words w ON w.id = d.word_id
		LEFT JOIN daily_quotes q ON q.id = d.quote_id
		ORDER BY d.edition_date, d.word_id, d.quote_id`},
	{"dataset_meta", `SELECT id, version, word_count, example_count, quote_count, etl_source_ts
		FROM dataset_meta WHERE id = 1`},
}

func goldenDumpTable(t *testing.T, conn *sql.Conn, name, query string) any {
	t.Helper()
	rows, err := conn.QueryContext(t.Context(), query)
	if err != nil {
		t.Fatalf("query %s: %v", name, err)
	}
	defer func() {
		if err := rows.Close(); err != nil {
			t.Errorf("close %s rows: %v", name, err)
		}
	}()
	columns, err := rows.Columns()
	if err != nil {
		t.Fatal(err)
	}
	values, destinations := make([]any, len(columns)), make([]any, len(columns))
	for i := range values {
		destinations[i] = &values[i]
	}
	result := []any{}
	for rows.Next() {
		if err := rows.Scan(destinations...); err != nil {
			t.Fatal(err)
		}
		row := make(map[string]any, len(columns))
		for i, column := range columns {
			value := goldenSQLValue(values[i])
			if text, ok := value.(string); ok && column == "exchange_json" {
				if err := json.Unmarshal([]byte(text), &value); err != nil {
					t.Fatalf("decode %s.exchange_json: %v", name, err)
				}
			}
			row[column] = value
		}
		result = append(result, row)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if name == "dataset_meta" && len(result) == 1 {
		return result[0]
	}
	return result
}

func goldenSQLValue(value any) any {
	switch value := value.(type) {
	case []byte:
		return string(value)
	case int64:
		return json.Number(strconv.FormatInt(value, 10))
	case uint64:
		return json.Number(strconv.FormatUint(value, 10))
	case time.Time:
		return value.Format(time.DateOnly)
	default:
		return value
	}
}
