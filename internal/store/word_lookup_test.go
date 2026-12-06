package store

import (
	"database/sql/driver"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/go-sql-driver/mysql"
	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

func TestFetchWordByHeadwordPaths(t *testing.T) {
	const exactSQL = "FROM words WHERE word = ? LIMIT 1"
	const fallbackSQL = "FROM words WHERE sw = ? ORDER BY collins DESC, id ASC LIMIT 1"
	dbErr := errors.New("lookup unavailable")
	args := []driver.Value{int64(7)}
	examples := exampleRows(args, exampleRow(7, "A turning point."))
	for _, tc := range []struct {
		name, query     string
		exact           []driver.Value
		fallback        bool
		steps           []sqlStep
		includeExamples bool
		want            *lexicon.Word
		cause           error
		operation       string
	}{
		{
			name: "exact uses original input and includes examples", query: "Turn-Point",
			exact: args, includeExamples: true,
			steps: []sqlStep{wordRows(args, wordRow(7, "Turn-Point")), senseRows(args), examples},
			want:  &lexicon.Word{ID: 7, Word: "Turn-Point", Examples: []lexicon.Example{wantExample("A turning point.")}},
		},
		{
			name: "stripword fallback", query: "  TURN_point! ", fallback: true,
			steps: []sqlStep{idRows(fallbackSQL, []driver.Value{"turnpoint"}, args...), wordRows(args, wordRow(7, "Turn-Point")), senseRows(args)},
			want:  &lexicon.Word{ID: 7, Word: "Turn-Point"},
		},
		{name: "empty stripword", query: "!?_%"},
		{name: "missing", query: " TURN_point! ", fallback: true, steps: []sqlStep{idRows(fallbackSQL, []driver.Value{"turnpoint"})}},
		{
			name: "fallback error omits lookup value", query: " TURN_point! ", fallback: true,
			steps: []sqlStep{{query: fallbackSQL, args: []driver.Value{"turnpoint"}, err: dbErr}}, cause: dbErr, operation: "lookup headword",
		},
		{
			name: "word pruned before hydration", query: "Turn-Point", exact: args,
			steps: []sqlStep{wordRows(args), senseRows(args)},
		},
		{
			name: "hydration error", query: "Turn-Point", exact: args,
			steps: []sqlStep{{query: "FROM words WHERE id IN (?)", args: args, err: dbErr}}, cause: dbErr, operation: "query words by id",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			steps := append([]sqlStep{idRows(exactSQL, []driver.Value{tc.query}, tc.exact...)}, tc.steps...)
			got, err := scriptedMySQL(t, steps...).FetchWordByHeadword(t.Context(), tc.query, tc.includeExamples)
			if tc.cause != nil {
				checkStoreError(t, "FetchWordByHeadword", err, tc.operation, tc.cause)
				if tc.fallback && err != nil && strings.Contains(strings.ToLower(err.Error()), "turn") {
					t.Errorf("FetchWordByHeadword(fallback) error = %v, want no lookup value", err)
				}
			} else if err != nil {
				t.Errorf("FetchWordByHeadword(%q) error = %v, want nil", tc.query, err)
			}
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("FetchWordByHeadword(%q) differs (-want +got):\n%s", tc.query, diff)
			}
		})
	}
}

func TestFetchWordsByIDsHydratesInInputOrder(t *testing.T) {
	args := []driver.Value{int64(3), int64(99), int64(1), int64(2), int64(4)}
	first := []driver.Value{int64(1), "first", "", "/f/", "B1", "cefrj", "NGSL", int64(3), int64(1), "cet4,ielts", `{"s":"firsts"}`}
	second, third, fourth := wordRow(2, "second"), wordRow(3, "third"), wordRow(4, "fourth")
	second[10], third[10], fourth[10] = "not JSON", "null", "{}"
	s := scriptedMySQL(t,
		wordRows(args, first, second, third, fourth),
		senseRows(args,
			[]driver.Value{int64(1), "n", "第一", "first sense", "curated"},
			[]driver.Value{int64(99), "n", "", "orphan", "curated"},
			[]driver.Value{int64(1), "adj", "", "second sense", "curated"},
		),
		exampleRows(args, exampleRow(1, "One."), exampleRow(99, "Orphan."), exampleRow(1, "Two."),
			exampleRow(1, "Three."), exampleRow(1, "Fourth is capped."), exampleRow(2, "Another word.")),
	)
	ids := []uint32{3, 99, 1, 2, 3, 4}
	firstWant := lexicon.Word{
		ID: 1, Word: "first", IPA: &lexicon.IPA{US: "/f/"}, CEFR: "B1", CEFRSource: "cefrj",
		NGSLTier: "NGSL", Collins: 3, Oxford: true, Tags: []string{"cet4", "ielts"},
		Exchange: map[string]string{"s": "firsts"},
		Senses:   []lexicon.Sense{{POS: "n", ZH: "第一", EN: "first sense", Source: "curated"}, {POS: "adj", EN: "second sense", Source: "curated"}},
		Examples: []lexicon.Example{wantExample("One."), wantExample("Two."), wantExample("Three.")},
	}
	want := []lexicon.Word{{ID: 3, Word: "third"}, firstWant, {ID: 2, Word: "second", Examples: []lexicon.Example{wantExample("Another word.")}}, {ID: 3, Word: "third"}, {ID: 4, Word: "fourth"}}
	got, err := s.FetchWordsByIDs(t.Context(), ids, true)
	if diff := cmp.Diff(want, got); err != nil || diff != "" {
		t.Errorf("FetchWordsByIDs(%v, true) = %v, want hydrated words (-want +got):\n%s", ids, err, diff)
	}
}

func TestFetchWordsByIDsEmpty(t *testing.T) {
	got, err := scriptedMySQL(t).FetchWordsByIDs(t.Context(), nil, true)
	if err != nil || got == nil || len(got) != 0 {
		t.Errorf("FetchWordsByIDs(nil, true) = (%v, %v), want (empty slice, nil)", got, err)
	}
}

func TestFetchWordsByIDsErrors(t *testing.T) {
	dbErr := errors.New("word details unavailable")
	args := []driver.Value{int64(1)}
	words := func() sqlStep { return wordRows(args, wordRow(1, "first")) }
	for _, tc := range []struct {
		name, operation string
		cause           error
		steps           []sqlStep
	}{
		{"legacy retry failure", "query words by id", dbErr, []sqlStep{
			{query: "COALESCE(cefr_source,'')", args: args, err: fmt.Errorf("server: %w", &mysql.MySQLError{Number: 1054})},
			{query: "COALESCE(cefr,''), '',", args: args, err: dbErr},
		}},
		{"other MySQL error", "query words by id", nil, []sqlStep{
			{query: "COALESCE(cefr_source,'')", args: args, err: &mysql.MySQLError{Number: 1142}},
		}},
		{"scan word", "scan word row", errScanConversion, []sqlStep{wordRows(args, wordRow(invalidID, "first"))}},
		{"iterate words", "iterate word rows", dbErr, []sqlStep{rowsWithError(words(), dbErr)}},
		{"query senses", "query word_senses", dbErr, []sqlStep{words(), {query: "FROM word_senses", args: args, err: dbErr}}},
		{"scan sense", "scan word_senses row", errScanConversion, []sqlStep{words(), senseRows(args, []driver.Value{invalidID, "n", "", "", ""})}},
		{"iterate senses", "iterate word_senses", dbErr, []sqlStep{words(), rowsWithError(senseRows(args), dbErr)}},
		{"query examples", "query word examples", dbErr, []sqlStep{words(), senseRows(args), {query: "FROM word_example_map", args: args, err: dbErr}}},
		{"scan example", "scan example row", errScanConversion, []sqlStep{words(), senseRows(args), exampleRows(args, exampleRow(invalidID, "First."))}},
		{"iterate examples", "iterate examples", dbErr, []sqlStep{words(), senseRows(args), rowsWithError(exampleRows(args), dbErr)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := scriptedMySQL(t, tc.steps...).FetchWordsByIDs(t.Context(), []uint32{1}, true)
			cause := tc.cause
			if cause == nil {
				cause = tc.steps[0].err
			}
			checkStoreError(t, "FetchWordsByIDs([1], true)", err, tc.operation, cause)
			if got != nil {
				t.Errorf("FetchWordsByIDs([1], true) = %v, want nil results on error", got)
			}
		})
	}
}

func exampleRow(id int64, en string) []driver.Value {
	e := wantExample(en)
	return []driver.Value{id, e.EN, e.ZH, e.Source, e.Attribution, e.License, e.AudioURL}
}

func wantExample(en string) lexicon.Example {
	return lexicon.Example{EN: en, ZH: "示例", Source: "curated", Attribution: "ODE", License: "CC0-1.0", AudioURL: "https://example.test/audio"}
}
