// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/quotemerge"
)

const (
	goldenDBDir      = "../testdata/golden/"
	goldenEditionDay = "2035-01-01"
	goldenPrunedWord = "lanternfish"
	goldenPrunedLine = "The lanternfish glows quietly under dark ocean waves."

	// Pin S4 to the legacy seed quote that sorted first before upstream quotes.
	goldenEditionQuote = "Fortune favors the prepared mind."
)

// These are the JSON shapes from the Python fixture generators, kept local
// so the publisher tests do not depend on the Go source parsers or seed loader.
type goldenWord struct {
	Word       string
	SW         string
	IPAUK      *string `json:"ipa_uk"`
	IPAUS      *string `json:"ipa_us"`
	CEFR       *string
	CEFRSource *string `json:"cefr_source"`
	NGSLTier   *string `json:"ngsl_tier"`
	Collins    int
	Oxford3000 int `json:"oxford_3000"`
	POSMask    int `json:"pos_mask"`
	Tags       *string
	TagCSV     *string `json:"tag_csv"`
	Exchange   goldenExchange
	Senses     [][4]*string
}

type goldenExchange normalize.Exchange

func (e *goldenExchange) UnmarshalJSON(data []byte) error {
	d := json.NewDecoder(bytes.NewReader(data))
	open, err := d.Token()
	if err != nil {
		return err
	}
	if open == nil {
		*e = nil
		return nil
	}
	if open != json.Delim('{') {
		return fmt.Errorf("exchange must be an object, got %v", open)
	}
	*e = nil
	for d.More() {
		key, err := d.Token()
		if err != nil {
			return err
		}
		var value string
		if err := d.Decode(&value); err != nil {
			return err
		}
		*e = append(*e, normalize.ExchangePair{Key: key.(string), Value: value})
	}
	_, err = d.Token()
	return err
}

type goldenExample struct {
	SourceKey   string `json:"source_key"`
	EN          string
	ZH          string
	Source      string
	RefID       *string `json:"ref_id"`
	Attribution string
	License     string
	AudioURL    *string `json:"audio_url"`
}

type goldenSeedInputs struct {
	Words    []goldenWord
	Examples []goldenExample
	Quotes   []corpus.Quote
}

type goldenUpstreamInputs struct {
	ECDICT     []goldenWord      `json:"ecdict"`
	Kaikki     []goldenWord      `json:"kaikki_jsonl"`
	Examples   []goldenExample   `json:"manythings_zip"`
	Lemmas     map[string]string `json:"lemma_lookup"`
	Analects   goldenQuotes      `json:"analects"`
	Tatoeba    goldenQuotes      `json:"tatoeba_proverbs"`
	CEDICT     goldenQuotes      `json:"cedict_gz"`
	Wiktionary goldenQuotes      `json:"wiktionary_proverbs"`
}

type goldenQuotes []struct {
	corpus.Quote
	ChineseKey bool `json:"key_zh"`
}

func (rows goldenQuotes) source(name string) quotemerge.Source {
	quotes := make([]corpus.Quote, len(rows))
	for i, row := range rows {
		quotes[i] = row.Quote
		quotes[i].KeyZH = row.ChineseKey
	}
	return quotemerge.Source{Name: name, Quotes: corpus.Slice(quotes)}
}

func (up goldenUpstreamInputs) mergedQuotes(seed corpus.Quotes) corpus.Quotes {
	return quotemerge.Merge(quotemerge.Source{Name: "Seed", Quotes: seed},
		up.Analects.source("Analects"), up.Tatoeba.source("Tatoeba"),
		up.CEDICT.source("CC-CEDICT"), up.Wiktionary.source("Wiktionary"))
}

func readPublisherGolden[T any](t *testing.T, path string) T {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var result T
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	if err := d.Decode(&result); err != nil {
		t.Fatalf("decode %s: %v", path, err)
	}
	return result
}

func goldenWords(t *testing.T, rows []goldenWord) corpus.Words {
	t.Helper()
	records := make([]corpus.Word, 0, len(rows))
	for _, row := range rows {
		tags := row.TagCSV
		if tags == nil || *tags == "" {
			tags = row.Tags
		}
		record := corpus.Word{
			Word: row.Word, SW: row.SW, IPAUK: row.IPAUK, IPAUS: row.IPAUS,
			CEFR: row.CEFR, CEFRSource: row.CEFRSource, NGSLTier: row.NGSLTier,
			Collins: row.Collins, Oxford3000: row.Oxford3000, POSMask: row.POSMask,
			Tags: tags, Exchange: normalize.Exchange(row.Exchange),
		}
		for i, sense := range row.Senses {
			if sense[0] == nil || sense[3] == nil {
				t.Fatalf("fixture word %q sense %d is missing its POS or source", row.Word, i)
			}
			record.Senses = append(record.Senses, normalize.Sense{
				POS: *sense[0], ZH: sense[1], EN: sense[2], Source: *sense[3],
			})
		}
		records = append(records, record)
	}
	return corpus.Slice(records)
}

func goldenExamples(rows []goldenExample) corpus.Examples {
	records := make([]corpus.Example, 0, len(rows))
	for _, row := range rows {
		records = append(records, corpus.Example{
			SourceKey: row.SourceKey, EN: row.EN, ZH: row.ZH, Source: row.Source,
			RefID: row.RefID, Attribution: row.Attribution, License: row.License,
			AudioURL: row.AudioURL,
		})
	}
	return corpus.Slice(records)
}

func TestPublisherGoldenQuotes(t *testing.T) {
	seed := readPublisherGolden[goldenSeedInputs](t, "../seed/seed_corpus.json")
	upstream := readPublisherGolden[goldenUpstreamInputs](t, goldenDBDir+"parsers.json")
	snapshot := readPublisherGolden[struct {
		Quotes []struct {
			EN   string `json:"en_quote"`
			Hash string `json:"quote_hash"`
		} `json:"daily_quotes"`
	}](t, goldenDBDir+"db_S2.json")
	byHash := make(map[string]string)
	for _, row := range snapshot.Quotes {
		byHash[row.Hash] = row.EN
	}
	var total, chineseKeys int
	for q, err := range upstream.mergedQuotes(corpus.Slice(seed.Quotes)) {
		if err != nil {
			t.Fatal(err)
		}
		total++
		if q.KeyZH {
			chineseKeys++
		} else if hash := normalize.SHA1Hex(normalize.QuoteENKey(q.EN)); byHash[hash] != q.EN {
			t.Errorf("golden quote_hash %s: got English %q, want %q", hash, q.EN, byHash[hash])
		}
	}
	// Only seed and Tatoeba use English keys.
	if total != 41 || chineseKeys != 27 {
		t.Fatalf("golden quotes = %d (%d Chinese keys), want 41 (27 Chinese keys)", total, chineseKeys)
	}
}

func TestPublishDatabaseGoldens(t *testing.T) {
	if os.Getenv("ODE_UPDATE_GOLDEN") == "1" {
		t.Skip("ODE_UPDATE_GOLDEN is set; only TestPipelineDatabaseGoldens updates database snapshots")
	}
	for _, scenario := range []struct {
		name, mode  string
		base, prune bool
	}{
		{name: "S1", mode: "seed"},
		{name: "S2", mode: "incremental"},
		{name: "S3", mode: "full", base: true},
		{name: "S4", mode: "full", base: true, prune: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			conn := liveConn(t, "RW", true)
			ctx := t.Context()
			release, err := Lock(ctx, conn, 0)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := release(); err != nil {
					t.Error(err)
				}
			})
			if err := Migrate(ctx, conn, true); err != nil {
				t.Fatal(err)
			}
			seed := readPublisherGolden[goldenSeedInputs](t, "../seed/seed_corpus.json")
			upstream := readPublisherGolden[goldenUpstreamInputs](t, goldenDBDir+"parsers.json")
			run := func(mode, name string) {
				t.Helper()
				fingerprint := "golden:" + name
				in := Input{
					Mode: mode, Words: goldenWords(t, seed.Words), Examples: goldenExamples(seed.Examples),
					Quotes: corpus.Slice(seed.Quotes), SourceTag: "mode:" + mode, Fingerprint: &fingerprint,
				}
				if mode != "seed" {
					words := goldenWords(t, upstream.ECDICT)
					if mode == "full" {
						words = corpus.Concat(words, goldenWords(t, upstream.Kaikki))
					}
					in.Words = corpus.Concat(words, in.Words)
					in.Examples = corpus.Concat(goldenExamples(upstream.Examples), in.Examples)
					in.Quotes = upstream.mergedQuotes(in.Quotes)
					in.LemmaLookup = upstream.Lemmas
				}
				if _, err := Publish(ctx, conn, in); err != nil {
					t.Fatalf("publish %s: %v", name, err)
				}
			}
			if scenario.base {
				run("incremental", scenario.name+"-base")
			}
			if scenario.prune {
				insertGoldenEdition(t, ctx, conn)
				upstream.ECDICT = slices.DeleteFunc(upstream.ECDICT, func(w goldenWord) bool {
					return w.Word == goldenPrunedWord
				})
				upstream.Examples = slices.DeleteFunc(upstream.Examples, func(e goldenExample) bool {
					return e.EN == goldenPrunedLine
				})
			}
			run(scenario.mode, scenario.name)
			want := readPublisherGolden[map[string]any](t, goldenDBDir+"db_"+scenario.name+".json")
			for _, table := range goldenDumpQueries {
				got := dumpGoldenTable(t, ctx, conn, table.name, table.query)
				if diff := cmp.Diff(want[table.name], got); diff != "" {
					t.Errorf("%s (-want +got):\n%s", table.name, diff)
				}
			}
			if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func insertGoldenEdition(t *testing.T, ctx context.Context, conn *sql.Conn) {
	t.Helper()
	var wordID, quoteID uint64
	if err := conn.QueryRowContext(ctx, "SELECT id FROM words WHERE word = ?", goldenPrunedWord).Scan(&wordID); err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRowContext(ctx, "SELECT id FROM daily_quotes WHERE quote_hash = ?",
		normalize.SHA1Hex(goldenEditionQuote)).Scan(&quoteID); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx,
		"INSERT INTO daily_editions (edition_date, word_id, quote_id, server_tz) VALUES (?, ?, ?, ?)",
		goldenEditionDay, wordID, quoteID, "UTC"); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		t.Fatal(err)
	}
}

// Match the columns and row order in the frozen database goldens.
// IDs are intentionally compared, not replaced with natural keys.
var goldenDumpQueries = []struct{ name, query string }{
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

func dumpGoldenTable(t *testing.T, ctx context.Context, conn *sql.Conn, name, query string) any {
	t.Helper()
	rows, err := conn.QueryContext(ctx, query)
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
	values := make([]any, len(columns))
	dest := make([]any, len(columns))
	for i := range values {
		dest[i] = &values[i]
	}
	result := []any{}
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			t.Fatalf("scan %s: %v", name, err)
		}
		row := make(map[string]any, len(columns))
		for i, column := range columns {
			value := normalizeGoldenSQLValue(values[i])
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
		t.Fatalf("read %s: %v", name, err)
	}
	if name == "dataset_meta" && len(result) == 1 {
		return result[0]
	}
	return result
}

func normalizeGoldenSQLValue(value any) any {
	switch v := value.(type) {
	case []byte:
		return string(v)
	case int64:
		return json.Number(strconv.FormatInt(v, 10))
	case uint64:
		return json.Number(strconv.FormatUint(v, 10))
	case time.Time:
		return v.Format(time.DateOnly)
	default:
		return v
	}
}
