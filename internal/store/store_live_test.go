package store_test

import (
	"cmp"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
)

func openLiveStore(t *testing.T) *store.MySQL {
	t.Helper()
	port := os.Getenv("TEST_MYSQL_PORT")
	if port == "" {
		t.Skip("TEST_MYSQL_PORT not set; skipping live MySQL store test")
	}
	dsn := fmt.Sprintf("ode_api_ro:api_pass_test@tcp(127.0.0.1:%s)/open_daily_english?charset=utf8mb4&parseTime=true&loc=UTC", port)
	db, err := store.NewMySQL(dsn, 10, 5, 0)
	if err != nil {
		t.Fatalf("NewMySQL(live DSN) error = %v, want nil", err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Errorf("Close() = %v, want nil", err)
		}
	})
	return db
}

func liveSnapshot(t *testing.T, db *store.MySQL) *sampler.Snapshot {
	t.Helper()
	snap, err := db.LoadSnapshot(t.Context())
	if err != nil {
		t.Fatalf("LoadSnapshot() error = %v, want nil", err)
	}
	return snap
}

func liveWords(t *testing.T, db *store.MySQL) []lexicon.Word {
	t.Helper()
	snap := liveSnapshot(t, db)
	words, err := db.FetchWordsByIDs(t.Context(), snap.AllWordIDs, true)
	if err != nil || len(words) == 0 || len(words) != len(snap.AllWordIDs) {
		t.Fatalf("FetchWordsByIDs(snapshot word IDs, true) = (%d words, %v), want %d seeded words", len(words), err, len(snap.AllWordIDs))
	}
	return words
}

// The seed ETL computes sw from the ASCII letters and digits in each headword.
func seedStripword(word string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case 'a' <= r && r <= 'z', '0' <= r && r <= '9':
			return r
		case 'A' <= r && r <= 'Z':
			return r + ('a' - 'A')
		default:
			return -1
		}
	}, word)
}

func TestMySQLSearchWordsLiveRanking(t *testing.T) {
	db := openLiveStore(t)
	words := liveWords(t, db)
	for _, tc := range []struct {
		name, input, normalized string
		limit, wantLimit        int
		minMatches              int
	}{
		// The seed has exact "serendipity", mixed "res" hits,
		// and Collins, length, and ID tie-breaks in "per", "ent", and "ous".
		{"exact", "serendipity", "serendipity", 8, 8, 1},
		{"prefix and substring", "res", "res", 8, 8, 2},
		{"prefix Collins order", "per", "per", 8, 8, 2},
		{"Collins and length", "ent", "ent", 8, 8, 6},
		{"ID tie", "ous", "ous", 8, 8, 3},
		{"normalized and limited", "  E-%N_T! ", "ent", 2, 2, 6},
		{"normalized exact without examples", " SEREN%_DIPITY! ", "serendipity", 1, 1, 1},
		{"missing", "odezznomatch987654321", "odezznomatch987654321", 8, 8, 0},
		{"too short after normalization", " A_%b! ", "", 8, 8, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want := rankedSeedMatches(words, tc.normalized)
			if len(want) < tc.minMatches || tc.minMatches == 0 && len(want) != 0 {
				t.Fatalf("seed matches for %q = %d, want at least %d (zero for no-match cases)", tc.normalized, len(want), tc.minMatches)
			}
			want = want[:min(len(want), tc.wantLimit)]
			got, err := db.SearchWords(t.Context(), tc.input, tc.limit)
			if err != nil {
				t.Fatalf("SearchWords(%q, %d) error = %v, want nil", tc.input, tc.limit, err)
			}
			if diff := gocmp.Diff(want, got); diff != "" {
				t.Errorf("SearchWords(%q, %d) differs (-want +got):\n%s", tc.input, tc.limit, diff)
			}
		})
	}
}

func rankedSeedMatches(words []lexicon.Word, query string) []lexicon.Word {
	type match struct {
		word  lexicon.Word
		group int
	}
	var matches []match
	if query != "" {
		for _, word := range words {
			sw := seedStripword(word.Word)
			group := 2
			switch {
			case sw == query:
				group = 0
			case strings.HasPrefix(sw, query):
				group = 1
			case !strings.Contains(sw, query):
				continue
			}
			word.Examples = nil
			matches = append(matches, match{word, group})
		}
	}
	slices.SortFunc(matches, func(a, b match) int {
		if order := cmp.Compare(a.group, b.group); order != 0 {
			return order
		}
		if order := cmp.Compare(b.word.Collins, a.word.Collins); order != 0 {
			return order
		}
		if order := cmp.Compare(utf8.RuneCountInString(a.word.Word), utf8.RuneCountInString(b.word.Word)); order != 0 {
			return order
		}
		return cmp.Compare(a.word.ID, b.word.ID)
	})
	out := make([]lexicon.Word, 0, len(matches))
	for _, m := range matches {
		out = append(out, m.word)
	}
	return out
}

func TestMySQLFetchWordByHeadwordLiveFallbacks(t *testing.T) {
	db := openLiveStore(t)
	words := liveWords(t, db)
	var exact, uppercase, fallback *lexicon.Word
	for _, word := range words {
		if word.Word == "serendipity" {
			exact = &word
		}
		if word.Word == "SERENDIPITY" {
			uppercase = &word
		}
		if seedStripword(word.Word) == "serendipity" &&
			(fallback == nil || word.Collins > fallback.Collins || word.Collins == fallback.Collins && word.ID < fallback.ID) {
			fallback = &word
		}
	}
	if exact == nil || fallback == nil {
		t.Fatal("seed headword serendipity is missing")
	}
	if len(exact.Examples) == 0 {
		t.Fatal("seed examples for serendipity are missing")
	}
	withoutExamples := *fallback
	withoutExamples.Examples = nil
	if uppercase == nil {
		uppercase = &withoutExamples
	}
	uppercase.Examples = nil
	for _, tc := range []struct {
		query    string
		examples bool
		want     *lexicon.Word
	}{
		{"serendipity", true, exact},
		{"SERENDIPITY", false, uppercase},
		{"  SeRen-DIP%_ITY! ", false, &withoutExamples},
		{"!%_?", true, nil},
		{" odezznomatch987654321! ", false, nil},
	} {
		t.Run(tc.query, func(t *testing.T) {
			got, err := db.FetchWordByHeadword(t.Context(), tc.query, tc.examples)
			if diff := gocmp.Diff(tc.want, got); err != nil || diff != "" {
				t.Errorf("FetchWordByHeadword(%q, %t) = %v, want expected word (-want +got):\n%s", tc.query, tc.examples, err, diff)
			}
		})
	}
}

func TestMySQLFetchDatasetVersionLive(t *testing.T) {
	db := openLiveStore(t)
	snap := liveSnapshot(t, db)
	if snap.Version == 0 {
		t.Fatal("LoadSnapshot().Version = 0, want positive seed version")
	}
	if got, err := db.FetchDatasetVersion(t.Context()); err != nil || got != snap.Version {
		t.Errorf("FetchDatasetVersion() = (%d, %v), want (%d, nil)", got, err, snap.Version)
	}
}

func TestMySQLQuizReadLive(t *testing.T) {
	db := openLiveStore(t)
	snap := liveSnapshot(t, db)
	err := db.WithQuizRead(t.Context(), snap.Version, func(r quiz.Reader) error {
		resolved, err := r.ResolveHeadwords([]string{"serendipity", "SERENDIPITY", "serendipity ", "Se-ren-dipity"})
		if err != nil {
			return err
		}
		id, ok := resolved["serendipity"]
		if !ok || len(resolved) != 1 {
			t.Errorf("ResolveHeadwords = %v, want only the verbatim seed headword", resolved)
		}
		words, err := r.FetchWords([]uint32{id, id})
		if err != nil {
			return err
		}
		word := words[id]
		if len(words) != 1 || word.Word != "serendipity" || len(word.Senses) == 0 || len(word.Examples) != 0 {
			t.Errorf("FetchWords = %v, want one hydrated word with senses and no examples", words)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("WithQuizRead: %v", err)
	}
	err = db.WithQuizRead(t.Context(), 0, func(quiz.Reader) error {
		t.Error("callback ran with a mismatched snapshot version")
		return nil
	})
	if !errors.Is(err, quiz.ErrSnapshotMismatch) {
		t.Errorf("WithQuizRead with mismatched version = %v, want ErrSnapshotMismatch", err)
	}
}

func TestMySQLSnapshotCoreHeadwordsLive(t *testing.T) {
	db := openLiveStore(t)
	snap := liveSnapshot(t, db)
	if snap.DailyPoolFallback {
		t.Skip("seed database has no real daily-eligible core pool")
	}
	words, err := db.FetchWordsByIDs(t.Context(), snap.DailyWordIDs, false)
	if err != nil {
		t.Fatalf("FetchWordsByIDs(core IDs) error = %v", err)
	}
	if len(words) != len(snap.DailyWordIDs) {
		t.Fatalf("fetched %d words for %d core IDs", len(words), len(snap.DailyWordIDs))
	}
	for _, word := range words {
		if !snap.IsCoreHeadword(word.Word) {
			t.Errorf("IsCoreHeadword(%q) = false for daily-eligible word ID %d", word.Word, word.ID)
		}
	}
	if snap.IsCoreHeadword("odezznomatch987654321") {
		t.Error("IsCoreHeadword(missing) = true, want false")
	}
}

func TestMySQLFetchDailyHistoryLiveOrderingAndLimit(t *testing.T) {
	db := openLiveStore(t)
	snap := liveSnapshot(t, db)
	editions := make(map[string]lexicon.DailyEdition)
	for _, date := range []string{"2017-12-30", "2017-12-28", "2017-12-31", "2017-12-29"} {
		resolved, err := db.ResolveDailyEdition(t.Context(), date, date, "UTC", "store-history-test", snap, true)
		if err != nil || !resolved.Persisted || resolved.Edition.Date != date {
			t.Fatalf("ResolveDailyEdition(%q) = (%+v, %v), want persisted edition on that date", date, resolved, err)
		}
		editions[date] = resolved.Edition
	}

	for _, tc := range []struct {
		before string
		limit  int
		want   []lexicon.DailyEdition
	}{
		{"2017-12-30", 2, []lexicon.DailyEdition{editions["2017-12-30"], editions["2017-12-29"]}},
		{"2017-12-29", 1, []lexicon.DailyEdition{editions["2017-12-29"]}},
		{"2017-12-31", 0, []lexicon.DailyEdition{}},
	} {
		got, err := db.FetchDailyHistory(t.Context(), tc.before, tc.limit)
		if diff := gocmp.Diff(tc.want, got); err != nil || diff != "" {
			t.Errorf("FetchDailyHistory(%q, %d) = %v, want expected editions (-want +got):\n%s", tc.before, tc.limit, err, diff)
		}
	}
}

func TestMySQLFetchEditionsSummaryLiveBoundsAndRecent(t *testing.T) {
	db := openLiveStore(t)
	snap := liveSnapshot(t, db)
	const today = "2017-12-08"
	// Include more than seven eligible dates and one future date.
	editions := make(map[string]lexicon.DailyEdition)
	for day := 1; day <= 9; day++ {
		date := fmt.Sprintf("2017-12-%02d", day)
		resolved, err := db.ResolveDailyEdition(t.Context(), date, date, "UTC", "store-editions-summary-test", snap, false)
		if err != nil || !resolved.Persisted || resolved.Edition.Date != date {
			t.Fatalf("ResolveDailyEdition(%s) = (%+v, %v), want persisted edition", date, resolved, err)
		}
		editions[date] = resolved.Edition
	}

	got, err := db.FetchEditionsSummary(t.Context(), today)
	if err != nil {
		t.Fatalf("FetchEditionsSummary(%q) error = %v, want nil", today, err)
	}
	if got.Total < 8 || got.FirstDate == nil || got.LatestDate == nil {
		t.Fatalf("FetchEditionsSummary(%q) = %+v, want at least 8 editions and non-empty bounds", today, got)
	}
	tomorrow, err := db.FetchEditionsSummary(t.Context(), "2017-12-09")
	if err != nil || tomorrow.Total != got.Total+1 {
		t.Errorf("advancing cutoff by one day = (%+v, %v), want exactly one more edition", tomorrow, err)
	}
	if *got.LatestDate != today || *got.FirstDate > "2017-12-01" {
		t.Errorf("edition bounds = (%q, %q), want ordered bounds ending at %q", *got.FirstDate, *got.LatestDate, today)
	}
	if len(got.Recent) != 7 {
		t.Fatalf("recent editions length = %d, want 7", len(got.Recent))
	}
	for i, item := range got.Recent {
		date := fmt.Sprintf("2017-12-%02d", 8-i)
		word := editions[date].Word
		want := lexicon.RecentEdition{Date: date, Word: word.Word}
		if word.CEFR != "" {
			want.CEFR = &word.CEFR
		}
		if diff := gocmp.Diff(want, item); diff != "" {
			t.Errorf("Recent[%d] (-want +got):\n%s", i, diff)
		}
	}
}

func TestMySQLFetchWordsByIDsLiveTopExamples(t *testing.T) {
	db := openLiveStore(t)
	dsn := fmt.Sprintf("ode_etl_rw:etl_pass_test@tcp(127.0.0.1:%s)/open_daily_english?charset=utf8mb4", os.Getenv("TEST_MYSQL_PORT"))
	writer, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := writer.Close(); err != nil {
			t.Error(err)
		}
	})
	exec := func(query string, args ...any) sql.Result {
		t.Helper()
		result, err := writer.ExecContext(t.Context(), query, args...)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	var ids []uint32
	for range 2 {
		name := "ode-top-examples-" + rand.Text()
		inserted := exec("INSERT INTO words(word, sw, word_len) VALUES (?, ?, ?)", name, seedStripword(name), len(name))
		id, err := inserted.LastInsertId()
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, uint32(id))
		t.Cleanup(func() {
			if _, err := writer.Exec("DELETE FROM word_example_map WHERE word_id = ?", id); err != nil {
				t.Error(err)
			}
			if _, err := writer.Exec("DELETE FROM words WHERE id = ?", id); err != nil {
				t.Error(err)
			}
		})
	}

	// Five examples, with a three-way score tie crossing the cutoff.
	const fixture = `SELECT id, en_text FROM examples ORDER BY id ASC LIMIT 5`
	rows, err := writer.QueryContext(t.Context(), fixture)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked below.
	type example struct {
		id uint32
		en string
	}
	var examples []example
	for rows.Next() {
		var ex example
		if err := rows.Scan(&ex.id, &ex.en); err != nil {
			t.Fatal(err)
		}
		examples = append(examples, ex)
	}
	if err := rows.Err(); err != nil || len(examples) != 5 {
		t.Fatalf("read five fixture examples: got %d, err %v", len(examples), err)
	}
	for j, scores := range [][]int{{20, 30, 30, 30, 40}, {40, 30, 30, 30, 20}} {
		for i, ex := range examples {
			exec("INSERT INTO word_example_map(word_id, example_id, rank_score) VALUES (?, ?, ?)", ids[j], ex.id, scores[i])
		}
	}

	words, err := db.FetchWordsByIDs(t.Context(), ids, true)
	if err != nil || len(words) != len(ids) {
		t.Fatalf("hydrate fixture words: got %d, err %v", len(words), err)
	}
	for i, word := range words {
		var got []string
		for _, ex := range word.Examples {
			got = append(got, ex.EN)
		}
		top := []int{4, 0}
		want := []string{examples[top[i]].en, examples[1].en, examples[2].en}
		if word.ID != ids[i] || !slices.Equal(got, want) {
			t.Errorf("word %d: ID = %d, examples = %q; want ID %d, examples %q", i, word.ID, got, ids[i], want)
		}
	}
}
