// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

func TestEmbeddedSQLMatchesPython(t *testing.T) {
	scripts := "../../../scripts"
	if _, err := os.Stat(filepath.Join(scripts, "schema.sql")); errors.Is(err, fs.ErrNotExist) {
		t.Skip("Python SQL reference has been removed")
	} else if err != nil {
		t.Fatal(err)
	}
	paths, err := filepath.Glob(filepath.Join(scripts, "migrations", "*.sql"))
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range append(paths, filepath.Join(scripts, "schema.sql")) {
		rel, err := filepath.Rel(scripts, path)
		if err != nil {
			t.Fatal(err)
		}
		want, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		got, err := sqlFiles.ReadFile("sql/" + filepath.ToSlash(rel))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s differs from scripts/%s", rel, rel)
		}
	}
}

func TestSplitSQL(t *testing.T) {
	input := " -- heading\r\n\r\nSET @x = 'a;b';; \r\nSELECT\n -- mid-statement comment\n  @x;\nunfinished"
	want := []string{"SET @x = 'a;b'", "SELECT\n  @x"}
	if got := splitSQL(input); !reflect.DeepEqual(got, want) {
		t.Fatalf("splitSQL = %q; want %q", got, want)
	}
}

func TestChunkQueries(t *testing.T) {
	pattern := batchSQL{"INSERT t VALUES ", "(?, ?)", " ON DUPLICATE KEY UPDATE c=VALUES(c)"}
	input := [][]any{{1, "中'"}, {2, "x"}, {3, nil}}
	type statement struct {
		sql  string
		args []any
	}
	run := func(limit int, noBackslashEscapes bool) []statement {
		t.Helper()
		var got []statement
		err := pattern.each(input, packetBudget{limit, limit, noBackslashEscapes}, func(sql string, args []any) error {
			got = append(got, statement{sql, args})
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	base := len(pattern.prefix) + len(pattern.suffix)
	// (1, '中\'') takes 12 bytes; the next tuple takes 8, plus a comma.
	want := []statement{
		{pattern.prefix + "(?, ?),(?, ?)" + pattern.suffix, []any{1, "中'", 2, "x"}},
		{pattern.prefix + "(?, ?)" + pattern.suffix, []any{3, nil}},
	}
	if got := run(base+21, false); !reflect.DeepEqual(got, want) {
		t.Fatalf("exact byte boundary: got %#v, want %#v", got, want)
	}
	if got := run(base+20, false); len(got) != 2 || !reflect.DeepEqual(got[0].args, []any{1, "中'"}) {
		t.Fatalf("split at escaped length: %#v", got)
	}

	largeRowCount := 0
	err := pattern.each(input, packetBudget{base + 5, base + 25, false}, func(_ string, args []any) error {
		if len(args) != 2 {
			t.Fatalf("combined rows over the soft limit: %v", args)
		}
		largeRowCount++
		return nil
	})
	if err != nil || largeRowCount != len(input) {
		t.Fatalf("large rows permitted by server: count = %d, err = %v", largeRowCount, err)
	}

	err = pattern.each(input[:1], packetBudget{base + 5, base + 5, false}, func(string, []any) error {
		t.Fatal("sent a statement over the server limit")
		return nil
	})
	if err == nil {
		t.Fatal("oversize row did not fail")
	}

	s := "'\x00\n\r\x1a\"\\中"
	if got := paramSize(&s, false); got != len(s)+7+2 {
		t.Errorf("backslash-quoted size = %d", got)
	}
	if got := paramSize(&s, true); got != len(s)+1+2 {
		t.Errorf("quote-doubled size = %d", got)
	}
}

func TestExchangeJSON(t *testing.T) {
	exchange := normalize.Exchange{
		{Key: "p", Value: "<中>&\u2028\u2029"},
		{Key: "d", Value: "a\"b\\c\n\r\b\f\t\x00\x1f\x7f"},
	}
	want := "{\"p\": \"<中>&\u2028\u2029\", \"d\": \"a\\\"b\\\\c\\n\\r\\b\\f\\t\\u0000\\u001f\x7f\"}"
	if got := exchangeJSON(exchange); got != want {
		t.Fatalf("exchangeJSON = %q; want %q", got, want)
	}
}

func TestChunkQueriesUsesTextProtocolBudget(t *testing.T) {
	// A prepared-statement placeholder limit would split these links even
	// though the interpolated statement fits in one packet.
	rows := make([][]any, 23_000)
	for i := range rows {
		rows[i] = []any{1, 2, 75}
	}
	chunks := 0
	err := insertLinks.each(rows, packetBudget{maxInsertBytes, maxInsertBytes, false}, func(query string, args []any) error {
		chunks++
		if got := strings.Count(query, "?"); got != 69_000 || len(args) != got {
			t.Fatalf("got %d placeholders and %d args; want 69,000 of each", got, len(args))
		}
		return nil
	})
	if err != nil || chunks != 1 {
		t.Fatalf("got %d chunks, err=%v; want one statement", chunks, err)
	}
}

func TestRenameTables(t *testing.T) {
	want := "RENAME TABLE words TO words_old, words_staging TO words, " +
		"word_senses TO word_senses_old, word_senses_staging TO word_senses, " +
		"examples TO examples_old, examples_staging TO examples, " +
		"word_example_map TO word_example_map_old, word_example_map_staging TO word_example_map, " +
		"daily_quotes TO daily_quotes_old, daily_quotes_staging TO daily_quotes"
	if got := renameTables(); got != want {
		t.Fatalf("renameTables() = %q; want %q", got, want)
	}
}
