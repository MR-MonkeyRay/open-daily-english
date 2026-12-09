package store

import (
	"database/sql/driver"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

const (
	prefixSearchSQL = "WHERE sw LIKE ? ORDER BY (sw = ?) DESC, collins DESC, CHAR_LENGTH(word) ASC, id ASC LIMIT ?"
	substrSearchSQL = "WHERE sw LIKE ? AND sw NOT LIKE ? ORDER BY collins DESC, CHAR_LENGTH(word) ASC, id ASC LIMIT ?"
)

func TestSearchWordsNormalizationAndLimits(t *testing.T) {
	for _, tc := range []struct {
		name, query, normalized string
		limit                   int
		wantLimit               int64
	}{
		{"too short after stripping", "  A_%b! ", "", 5, 0},
		{"only punctuation", "%_-!", "", 5, 0},
		{"mixed case, spaces and punctuation", "  A-b C!9 ", "abc9", 4, 4},
		{"LIKE metacharacters stripped", "A%b_C", "abc", 3, 3},
		{"zero uses default", "abc", "abc", 0, 8},
		{"negative uses default", "abc", "abc", -1, 8},
		{"upper limit", "abc", "abc", 20, 20},
		{"limit clamped", "abc", "abc", 999, 20},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var steps []sqlStep
			if tc.wantLimit > 0 {
				sw := tc.normalized
				steps = []sqlStep{
					idRows(prefixSearchSQL, []driver.Value{sw + "%", sw, tc.wantLimit}),
					idRows(substrSearchSQL, []driver.Value{"%" + sw + "%", sw + "%", tc.wantLimit}),
				}
			}
			got, err := scriptedMySQL(t, steps...).SearchWords(t.Context(), tc.query, tc.limit)
			if err != nil || got == nil || len(got) != 0 {
				t.Errorf("SearchWords(%q, %d) = (%v, %v), want (empty slice, nil)", tc.query, tc.limit, got, err)
			}
		})
	}
}

func TestSearchWordsHydratesInRankOrderWithoutExamples(t *testing.T) {
	for _, tc := range []struct {
		name      string
		limit     int
		substring []driver.Value
		want      []lexicon.Word
	}{
		{"prefix fills limit", 2, nil, []lexicon.Word{{ID: 9, Word: "cat"}, {ID: 2, Word: "catalog"}}},
		{"substring fills remaining slots", 3, []driver.Value{int64(5)}, []lexicon.Word{{ID: 9, Word: "cat"}, {ID: 2, Word: "catalog"}, {ID: 5, Word: "wildcat"}}},
		{"duplicates within and across passes", 5, []driver.Value{int64(2), int64(5), int64(5)}, []lexicon.Word{{ID: 9, Word: "cat"}, {ID: 2, Word: "catalog"}, {ID: 5, Word: "wildcat"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			prefixIDs := []driver.Value{int64(9), int64(2)}
			if tc.limit == 5 {
				prefixIDs = append(prefixIDs, int64(9))
			}
			steps := []sqlStep{idRows(prefixSearchSQL, []driver.Value{"cat%", "cat", int64(tc.limit)}, prefixIDs...)}
			args := []driver.Value{int64(9), int64(2)}
			rows := [][]driver.Value{wordRow(2, "catalog"), wordRow(9, "cat")}
			if tc.substring != nil {
				steps = append(steps, idRows(substrSearchSQL, []driver.Value{"%cat%", "cat%", int64(tc.limit - 2)}, tc.substring...))
				args = append(args, int64(5))
				rows = append(rows, wordRow(5, "wildcat"))
			}
			steps = append(steps, wordRows(args, rows...), senseRows(args))
			got, err := scriptedMySQL(t, steps...).SearchWords(t.Context(), "cat", tc.limit)
			if diff := cmp.Diff(tc.want, got); err != nil || diff != "" {
				t.Errorf("SearchWords(cat, %d) = %v, want ranked words without examples (-want +got):\n%s", tc.limit, err, diff)
			}
		})
	}
}

func TestSearchWordsErrors(t *testing.T) {
	const query = " Private-Input%_123 "
	dbErr := errors.New("database unavailable")
	prefixArgs := []driver.Value{"privateinput123%", "privateinput123", int64(2)}
	substrArgs := []driver.Value{"%privateinput123%", "privateinput123%", int64(1)}
	for _, tc := range []struct {
		name, operation string
		cause           error
		steps           []sqlStep
	}{
		{"prefix query", "search words prefix", dbErr, []sqlStep{{query: prefixSearchSQL, args: prefixArgs, err: dbErr}}},
		{"prefix scan", "scan prefix word id", errScanConversion, []sqlStep{idRows(prefixSearchSQL, prefixArgs, invalidID)}},
		{"prefix iteration", "iterate prefix word ids", dbErr, []sqlStep{rowsWithError(idRows(prefixSearchSQL, prefixArgs, int64(9)), dbErr)}},
		{"substring query", "search words substring", dbErr, []sqlStep{{query: substrSearchSQL, args: substrArgs, err: dbErr}}},
		{"substring scan", "scan substring word id", errScanConversion, []sqlStep{idRows(substrSearchSQL, substrArgs, invalidID)}},
		{"substring iteration", "iterate substring word ids", dbErr, []sqlStep{rowsWithError(idRows(substrSearchSQL, substrArgs, int64(2)), dbErr)}},
		{"hydrate", "query words by id", dbErr, []sqlStep{
			idRows(substrSearchSQL, substrArgs),
			{query: "FROM words WHERE id IN (?)", args: []driver.Value{int64(9)}, err: dbErr},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			steps := tc.steps
			if steps[0].query == substrSearchSQL {
				steps = append([]sqlStep{idRows(prefixSearchSQL, prefixArgs, int64(9))}, steps...)
			}
			got, err := scriptedMySQL(t, steps...).SearchWords(t.Context(), query, 2)
			checkStoreError(t, "SearchWords", err, tc.operation, tc.cause)
			if got != nil || (err != nil && strings.Contains(strings.ToLower(err.Error()), "private")) {
				t.Errorf("SearchWords(private input, 2) = (%v, %v), want nil results and error without input", got, err)
			}
		})
	}
}

func inArgs(args []driver.Value) string {
	return fmt.Sprintf("(%s?)", strings.Repeat("?,", len(args)-1))
}

func wordRow(id int64, word string) []driver.Value {
	return []driver.Value{id, word, "", "", "", "", "", int64(0), int64(0), "", ""}
}

func wordRows(args []driver.Value, rows ...[]driver.Value) sqlStep {
	return sqlRows("FROM words WHERE id IN "+inArgs(args), args,
		"id word ipa_uk ipa_us cefr cefr_source ngsl_tier collins oxford_3000 tag_csv exchange_json", rows...)
}

func senseRows(args []driver.Value, rows ...[]driver.Value) sqlStep {
	return sqlRows("FROM word_senses WHERE word_id IN "+inArgs(args)+" ORDER BY sort_order ASC, id ASC",
		args, "word_id pos zh_def en_def source", rows...)
}

func exampleRows(args []driver.Value, rows ...[]driver.Value) sqlStep {
	return sqlRows("ROW_NUMBER() OVER (PARTITION BY word_id ORDER BY rank_score DESC, example_id ASC) AS rn FROM word_example_map WHERE word_id IN "+inArgs(args)+" ) m JOIN examples e ON e.id = m.example_id WHERE m.rn <= 3 ORDER BY m.word_id, m.rn",
		args, "word_id en_text zh_text source attribution license audio_url", rows...)
}
