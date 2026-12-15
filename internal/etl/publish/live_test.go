// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/seed"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
)

// Publisher tests require an explicit disposable database. The repo-wide
// API tests use open_daily_english, populated by the Go ETL in CI.
func liveSettings(t testing.TB, role string) config.DatabaseSettings {
	t.Helper()
	rawPort := os.Getenv("TEST_MYSQL_PORT")
	if rawPort == "" {
		t.Skip("TEST_MYSQL_PORT not set")
	}
	database := os.Getenv("TEST_MYSQL_DB")
	if database == "" {
		t.Skip("TEST_MYSQL_DB not set; publisher tests require a disposable database")
	}
	port, err := strconv.Atoi(rawPort)
	if err != nil || port < 1 || port > 65535 {
		t.Fatalf("TEST_MYSQL_PORT = %q, want a TCP port", rawPort)
	}
	settings := config.DatabaseSettings{
		Host: liveEnv("TEST_MYSQL_HOST", "127.0.0.1"),
		Port: port,
		Name: database,
	}
	switch role {
	case "RW":
		settings.User = liveEnv("TEST_MYSQL_RW_USER", "ode_etl_rw")
		settings.Password = liveEnv("TEST_MYSQL_RW_PASS", "etl_pass_test")
	case "RO":
		settings.User = liveEnv("TEST_MYSQL_RO_USER", "ode_api_ro")
		settings.Password = liveEnv("TEST_MYSQL_RO_PASS", "api_pass_test")
	default:
		t.Fatalf("unknown live database role %q", role)
	}
	return settings
}

func liveConn(t testing.TB, role string, mutate bool) *sql.Conn {
	t.Helper()
	db, err := Open(liveSettings(t, role))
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
	if mutate {
		liveExec(t, conn, `DROP TABLE IF EXISTS
			words, word_senses, examples, word_example_map, daily_quotes, dataset_meta,
			words_staging, word_senses_staging, examples_staging, word_example_map_staging, daily_quotes_staging,
			words_old, word_senses_old, examples_old, word_example_map_old, daily_quotes_old,
			word_random_buckets, word_random_buckets_staging, word_random_buckets_old`)
		// Keep the daily_editions table used by the writer/reader grants.
		if liveInt(t, conn, `SELECT COUNT(*) FROM information_schema.TABLES
			WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='daily_editions'`) == 1 {
			liveExec(t, conn, "DELETE FROM daily_editions")
		}
	}
	return conn
}

func liveEnv(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return fallback
}

func liveExec(t testing.TB, conn *sql.Conn, stmt string, args ...any) {
	t.Helper()
	if _, err := conn.ExecContext(t.Context(), stmt, args...); err != nil {
		t.Fatalf("%s: %v", stmt, err)
	}
	liveCommit(t, conn)
}

func liveCommit(t testing.TB, conn *sql.Conn) {
	t.Helper()
	if _, err := conn.ExecContext(t.Context(), "COMMIT"); err != nil {
		t.Fatal(err)
	}
}

func liveInt(t testing.TB, conn *sql.Conn, stmt string, args ...any) int64 {
	t.Helper()
	var result int64
	if err := conn.QueryRowContext(t.Context(), stmt, args...).Scan(&result); err != nil {
		t.Fatalf("%s: %v", stmt, err)
	}
	liveCommit(t, conn)
	return result
}

func liveWantInt(t *testing.T, conn *sql.Conn, want int64, stmt string, args ...any) {
	t.Helper()
	if got := liveInt(t, conn, stmt, args...); got != want {
		t.Errorf("%s (%v) = %d, want %d", stmt, args, got, want)
	}
}

func liveWriter(t *testing.T) *sql.Conn {
	t.Helper()
	conn, _ := liveLockedWriter(t)
	return conn
}

func liveLockedWriter(t *testing.T) (*sql.Conn, func()) {
	t.Helper()
	conn := liveConn(t, "RW", true)
	release, err := Lock(t.Context(), conn, 0)
	if err != nil {
		t.Fatal(err)
	}
	unlock := func() {
		t.Helper()
		if release == nil {
			return
		}
		if err := release(); err != nil {
			t.Errorf("release ETL lock: %v", err)
		}
		release = nil
	}
	t.Cleanup(unlock)
	if err := Migrate(t.Context(), conn, true); err != nil {
		t.Fatal(err)
	}
	return conn, unlock
}

func liveString(value string) *string { return &value }

func liveWord(word string) corpus.Word {
	return corpus.Word{
		Word: word, Collins: 3,
		Senses: []normalize.Sense{{
			POS: "n", EN: liveString("test sense for " + word), ZH: liveString("释义"), Source: "curated",
		}},
	}
}

func liveQuote(en string) corpus.Quote {
	return corpus.Quote{
		EN: en, ZH: "谚语", Source: "curated", Attribution: "Test fixture", License: "CC0-1.0",
	}
}

func liveExample(key, en string) corpus.Example {
	return corpus.Example{
		SourceKey: key, EN: en, ZH: "双语例句。", Source: "curated_cc0", Attribution: "Test fixture", License: "CC0-1.0",
	}
}

func liveInput(mode string, words []corpus.Word, examples []corpus.Example, quotes []corpus.Quote) Input {
	return Input{Mode: mode, Words: corpus.Slice(words), Examples: corpus.Slice(examples), Quotes: corpus.Slice(quotes)}
}

func livePublish(t *testing.T, w *sql.Conn, input Input) Summary {
	t.Helper()
	got, err := Publish(t.Context(), w, input)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func liveVerify(t *testing.T, conn *sql.Conn, summary Summary) {
	t.Helper()
	v, err := Verify(t.Context(), conn)
	if err != nil {
		t.Fatal(err)
	}
	if v.Status != "OK" || v.DatasetVersion != summary.Version ||
		v.WordCount != summary.WordCount || v.ExampleCount != summary.ExampleCount || v.QuoteCount != summary.QuoteCount {
		t.Errorf("Verify = %+v, want OK and published counts/version %+v", v, summary)
	}
}

func TestLiveIdempotentPublishAndLeastPrivilege(t *testing.T) {
	rw := liveWriter(t)
	lower := liveWord("polish")
	lower.CEFR, lower.CEFRSource = liveString("B1"), liveString("curated")
	lower.IPAUK, lower.IPAUS = liveString("/UK/"), liveString("/US/")
	update := corpus.Word{Word: "  polish  ", IPAUK: liveString("/test/"), CEFRSource: liveString("inferred")}
	example := liveExample("test:polish", "Please polish the clean silverware.")
	quote := liveQuote("Practice makes perfect.")
	input := liveInput("seed", []corpus.Word{liveWord("Polish"), lower, update}, []corpus.Example{example}, []corpus.Quote{quote})
	input.Fingerprint = liveString(strings.Repeat("a", 64))

	first := livePublish(t, rw, input)
	if want := (Summary{Version: 1, WordCount: 2, ExampleCount: 1, QuoteCount: 1}); first != want {
		t.Fatalf("first Publish = %+v, want %+v", first, want)
	}
	polishID := liveInt(t, rw, "SELECT id FROM words WHERE word = 'polish'")
	upperID := liveInt(t, rw, "SELECT id FROM words WHERE word = 'Polish'")
	if polishID == upperID {
		t.Fatal("case-distinct headwords share an ID")
	}
	exampleID := liveInt(t, rw, "SELECT id FROM examples WHERE source_key = ?", example.SourceKey)
	quoteID := liveInt(t, rw, "SELECT id FROM daily_quotes WHERE quote_hash = ?", normalize.SHA1Hex(quote.EN))
	liveWantInt(t, rw, 1, `SELECT COUNT(*) FROM words
		WHERE id=? AND ipa_uk='/test/' AND ipa_us='/US/' AND cefr='B1' AND cefr_source='curated'`, polishID)
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_example_map WHERE word_id=? AND example_id=?", polishID, exampleID)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM word_example_map WHERE word_id=?", upperID)

	liveExec(t, rw, "UPDATE dataset_meta SET updated_at='2026-01-01 00:00:00' WHERE id=1")
	skipped, unchanged, err := UnchangedDataset(t.Context(), rw, *input.Fingerprint)
	if err != nil || !unchanged || skipped != first {
		t.Fatalf("UnchangedDataset = (%+v, %v, %v), want (%+v, true, nil)", skipped, unchanged, err, first)
	}
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM dataset_meta WHERE id=1 AND updated_at='2026-01-01 00:00:00'")
	for _, leftover := range []string{"words_staging", "daily_quotes_old"} {
		liveExec(t, rw, "CREATE TABLE "+leftover+" (id INT)")
		if _, unchanged, err := UnchangedDataset(t.Context(), rw, *input.Fingerprint); err != nil || unchanged {
			t.Errorf("UnchangedDataset with %s = (%v, %v), want (false, nil)", leftover, unchanged, err)
		}
		liveExec(t, rw, "DROP TABLE "+leftover)
	}
	second := livePublish(t, rw, input)
	first.Version++
	if second != first {
		t.Fatalf("second Publish = %+v, want %+v", second, first)
	}
	liveWantInt(t, rw, polishID, "SELECT id FROM words WHERE word = 'polish'")
	liveWantInt(t, rw, upperID, "SELECT id FROM words WHERE word = 'Polish'")
	liveWantInt(t, rw, exampleID, "SELECT id FROM examples WHERE source_key = ?", example.SourceKey)
	liveWantInt(t, rw, quoteID, "SELECT id FROM daily_quotes WHERE quote_hash = ?", normalize.SHA1Hex(quote.EN))

	ro := liveConn(t, "RO", false)
	liveVerify(t, ro, second)
	liveInsertEdition(t, ro, "2038-01-01", upperID, quoteID)
	_, err = ro.ExecContext(t.Context(), "DELETE FROM words WHERE id=?", upperID)
	var privilegeErr *mysql.MySQLError
	if !errors.As(err, &privilegeErr) || privilegeErr.Number != 1142 {
		t.Fatalf("DELETE FROM words as the reader = %v, want command denied", err)
	}
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM daily_editions WHERE edition_date='2038-01-01'")
}

func TestLiveQuoteNaturalKeys(t *testing.T) {
	rw := liveWriter(t)
	words := []corpus.Word{liveWord("innumerable")}
	legacy := liveQuote("innumerable")
	first, second := legacy, legacy
	first.KeyZH, first.ZH = true, "数不胜数！"
	second.KeyZH, second.ZH = true, "不计其数"
	empty := liveQuote("No Chinese key")
	empty.KeyZH, empty.ZH = true, "， ☆ 。"
	quotes := []corpus.Quote{first, second, legacy, empty}
	if got := livePublish(t, rw, liveInput("seed", words, nil, quotes)); got.QuoteCount != 3 {
		t.Fatalf("seed Publish = %+v, want three quotes and no empty Chinese key", got)
	}

	const byHash = "SELECT id FROM daily_quotes WHERE quote_hash = ?"
	firstHash := normalize.SHA1Hex("zh\x00数不胜数")
	secondHash := normalize.SHA1Hex("zh\x00不计其数")
	legacyHash := normalize.SHA1Hex(legacy.EN)
	firstID := liveInt(t, rw, byHash, firstHash)
	secondID := liveInt(t, rw, byHash, secondHash)
	legacyID := liveInt(t, rw, byHash, legacyHash)
	if firstID == secondID || firstID == legacyID || secondID == legacyID {
		t.Fatalf("quotes with the same gloss share IDs: %d, %d, %d", firstID, secondID, legacyID)
	}

	first.ZH, first.EN, first.Source = "「数不胜数!」", "countless — too many to count", "cc_cedict"
	legacy.Source = "public_domain"
	// A full publish also checks that pruning uses the same keys as insertion.
	quotes = []corpus.Quote{first, second, legacy}
	if got := livePublish(t, rw, liveInput("full", words, nil, quotes)); got.QuoteCount != 3 {
		t.Fatalf("full Publish = %+v, want three quotes", got)
	}
	liveWantInt(t, rw, firstID, `SELECT id FROM daily_quotes
		WHERE quote_hash=? AND zh_quote=? AND en_quote=? AND char_len=? AND source=?`,
		firstHash, first.ZH, first.EN, len([]rune(first.EN)), first.Source)
	liveWantInt(t, rw, secondID, byHash, secondHash)
	liveWantInt(t, rw, legacyID, "SELECT id FROM daily_quotes WHERE quote_hash=? AND source=?", legacyHash, legacy.Source)

	// A Chinese-keyed quote missing from a full import is pruned by its key.
	if got := livePublish(t, rw, liveInput("full", words, nil, []corpus.Quote{first, legacy})); got.QuoteCount != 2 {
		t.Fatalf("full Publish without the second idiom = %+v, want two quotes", got)
	}
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM daily_quotes WHERE quote_hash=?", secondHash)
	liveWantInt(t, rw, firstID, byHash, firstHash)
}

// Compare display fields in Go, not under the table's case-insensitive collation.
func liveCheckQuote(t *testing.T, rw *sql.Conn, hash string, want corpus.Quote) int64 {
	t.Helper()
	var id int64
	var charLen int
	got := corpus.Quote{KeyZH: want.KeyZH}
	err := rw.QueryRowContext(t.Context(), `SELECT id, en_quote, zh_quote, author, category, char_len,
		source, attribution, license FROM daily_quotes WHERE quote_hash=?`, hash).Scan(
		&id, &got.EN, &got.ZH, &got.Author, &got.Category, &charLen, &got.Source, &got.Attribution, &got.License)
	if err != nil {
		t.Fatalf("read quote %q: %v", want.EN, err)
	}
	liveCommit(t, rw)
	if wantLen := len([]rune(want.EN)); got != want || charLen != wantLen {
		t.Errorf("quote %d = %+v (char_len=%d), want %+v (char_len=%d)", id, got, charLen, want, wantLen)
	}
	return id
}

func TestLiveIncrementalQuoteUpgrade(t *testing.T) {
	rw := liveWriter(t)
	// Original seed_corpus.json at 5f85bd6, before the category and attribution corrections.
	legacy := []corpus.Quote{
		{EN: "Fortune favors the prepared mind.", ZH: "机遇偏爱有准备的头脑。",
			Author: "Louis Pasteur", Category: "wisdom", Source: "wikiquote",
			Attribution: "Wikiquote (Louis Pasteur) · CC BY-SA 4.0", License: "CC-BY-SA-4.0"},
		{EN: "The limits of my language mean the limits of my world.", ZH: "我语言的界限，意味着我世界的界限。",
			Author: "Ludwig Wittgenstein", Category: "learning", Source: "wikiquote",
			Attribution: "Tractatus Logico-Philosophicus / Wikiquote · CC BY-SA 4.0", License: "CC-BY-SA-4.0"},
		{EN: "Simplicity is prerequisite for reliability.", ZH: "简洁是可靠的先决条件。",
			Author: "Edsger W. Dijkstra", Category: "science", Source: "wikiquote",
			Attribution: "Wikiquote (EWD498) · CC BY-SA 4.0", License: "CC-BY-SA-4.0"},
		{EN: "Well begun is half done.", ZH: "良好的开端是成功的一半。",
			Author: "Aristotle", Category: "proverb", Source: "tatoeba_proverb",
			Attribution: "Tatoeba Proverb Subset · CC0 1.0", License: "CC0-1.0"},
		{EN: "A drop of ink may make a million think.", ZH: "一滴墨水，可启迪百万人深思。",
			Author: "Lord Byron", Category: "literature", Source: "public_domain",
			Attribution: "Don Juan (1821, Public Domain) · CC0 1.0", License: "CC0-1.0"},
		{EN: "Still waters run deep.", ZH: "静水流深。",
			Author: "English Proverb", Category: "proverb", Source: "tatoeba_proverb",
			Attribution: "Tatoeba Proverb Subset · CC0 1.0", License: "CC0-1.0"},
		{EN: "Knowledge speaks, but wisdom listens.", ZH: "知识善于言辞，而智慧懂得倾听。",
			Author: "Jimi Hendrix", Category: "wisdom", Source: "wikiquote",
			Attribution: "Wikiquote · CC BY-SA 4.0", License: "CC-BY-SA-4.0"},
		{EN: "Little strokes fell great oaks.", ZH: "水滴石穿，绳锯木断。",
			Author: "Benjamin Franklin", Category: "proverb", Source: "public_domain",
			Attribution: "Poor Richard's Almanack (1750, Public Domain) · CC0 1.0", License: "CC0-1.0"},
		{EN: "What I cannot create, I do not understand.", ZH: "凡我不能亲手创造之物，我便尚未真正理解。",
			Author: "Richard P. Feynman", Category: "science", Source: "wikiquote",
			Attribution: "Wikiquote (Caltech Blackboard, 1988) · CC BY-SA 4.0", License: "CC-BY-SA-4.0"},
		{EN: "To have another language is to possess a second soul.", ZH: "掌握另一门语言，就如同拥有第二个灵魂。",
			Author: "Charlemagne", Category: "learning", Source: "wikiquote",
			Attribution: "Wikiquote · CC BY-SA 4.0", License: "CC-BY-SA-4.0"},
		{EN: "Smooth seas do not make skillful sailors.", ZH: "平静的海面练不出娴熟的水手。",
			Author: "Proverb", Category: "proverb", Source: "tatoeba_proverb",
			Attribution: "Tatoeba Proverb Subset · CC0 1.0", License: "CC0-1.0"},
		{EN: "We are what we repeatedly do. Excellence, then, is not an act, but a habit.", ZH: "我们重复做的事造就了我们。因此，卓越不是一次行为，而是一种习惯。",
			Author: "Will Durant", Category: "wisdom", Source: "wikiquote",
			Attribution: "The Story of Philosophy / Wikiquote · CC BY-SA 4.0", License: "CC-BY-SA-4.0"},
	}
	livePublish(t, rw, liveInput("seed", []corpus.Word{liveWord("fortune")}, nil, legacy))
	ids := make(map[string]int64)
	for _, q := range legacy {
		ids[q.EN] = liveCheckQuote(t, rw, normalize.SHA1Hex(q.EN), q)
	}
	const day = "2038-01-01"
	wordID := liveInt(t, rw, "SELECT id FROM words WHERE word='fortune'")
	firstID := ids[legacy[0].EN]
	liveInsertEdition(t, liveConn(t, "RO", false), day, wordID, firstID)

	upstream := []corpus.Quote{
		{EN: "steady care endures; patient effort lasts", ZH: "细水长流", KeyZH: true,
			Author: "Chinese Idiom", Category: corpus.CategoryIdiom, Source: "cc_cedict",
			Attribution: "CC-CEDICT (MDBG) · CC BY-SA 4.0", License: corpus.LicenseCCBYSA40},
		{EN: "A single hair feels the wind.", ZH: "细发知风", KeyZH: true,
			Author: "Chinese Proverb", Category: corpus.CategoryProverb, Source: "wiktionary",
			Attribution: "Wiktionary via kaikki.org · CC BY-SA 4.0", License: corpus.LicenseCCBYSA40},
	}
	input := Input{Mode: "incremental", Quotes: corpus.Concat(seed.Quotes(), corpus.Slice(upstream))}
	got := livePublish(t, rw, input)
	if want := int64(len(legacy) + len(upstream)); got.QuoteCount != want {
		t.Fatalf("incremental quote count = %d, want %d", got.QuoteCount, want)
	}
	for q, err := range seed.Quotes() {
		if err != nil {
			t.Fatal(err)
		}
		if id := liveCheckQuote(t, rw, normalize.SHA1Hex(q.EN), q); id != ids[q.EN] {
			t.Errorf("seed quote %q: ID = %d, want %d", q.EN, id, ids[q.EN])
		}
		delete(ids, q.EN)
	}
	if len(ids) != 0 {
		t.Errorf("legacy quotes missing from current seed: %v", ids)
	}
	liveWantInt(t, rw, firstID, "SELECT quote_id FROM daily_editions WHERE edition_date=?", day)
	for _, q := range upstream {
		liveCheckQuote(t, rw, normalize.SHA1Hex("zh\x00"+q.ZH), q)
	}
}

func TestLiveChineseQuoteUpsertRefreshesAllColumns(t *testing.T) {
	rw := liveWriter(t)
	original := corpus.Quote{
		EN: "Review the old and learn the new.", ZH: "温故而知新。", KeyZH: true,
		Author: "Confucius", Category: corpus.CategoryQuote, Source: "classics",
		Attribution: "Analects 2.11 · test fixture", License: corpus.LicenseMIT,
	}
	livePublish(t, rw, liveInput("seed", []corpus.Word{liveWord("review")}, nil, []corpus.Quote{original}))
	hash := normalize.SHA1Hex("zh\x00温故而知新")
	id := liveCheckQuote(t, rw, hash, original)
	updated := corpus.Quote{
		EN: "to gain fresh insights by reviewing the past", ZH: "温故而知新", KeyZH: true,
		Author: "Chinese Idiom", Category: corpus.CategoryIdiom, Source: "cc_cedict",
		Attribution: "CC-CEDICT (MDBG) · CC BY-SA 4.0", License: corpus.LicenseCCBYSA40,
	}
	got := livePublish(t, rw, liveInput("incremental", nil, nil, []corpus.Quote{updated}))
	if got.QuoteCount != 1 {
		t.Fatalf("incremental quote count = %d, want 1", got.QuoteCount)
	}
	if newID := liveCheckQuote(t, rw, hash, updated); newID != id {
		t.Errorf("updated quote ID = %d, want %d", newID, id)
	}
}

func TestLiveStagingPreservesAutoIncrement(t *testing.T) {
	rw := liveWriter(t)
	keep := liveWord("keep")
	quote := liveQuote("Practice makes perfect.")
	first := livePublish(t, rw, liveInput("seed", []corpus.Word{keep}, nil, []corpus.Quote{quote}))
	keepID := liveInt(t, rw, "SELECT id FROM words WHERE word='keep'")
	liveExec(t, rw, "ALTER TABLE words AUTO_INCREMENT=150")
	liveExec(t, rw, "ALTER TABLE word_senses AUTO_INCREMENT=250")
	second := livePublish(t, rw, liveInput("incremental", []corpus.Word{liveWord("continue")}, nil, nil))
	if second.WordCount != first.WordCount+1 || second.Version != first.Version+1 {
		t.Fatalf("first and second snapshots = %+v, %+v; want one added word and a version bump", first, second)
	}
	liveWantInt(t, rw, keepID, "SELECT id FROM words WHERE word='keep'")
	liveWantInt(t, rw, 150, "SELECT id FROM words WHERE word='continue'")
	liveWantInt(t, rw, 250, "SELECT id FROM word_senses WHERE word_id=150")
}

func TestLiveAlignmentBatchExceedsPreparedPlaceholderLimit(t *testing.T) {
	rw := liveWriter(t)
	var words []corpus.Word
	var tokens []string
	for c := 'a'; c <= 'x'; c++ {
		word := "test" + string(c)
		tokens = append(tokens, word)
		words = append(words, liveWord(word))
	}
	sentence := strings.Join(tokens, " ") + "."
	examples := make([]corpus.Example, 1000)
	for i := range examples {
		examples[i] = liveExample("test:batch:"+strconv.Itoa(i), sentence)
	}
	// 24,000 links at three placeholders per link exceed 65,535.
	summary := livePublish(t, rw, liveInput("seed", words, examples, []corpus.Quote{liveQuote("Practice makes perfect.")}))
	liveWantInt(t, rw, 24_000, "SELECT COUNT(*) FROM word_example_map")
	liveVerify(t, rw, summary)
}

func TestLiveLockHeld(t *testing.T) {
	rw := liveWriter(t)
	other := liveConn(t, "RW", false)
	release, err := Lock(t.Context(), other, 0)
	if release != nil {
		t.Cleanup(func() {
			if err := release(); err != nil {
				t.Error(err)
			}
		})
	}
	if !errors.Is(err, ErrLocked) {
		t.Fatalf("second connection Lock = %v, want ErrLocked", err)
	}
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM dataset_meta")
}

func liveInsertEdition(t *testing.T, conn *sql.Conn, day string, wordID, quoteID int64) {
	t.Helper()
	liveExec(t, conn, `INSERT INTO daily_editions (edition_date, word_id, quote_id, server_tz)
		VALUES (?, ?, ?, 'UTC')`, day, wordID, quoteID)
}

func TestLiveFullAlignmentUsesSurvivingWords(t *testing.T) {
	rw := liveWriter(t)
	quote := liveQuote("Practice makes perfect.")
	example := liveExample("test:orbit", "The moons orbit planets alongside other stars.")
	history := liveWord("planet")
	retired := liveWord("orbit")
	retired.Exchange = normalize.Exchange{{Key: "s", Value: "moons"}}
	orbit := liveWord("Orbit")
	orbit.Collins = 1 // It needs an example link to qualify.
	words := []corpus.Word{retired, orbit, liveWord("moon"), history, liveWord("planets")}
	livePublish(t, rw, liveInput("seed", words, []corpus.Example{example}, []corpus.Quote{quote}))
	quoteID := liveInt(t, rw, "SELECT id FROM daily_quotes")
	historyID := liveInt(t, rw, "SELECT id FROM words WHERE word='planet'")
	liveInsertEdition(t, liveConn(t, "RO", false), "2038-01-02", historyID, quoteID)

	input := liveInput("full", words[1:3], []corpus.Example{example}, []corpus.Quote{quote})
	input.LemmaLookup = map[string]string{"moons": "moon"}
	full := livePublish(t, rw, input)
	liveWantInt(t, rw, 3, "SELECT COUNT(*) FROM words")
	liveWantInt(t, rw, 3, "SELECT COUNT(*) FROM word_example_map")
	liveWantInt(t, rw, 1, "SELECT is_daily_eligible FROM words WHERE word='Orbit'")
	for _, word := range []string{"Orbit", "moon", "planet"} {
		liveWantInt(t, rw, 1, `SELECT COUNT(*) FROM word_example_map m
			JOIN words w ON w.id=m.word_id JOIN examples e ON e.id=m.example_id
			WHERE w.word=? AND e.source_key=?`, word, example.SourceKey)
	}
	liveVerify(t, rw, full)
}

func TestLiveFullAlignmentRejectsNewEditionWord(t *testing.T) {
	rw := liveWriter(t)
	ro := liveConn(t, "RO", false)
	words := []corpus.Word{liveWord("orbit"), liveWord("Orbit")}
	examples := []corpus.Example{liveExample("test:orbit", "The moons orbit planets alongside other stars.")}
	quotes := []corpus.Quote{liveQuote("Practice makes perfect.")}
	prior := livePublish(t, rw, liveInput("seed", words, examples, quotes))
	lower := liveInt(t, rw, "SELECT id FROM words WHERE word='orbit'")
	upper := liveInt(t, rw, "SELECT id FROM words WHERE word='Orbit'")
	quote := liveInt(t, rw, "SELECT id FROM daily_quotes")

	// The quote stream runs after example alignment and before pruning.
	full := func(day string, id int64) Input {
		input := liveInput("full", words[1:], examples, nil)
		input.Quotes = func(yield func(corpus.Quote, error) bool) {
			liveInsertEdition(t, ro, day, id, quote)
			yield(quotes[0], nil)
		}
		return input
	}
	_, err := Publish(t.Context(), rw, full("2038-01-02", lower))
	if err == nil || !strings.Contains(err.Error(), "after example alignment") {
		t.Fatalf("Publish = %v, want retry after newly protected lowercase word", err)
	}
	liveVerify(t, rw, prior)
	liveWantInt(t, rw, lower, "SELECT word_id FROM word_example_map")

	// On retry the lowercase word is protected. Another edition referencing
	// an already aligned word must not prevent publication.
	summary := livePublish(t, rw, full("2038-01-03", upper))
	liveVerify(t, rw, summary)
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_example_map WHERE word_id=?", lower)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM word_example_map WHERE word_id=?", upper)
}

func TestLiveFullAlignmentSerializesEditionInsertAtRename(t *testing.T) {
	rw := liveWriter(t)
	words := []corpus.Word{liveWord("orbit"), liveWord("Orbit")}
	examples := []corpus.Example{liveExample("test:orbit", "The moons orbit planets alongside other stars.")}
	quotes := []corpus.Quote{liveQuote("Practice makes perfect.")}
	livePublish(t, rw, liveInput("seed", words, examples, quotes))
	lower := liveInt(t, rw, "SELECT id FROM words WHERE word='orbit'")
	upper := liveInt(t, rw, "SELECT id FROM words WHERE word='Orbit'")
	quote := liveInt(t, rw, "SELECT id FROM daily_quotes")
	stale := sampler.NewSnapshot(1, 1, 1, 1, "",
		[]sampler.WordEntry{{ID: uint32(lower), DailyEligible: true}}, []sampler.QuoteEntry{{ID: uint32(quote)}})

	settings := liveSettings(t, "RO")
	cfg := mysql.NewConfig()
	cfg.Net, cfg.Addr = "tcp", net.JoinHostPort(settings.Host, strconv.Itoa(settings.Port))
	cfg.User, cfg.Passwd, cfg.DBName, cfg.ParseTime = settings.User, settings.Password, settings.Name, true
	api, err := store.NewConfiguredMySQL(cfg, 1, 1, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = api.Close() }()
	observer := liveConn(t, "RO", false)
	const day = "2038-01-03"
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	// Pin a live table until RENAME is waiting. Other reads can still proceed.
	reader := liveConn(t, "RO", false)
	tx, err := reader.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, "SELECT 1 FROM words LIMIT 1"); err != nil {
		t.Fatal(err)
	}
	var summary Summary
	published := make(chan error, 1)
	go func() {
		var err error
		summary, err = Publish(ctx, rw, liveInput("full", words[1:], examples, quotes))
		published <- err
	}()
	// Wait on observable server state, not elapsed time or application logs.
	waitFor := func(conn *sql.Conn, query string) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for liveInt(t, conn, query) == 0 {
			if time.Now().After(deadline) {
				t.Fatalf("database never reached expected state: %s", query)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	writerObserver := liveConn(t, "RW", false)
	waitFor(writerObserver, `SELECT COUNT(*) FROM information_schema.PROCESSLIST
		WHERE DB=DATABASE() AND STATE='Waiting for table metadata lock' AND INFO LIKE 'RENAME TABLE %'`)
	done := make(chan error, 1)
	go func() {
		_, err := api.ResolveDailyEdition(ctx, day, day, "UTC", "salt", stale, true)
		done <- err
	}()
	waitFor(observer, `SELECT COUNT(*) FROM information_schema.PROCESSLIST
		WHERE DB=DATABASE() AND ID<>CONNECTION_ID()
		AND (STATE='User lock' OR INFO LIKE 'SELECT GET_LOCK(%')`)
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err := <-published; err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	liveWantInt(t, rw, upper, "SELECT word_id FROM daily_editions WHERE edition_date=?", day)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM words WHERE id=?", lower)
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_example_map WHERE word_id=?", upper)
	liveVerify(t, rw, summary)
}

func TestLiveFullRejectsLosingAllLinksToPrunedWords(t *testing.T) {
	rw := liveWriter(t)
	words := []corpus.Word{liveWord("retire"), liveWord("keep"), liveWord("stay")}
	examples := []corpus.Example{liveExample("test:retire", "Please retire the old plan.")}
	quotes := []corpus.Quote{liveQuote("Practice makes perfect.")}
	prior := livePublish(t, rw, liveInput("seed", words, examples, quotes))

	_, err := Publish(t.Context(), rw, liveInput("full", words[1:], examples, quotes))
	if err == nil || !strings.Contains(err.Error(), "a full import cannot empty word_example_map_staging") {
		t.Fatalf("Publish = %v, want empty alignment guard", err)
	}
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_example_map")
	liveVerify(t, rw, prior)
}

func TestLiveFullPrunePreservesEditionReferences(t *testing.T) {
	rw := liveWriter(t)
	history := liveQuote("History remembers.")
	keep := liveQuote("Practice makes perfect.")
	retired := liveQuote("An obsolete quote.")
	examples := []corpus.Example{
		liveExample("test:keep", "Please keep the good examples."),
		liveExample("test:retired", "Please retire the old examples."),
	}
	livePublish(t, rw, liveInput("seed", []corpus.Word{liveWord("history"), liveWord("keep"), liveWord("retire")}, examples,
		[]corpus.Quote{history, keep, retired}))
	historyID := liveInt(t, rw, "SELECT id FROM words WHERE word='history'")
	retireID := liveInt(t, rw, "SELECT id FROM words WHERE word='retire'")
	retiredExample := liveInt(t, rw, "SELECT id FROM examples WHERE source_key='test:retired'")
	historyQuote := liveInt(t, rw, "SELECT id FROM daily_quotes WHERE quote_hash=?", normalize.SHA1Hex(history.EN))
	ro := liveConn(t, "RO", false)
	liveInsertEdition(t, ro, "2038-01-02", historyID, historyQuote)

	full := livePublish(t, rw, liveInput("full", []corpus.Word{liveWord("keep")}, examples[:1], []corpus.Quote{keep}))
	if want := (Summary{Version: 2, WordCount: 2, ExampleCount: 1, QuoteCount: 2}); full != want {
		t.Fatalf("full Publish = %+v, want %+v", full, want)
	}
	liveWantInt(t, rw, historyID, "SELECT id FROM words WHERE word='history'")
	liveWantInt(t, rw, historyQuote, "SELECT id FROM daily_quotes WHERE quote_hash=?", normalize.SHA1Hex(history.EN))
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_senses WHERE word_id=?", historyID)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM words WHERE id=?", retireID)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM word_senses WHERE word_id=?", retireID)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM examples WHERE id=?", retiredExample)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM word_example_map WHERE word_id=? OR example_id=?", retireID, retiredExample)
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM daily_quotes WHERE quote_hash=?", normalize.SHA1Hex(retired.EN))
	liveVerify(t, rw, full)
}

func TestLiveFullPruneGuards(t *testing.T) {
	rw := liveWriter(t)
	keep, retire := liveWord("keep"), liveWord("retire")
	example := liveExample("test:keep", "Please keep the good examples.")
	other := liveExample("test:retired", "Please retire the old examples.")
	quote := liveQuote("Practice makes perfect.")
	prior := livePublish(t, rw, liveInput("seed", []corpus.Word{keep, retire}, []corpus.Example{example, other}, []corpus.Quote{quote}))
	unlinked := example
	unlinked.EN = "An unrelated sentence with enough words."
	for _, tc := range []struct {
		name     string
		words    []corpus.Word
		examples []corpus.Example
		want     string
	}{
		{"words", nil, []corpus.Example{example}, "a full import must write at least one word and one quote"},
		{"examples", []corpus.Word{keep}, nil, "a full import cannot remove every example"},
		{"senses", []corpus.Word{{Word: "newword"}}, []corpus.Example{example}, "a full import cannot empty word_senses_staging"},
		{"alignments", []corpus.Word{keep}, []corpus.Example{unlinked}, "a full import cannot empty word_example_map_staging"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := liveInput("full", tc.words, tc.examples, []corpus.Quote{quote})
			input.AllowShrink = true // Exercise the hard guards independently.
			_, err := Publish(t.Context(), rw, input)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("Publish = %v, want %q", err, tc.want)
			}
			liveVerify(t, rw, prior)
		})
	}
}

// Prepare the exact state at the end of a full prune. The late word and quote
// still exist in the live snapshot, but their IDs (and senses) are absent
// from staging. This isolates the race window without timing or server hooks.
func livePrunedStaging(t *testing.T, rw *sql.Conn) (Input, int64, int64) {
	t.Helper()
	keep, late := liveQuote("Practice makes perfect."), liveQuote("The last-minute quote.")
	example := liveExample("test:keep", "Please keep the good examples.")
	input := liveInput("seed", []corpus.Word{liveWord("keep")}, []corpus.Example{example}, []corpus.Quote{keep})
	livePublish(t, rw, liveInput("seed", []corpus.Word{liveWord("keep"), liveWord("lateword")},
		[]corpus.Example{example}, []corpus.Quote{keep, late}))
	lateWord := liveInt(t, rw, "SELECT id FROM words WHERE word='lateword'")
	lateQuote := liveInt(t, rw, "SELECT id FROM daily_quotes WHERE quote_hash=?", normalize.SHA1Hex(late.EN))
	for _, table := range []string{"words", "word_senses", "examples", "word_example_map", "daily_quotes"} {
		liveExec(t, rw, "CREATE TABLE "+table+"_staging LIKE "+table)
		liveExec(t, rw, "INSERT INTO "+table+"_staging SELECT * FROM "+table)
	}
	liveExec(t, rw, "DELETE FROM words_staging WHERE id=?", lateWord)
	liveExec(t, rw, "DELETE FROM word_senses_staging WHERE word_id=?", lateWord)
	liveExec(t, rw, "DELETE FROM daily_quotes_staging WHERE id=?", lateQuote)
	return input, lateWord, lateQuote
}

func TestLiveLateEditionRestoredAtSwap(t *testing.T) {
	rw := liveWriter(t)
	_, wordID, quoteID := livePrunedStaging(t, rw)
	ro := liveConn(t, "RO", false)
	liveInsertEdition(t, ro, "2038-01-03", wordID, quoteID)

	got, err := atomicPublish(t.Context(), rw, "mode:full", nil, writtenKeys{}, time.Now())
	if want := (Summary{Version: 2, WordCount: 2, ExampleCount: 1, QuoteCount: 2}); err != nil || got != want {
		t.Fatalf("atomicPublish = (%+v, %v), want (%+v, nil)", got, err, want)
	}
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_senses WHERE word_id=?", wordID)
	liveVerify(t, rw, got)
}

func TestLiveRecoverHalfFinishedSwap(t *testing.T) {
	rw := liveWriter(t)
	_, wordID, quoteID := livePrunedStaging(t, rw)
	ro := liveConn(t, "RO", false)
	liveInsertEdition(t, ro, "2038-01-04", wordID, quoteID)

	// Deliberately stop at the DDL boundary before the repair or version write.
	liveExec(t, rw, `RENAME TABLE words TO words_old, words_staging TO words,
		word_senses TO word_senses_old, word_senses_staging TO word_senses,
		examples TO examples_old, examples_staging TO examples,
		word_example_map TO word_example_map_old, word_example_map_staging TO word_example_map,
		daily_quotes TO daily_quotes_old, daily_quotes_staging TO daily_quotes`)
	liveWantInt(t, rw, 1, "SELECT version FROM dataset_meta WHERE id=1")
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM words WHERE id=?", wordID)
	// Force a count difference independent of the missing edition references.
	liveExec(t, rw, "UPDATE dataset_meta SET word_count=99, example_count=99, quote_count=99, etl_fingerprint=?", strings.Repeat("a", 64))

	if err := RecoverSwap(t.Context(), rw); err != nil {
		t.Fatal(err)
	}
	meta, err := DatasetMeta(t.Context(), rw)
	if want := (Summary{Version: 2, WordCount: 2, ExampleCount: 1, QuoteCount: 2}); err != nil || meta.Summary != want || meta.Fingerprint != nil {
		t.Fatalf("recovery metadata = %+v, %v; want %+v and no fingerprint", meta, err, want)
	}
	if err := RecoverSwap(t.Context(), rw); err != nil {
		t.Fatal(err)
	}
	liveWantInt(t, rw, 2, "SELECT version FROM dataset_meta")
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_senses WHERE word_id=?", wordID)
	liveVerify(t, rw, meta.Summary)
}

func TestLiveRecoverPartialOldTables(t *testing.T) {
	for _, missing := range []string{"daily_quotes", "word_senses", "words"} {
		t.Run(missing, func(t *testing.T) {
			rw := liveWriter(t)
			_, wordID, quoteID := livePrunedStaging(t, rw)
			liveInsertEdition(t, liveConn(t, "RO", false), "2038-01-04", wordID, quoteID)
			liveExec(t, rw, renameTables())
			liveExec(t, rw, "ALTER TABLE words_old ADD COLUMN legacy_rank INT NOT NULL DEFAULT 0 AFTER word")
			liveExec(t, rw, "RENAME TABLE "+missing+"_old TO "+missing+"_staging")
			err := RecoverSwap(t.Context(), rw)
			if err == nil || !strings.Contains(err.Error(), "daily_editions has a missing word or quote on 2038-01-04") {
				t.Fatalf("RecoverSwap = %v, want unresolved edition", err)
			}
			liveWantInt(t, rw, 1, "SELECT version FROM dataset_meta")
			liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM words WHERE id=?", wordID)
			liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM word_senses WHERE word_id=?", wordID)
			liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM daily_quotes WHERE id=?", quoteID)
			liveWantInt(t, rw, 4, `SELECT COUNT(*) FROM information_schema.TABLES
				WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN
				('words_old','word_senses_old','examples_old','word_example_map_old','daily_quotes_old')`)

			// Retry with the missing source restored and an unrelated backup absent.
			liveExec(t, rw, "RENAME TABLE "+missing+"_staging TO "+missing+"_old")
			liveExec(t, rw, "DROP TABLE examples_old")
			if err := RecoverSwap(t.Context(), rw); err != nil {
				t.Fatal(err)
			}
			liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_senses WHERE word_id=?", wordID)
			liveVerify(t, rw, Summary{Version: 2, WordCount: 2, ExampleCount: 1, QuoteCount: 2})
		})
	}
}

func TestLivePublishCancellationCleansStaging(t *testing.T) {
	rw, unlock := liveLockedWriter(t)
	input := liveInput("seed", []corpus.Word{liveWord("keep")}, nil, []corpus.Quote{liveQuote("Practice makes perfect.")})
	prior := livePublish(t, rw, input)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	nextBatch := false
	input.Words = func(yield func(corpus.Word, error) bool) {
		word := liveWord("canceledword")
		for range 1000 {
			if !yield(word, nil) {
				return
			}
		}
		cancel()
		nextBatch = yield(word, nil)
	}
	if _, err := Publish(ctx, rw, input); !errors.Is(err, context.Canceled) {
		t.Fatalf("Publish with canceled context = %v, want context.Canceled", err)
	}
	if nextBatch {
		t.Error("Publish accepted a new word after cancellation")
	}
	unlock()
	other := liveConn(t, "RW", false)
	release, err := Lock(t.Context(), other, 0)
	if err != nil {
		t.Fatalf("Lock after canceled run = %v, want lock released", err)
	}
	t.Cleanup(func() {
		if err := release(); err != nil {
			t.Error(err)
		}
	})
	liveWantInt(t, other, 0, "SELECT COUNT(*) FROM words WHERE word='canceledword'")
	liveVerify(t, other, prior) // Includes leftover staging and old table checks.
}

func TestLivePostRenameFailureRetainsRecoveryTables(t *testing.T) {
	rw := liveWriter(t)
	input := liveInput("seed", []corpus.Word{liveWord("keep")}, nil, []corpus.Quote{liveQuote("Practice makes perfect.")})
	livePublish(t, rw, input)
	liveExec(t, rw, "DROP TABLE dataset_meta")

	_, err := Publish(t.Context(), rw, input)
	var mysqlErr *mysql.MySQLError
	if !errors.As(err, &mysqlErr) || mysqlErr.Number != 1146 {
		t.Fatalf("publish with missing dataset_meta = %v; want table-not-found after RENAME", err)
	}
	liveWantInt(t, rw, 5, `SELECT COUNT(*) FROM information_schema.TABLES
		WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN
		('words_old','word_senses_old','examples_old','word_example_map_old','daily_quotes_old')`)
	liveWantInt(t, rw, 0, `SELECT COUNT(*) FROM information_schema.TABLES
		WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN
		('words_staging','word_senses_staging','examples_staging','word_example_map_staging','daily_quotes_staging')`)

	if err := Migrate(t.Context(), rw, true); err != nil {
		t.Fatal(err)
	}
	meta, err := DatasetMeta(t.Context(), rw)
	if err != nil || meta != (Meta{}) {
		t.Fatalf("DatasetMeta after recreating empty table = (%+v, %v); want zero values", meta, err)
	}
	input.SourceTag, input.Fingerprint = "test:recovered", liveString(strings.Repeat("b", 64))
	summary := livePublish(t, rw, input)
	meta, err = DatasetMeta(t.Context(), rw)
	if err != nil || meta.Summary != summary || meta.SourceTag == nil || *meta.SourceTag != input.SourceTag ||
		meta.Fingerprint == nil || *meta.Fingerprint != *input.Fingerprint {
		t.Fatalf("DatasetMeta after recovery = (%+v, %v); want published version, counts, source and fingerprint", meta, err)
	}
	liveVerify(t, rw, summary)
}

func TestLiveMigrationPreflightAndUpgrades(t *testing.T) {
	rw := liveWriter(t)
	input := liveInput("seed", []corpus.Word{liveWord("keep")}, nil, []corpus.Quote{liveQuote("Practice makes perfect.")})
	prior := livePublish(t, rw, input)
	for _, ddl := range []string{
		"ALTER TABLE words MODIFY COLUMN word VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL",
		"ALTER TABLE words DROP COLUMN cefr_source, ADD COLUMN rand_key DOUBLE NOT NULL DEFAULT 0, ADD COLUMN bnc_rank INT UNSIGNED NOT NULL DEFAULT 0, ADD COLUMN frq_rank INT UNSIGNED NOT NULL DEFAULT 0, ADD INDEX idx_cefr_rand (cefr, rand_key)",
		"ALTER TABLE word_senses ADD COLUMN synset_id VARCHAR(32) AFTER en_def",
		"ALTER TABLE dataset_meta DROP COLUMN etl_fingerprint",
		"CREATE TABLE words_old LIKE words",
		"CREATE TABLE word_senses_old LIKE word_senses",
		"CREATE TABLE word_random_buckets_old (id INT)",
	} {
		liveExec(t, rw, ddl)
	}
	err := Migrate(t.Context(), rw, false)
	if err == nil {
		t.Fatal("expected a pending migration error with initSchema=false")
	}
	for _, want := range []string{
		"words.word uses collation 'utf8mb4_unicode_ci'",
		"sql/migrations/001_case_sensitive_headwords.sql from the release archive",
		"/usr/local/share/open-daily-english/sql/migrations/001_case_sensitive_headwords.sql in the API image",
		"ode-etl --migrate-only with etl.init_schema=true",
	} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("Migrate error = %v; missing %q", err, want)
		}
	}
	if err := Migrate(t.Context(), rw, true); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(t.Context(), rw, false); err != nil {
		t.Fatalf("fully migrated database still reports pending migrations: %v", err)
	}
	liveWantInt(t, rw, 2, `SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
		AND TABLE_NAME IN ('words', 'words_old') AND COLUMN_NAME='cefr_source'`)
	liveWantInt(t, rw, 0, `SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
		AND TABLE_NAME IN ('word_senses', 'word_senses_old') AND COLUMN_NAME='synset_id'`)
	liveWantInt(t, rw, prior.Version, "SELECT version FROM dataset_meta WHERE id=1 AND etl_fingerprint IS NULL")
}

func TestLiveVerifyRejectsBrokenInvariants(t *testing.T) {
	rw := liveWriter(t)
	check := func(want string) {
		t.Helper()
		if _, err := Verify(t.Context(), rw); err == nil || err.Error() != want {
			t.Errorf("Verify error = %v, want %q", err, want)
		}
	}
	check("dataset_meta row missing or version < 1")
	input := liveInput("seed", []corpus.Word{liveWord("keep")}, []corpus.Example{liveExample("test:keep", "Please keep the good examples.")},
		[]corpus.Quote{liveQuote("Practice makes perfect.")})
	livePublish(t, rw, input)
	for _, tc := range []struct {
		breakSQL, repairSQL, want string
	}{
		{
			"UPDATE examples SET attribution=''", "UPDATE examples SET attribution='Test fixture'",
			"examples contains rows missing attribution/license",
		},
		{
			"UPDATE daily_quotes SET license=''", "UPDATE daily_quotes SET license='CC0-1.0'",
			"daily_quotes contains rows missing attribution/license",
		},
		{
			"UPDATE words SET is_daily_eligible=0", "UPDATE words SET is_daily_eligible=1",
			"no daily-eligible word",
		},
		{
			"INSERT INTO daily_editions (edition_date, word_id, quote_id, server_tz) VALUES ('2038-01-05', 99999, 99999, 'UTC')",
			"DELETE FROM daily_editions WHERE edition_date='2038-01-05'",
			"daily_editions has a missing word or quote on 2038-01-05",
		},
		{
			"CREATE TABLE word_random_buckets_staging (id INT)", "DROP TABLE word_random_buckets_staging",
			"leftover corpus swap table: word_random_buckets_staging",
		},
	} {
		liveExec(t, rw, tc.breakSQL)
		check(tc.want)
		liveExec(t, rw, tc.repairSQL)
	}
	liveExec(t, rw, "DELETE FROM daily_quotes")
	check("daily_quotes is empty")
	liveExec(t, rw, "DELETE FROM words")
	check("words is empty")
}

func TestLiveFullShrinkGuard(t *testing.T) {
	rw := liveWriter(t)
	words := []corpus.Word{liveWord("keep"), liveWord("retire"), liveWord("obsolete")}
	examples := []corpus.Example{
		liveExample("test:keep", "Please keep the good examples."),
		liveExample("test:retired", "Please retire the old examples."),
		liveExample("test:obsolete", "Please discard all obsolete examples."),
	}
	quotes := []corpus.Quote{liveQuote("Practice makes perfect."), liveQuote("An old quote."), liveQuote("An obsolete quote.")}
	prior := livePublish(t, rw, liveInput("seed", words, examples, quotes))
	for _, tc := range []struct {
		words    []corpus.Word
		examples []corpus.Example
		quotes   []corpus.Quote
		want     string
	}{
		{words[:1], examples, quotes, "prune 2 of 3 live words"},
		{words, examples[:1], quotes, "prune 2 of 3 live examples"},
		{words, examples, quotes[:1], "prune 2 of 3 live quotes"},
	} {
		_, err := Publish(t.Context(), rw, liveInput("full", tc.words, tc.examples, tc.quotes))
		if err == nil || !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), "--allow-shrink") {
			t.Fatalf("Publish = %v; want %q and override guidance", err, tc.want)
		}
		liveVerify(t, rw, prior)
	}
	input := liveInput("full", words[:1], examples[:1], quotes[:1])
	input.AllowShrink = true
	got := livePublish(t, rw, input)
	if want := (Summary{Version: 2, WordCount: 1, ExampleCount: 1, QuoteCount: 1}); got != want {
		t.Fatalf("Publish with AllowShrink = %+v; want %+v", got, want)
	}
}

// With no examples live or written, the guard must still check the other tables.
func TestLiveFullShrinkGuardWithoutExamples(t *testing.T) {
	rw := liveWriter(t)
	words := []corpus.Word{liveWord("keep"), liveWord("retire"), liveWord("obsolete")}
	quotes := []corpus.Quote{liveQuote("Practice makes perfect."), liveQuote("An old quote."), liveQuote("An obsolete quote.")}
	prior := livePublish(t, rw, liveInput("seed", words, nil, quotes))
	for _, tc := range []struct {
		words  []corpus.Word
		quotes []corpus.Quote
		want   string
	}{
		{words[:1], quotes, "prune 2 of 3 live words"},
		{words, quotes[:1], "prune 2 of 3 live quotes"},
	} {
		_, err := Publish(t.Context(), rw, liveInput("full", tc.words, nil, tc.quotes))
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("Publish = %v; want %q", err, tc.want)
		}
		liveVerify(t, rw, prior)
	}
}

func TestLiveFullRebuildsSenses(t *testing.T) {
	rw := liveWriter(t)
	keep, history := liveWord("keep"), liveWord("history")
	keep.Senses = append(keep.Senses, normalize.Sense{POS: "v", EN: liveString("stale gloss"), Source: "kaikki"})
	quotes := []corpus.Quote{liveQuote("Practice makes perfect.")}
	livePublish(t, rw, liveInput("seed", []corpus.Word{keep, history}, nil, quotes))
	historyID := liveInt(t, rw, "SELECT id FROM words WHERE word='history'")
	senseID := liveInt(t, rw, "SELECT id FROM word_senses WHERE word_id=?", historyID)
	quoteID := liveInt(t, rw, "SELECT id FROM daily_quotes")
	liveInsertEdition(t, liveConn(t, "RO", false), "2038-01-02", historyID, quoteID)
	keep.Senses = keep.Senses[:1]
	livePublish(t, rw, liveInput("incremental", []corpus.Word{keep}, nil, quotes))
	liveWantInt(t, rw, 1, "SELECT COUNT(*) FROM word_senses WHERE source='kaikki'")
	liveExec(t, rw, "ALTER TABLE word_senses AUTO_INCREMENT=250")
	full := livePublish(t, rw, liveInput("full", []corpus.Word{keep}, nil, quotes))
	liveWantInt(t, rw, 0, "SELECT COUNT(*) FROM word_senses WHERE source='kaikki'")
	liveWantInt(t, rw, 250, "SELECT s.id FROM word_senses s JOIN words w ON w.id=s.word_id WHERE w.word='keep'")
	liveWantInt(t, rw, senseID, "SELECT id FROM word_senses WHERE word_id=?", historyID)
	liveVerify(t, rw, full)
}

func TestLiveExampleUpsertRefreshesAllColumns(t *testing.T) {
	rw := liveWriter(t)
	example := liveExample("test:keep", "Please keep the good examples.")
	example.RefID, example.AudioURL = liveString("old-ref"), liveString("https://example.com/old")
	livePublish(t, rw, liveInput("seed", []corpus.Word{liveWord("keep")}, []corpus.Example{example},
		[]corpus.Quote{liveQuote("Practice makes perfect.")}))
	id := liveInt(t, rw, "SELECT id FROM examples WHERE source_key=?", example.SourceKey)
	example.EN, example.ZH = "Keep this much longer example for today.", "新译文"
	example.Source, example.Attribution, example.License = "new-source", "New attribution", "New license"
	example.RefID, example.AudioURL = liveString("new-ref"), liveString("https://example.com/new")
	publishExample := func() {
		t.Helper()
		livePublish(t, rw, liveInput("incremental", nil, []corpus.Example{example}, nil))
		liveWantInt(t, rw, 1, `SELECT COUNT(*) FROM examples WHERE id=? AND source_key=?
			AND en_text=? AND zh_text=? AND word_count=7 AND source=? AND source_ref_id <=> ?
			AND attribution=? AND license=? AND audio_url <=> ?`,
			id, example.SourceKey, example.EN, example.ZH, example.Source, example.RefID, example.Attribution, example.License, example.AudioURL)
	}
	publishExample()
	example.RefID, example.AudioURL = nil, nil
	publishExample()
}

// BenchmarkLoadAlignment200K uses the same disposable database as the live suite.
func BenchmarkLoadAlignment200K(b *testing.B) {
	conn := liveConn(b, "RW", true)
	liveExec(b, conn, `CREATE TABLE words_staging (
		id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
		word VARCHAR(128) NOT NULL, exchange_json JSON
	)`)
	const digits = "(SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)"
	liveExec(b, conn, "INSERT INTO words_staging (word) SELECT CONCAT('word', f.n, e.n, d.n, c.n, b.n, a.n) FROM "+
		digits+" a CROSS JOIN "+digits+" b CROSS JOIN "+digits+" c CROSS JOIN "+digits+" d CROSS JOIN "+digits+
		" e CROSS JOIN (SELECT 0 n UNION ALL SELECT 1) f")
	lemmas := make(map[string]string, 100_000)
	for i := range 100_000 {
		lemmas["form"+strconv.Itoa(i)] = "word"
	}
	b.ReportAllocs()
	for b.Loop() {
		got, err := loadAlignment(b.Context(), conn, lemmas, writtenKeys{})
		if err != nil || len(got.ids) != 200_000 {
			b.Fatalf("loadAlignment returned %d headwords: %v", len(got.ids), err)
		}
	}
}

func TestLivePruneObservesCancellationBeforeDelete(t *testing.T) {
	rw := liveWriter(t)
	liveExec(t, rw, "CREATE TABLE words_staging LIKE words")
	liveExec(t, rw, `INSERT INTO words_staging (id, word, sw, word_len) VALUES
		(1, 'one', 'one', 3), (2, 'two', 'two', 3), (3, 'three', 'three', 5)`)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	budget, err := sessionBudget(t.Context(), rw)
	if err != nil {
		t.Fatal(err)
	}
	err = pruneRows(ctx, rw, "words_staging", "", "", func(int64, string) bool {
		cancel()
		return false
	}, true, budget)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("pruneRows = %v; want context canceled", err)
	}
	liveWantInt(t, rw, 3, "SELECT COUNT(*) FROM words_staging")
}

func TestLiveEligibilityHandlesSparseIDs(t *testing.T) {
	rw := liveWriter(t)
	liveExec(t, rw, "CREATE TABLE words_staging LIKE words")
	liveExec(t, rw, "CREATE TABLE word_senses_staging LIKE word_senses")
	liveExec(t, rw, "CREATE TABLE word_example_map_staging LIKE word_example_map")
	liveExec(t, rw, `INSERT INTO words_staging (id, word, sw, word_len, collins, is_daily_eligible) VALUES
		(1, 'first', 'first', 5, 3, 0),
		(20000, 'boundary', 'boundary', 8, 3, 0),
		(20001, 'next', 'next', 4, 3, 0),
		(4294967295, 'sparse', 'sparse', 6, 0, 1)`)
	liveExec(t, rw, `INSERT INTO word_senses_staging (word_id, pos, zh_def, en_def, source, sort_order)
		SELECT id, 'n', '译文', 'definition', 'curated', 0 FROM words_staging`)
	if err := recomputeEligibility(t.Context(), rw); err != nil {
		t.Fatal(err)
	}
	liveWantInt(t, rw, 3, "SELECT COUNT(*) FROM words_staging WHERE is_daily_eligible = 1 AND id IN (1, 20000, 20001)")
	liveWantInt(t, rw, 0, "SELECT is_daily_eligible FROM words_staging WHERE id = 4294967295")
}
