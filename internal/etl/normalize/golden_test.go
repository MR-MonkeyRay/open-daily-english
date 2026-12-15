// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package normalize_test

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

type goldenCase struct {
	Input  []json.RawMessage
	Output json.RawMessage
}

// Missing optional arguments and Python None are the Go zero value here.
func arg[T any](t *testing.T, args []json.RawMessage, i int) T {
	t.Helper()
	var v T
	if i < len(args) {
		if err := json.Unmarshal(args[i], &v); err != nil {
			t.Fatal(err)
		}
	}
	return v
}

func TestGolden(t *testing.T) {
	data, err := os.ReadFile("../testdata/golden/normalize.json")
	if err != nil {
		t.Fatal(err)
	}
	var groups map[string][]goldenCase
	if err := json.Unmarshal(data, &groups); err != nil {
		t.Fatal(err)
	}

	type runCase func(*testing.T, []json.RawMessage) any
	unary := func(fn func(string) string) runCase {
		return func(t *testing.T, a []json.RawMessage) any { return fn(arg[string](t, a, 0)) }
	}
	handlers := map[string]runCase{
		"strip_word":       unary(normalize.StripWord),
		"normalize_text":   unary(normalize.NormalizeText),
		"quote_zh_key":     unary(normalize.QuoteZHKey),
		"canonicalize_pos": unary(normalize.CanonicalizePOS),
		"compute_pos_mask": func(t *testing.T, a []json.RawMessage) any {
			return normalize.ComputePOSMask(arg[[]string](t, a, 0))
		},
		"parse_ecdict_exchange": func(t *testing.T, a []json.RawMessage) any {
			// The generator sorts object keys. Test insertion order separately.
			got := make(map[string]string)
			for _, pair := range normalize.ParseECDICTExchange(arg[string](t, a, 0)) {
				if _, exists := got[pair.Key]; exists {
					t.Fatalf("duplicate exchange key %q", pair.Key)
				}
				got[pair.Key] = pair.Value
			}
			return got
		},
		"split_bilingual_senses": func(t *testing.T, a []json.RawMessage) any {
			var source []string
			if len(a) == 3 {
				source = append(source, arg[string](t, a, 2))
			}
			senses := normalize.SplitBilingualSenses(arg[string](t, a, 0), arg[string](t, a, 1), source...)
			out := make([][4]any, len(senses))
			for i, s := range senses {
				out[i] = [4]any{s.POS, s.ZH, s.EN, s.Source}
			}
			return out
		},
		"normalize_tags": func(t *testing.T, a []json.RawMessage) any {
			return normalize.NormalizeTags(arg[string](t, a, 0), arg[string](t, a, 1))
		},
		"infer_cefr_level": func(t *testing.T, a []json.RawMessage) any {
			return normalize.InferCEFRLevel(arg[string](t, a, 0), arg[int](t, a, 1),
				arg[int](t, a, 2), arg[int](t, a, 3), arg[string](t, a, 4))
		},
		"tokenize_and_lemmatize": func(t *testing.T, a []json.RawMessage) any {
			known := make(map[string]struct{})
			for _, headword := range arg[[]string](t, a, 2) {
				known[headword] = struct{}{}
			}
			got := normalize.TokenizeAndLemmatize(arg[string](t, a, 0), arg[map[string]string](t, a, 1), known)
			out := make([]string, 0, len(got))
			for token := range got {
				out = append(out, token)
			}
			slices.Sort(out)
			return out
		},
		"score_example_sentence": func(t *testing.T, a []json.RawMessage) any {
			count, score := normalize.ScoreExampleSentence(arg[string](t, a, 0), arg[string](t, a, 1))
			return [2]int{count, score}
		},
		"sha1_hex": unary(normalize.SHA1Hex),
		"split": func(t *testing.T, a []json.RawMessage) any {
			return pystr.Split(arg[string](t, a, 0))
		},
		"splitlines": func(t *testing.T, a []json.RawMessage) any {
			return pystr.SplitLines(arg[string](t, a, 0))
		},
		"strip": unary(pystr.Strip),
		"lower": unary(pystr.Lower),
		"upper": unary(pystr.Upper),
		"truncate": func(t *testing.T, a []json.RawMessage) any {
			return pystr.Truncate(arg[string](t, a, 0), arg[int](t, a, 1))
		},
	}
	for name := range handlers {
		if len(groups[name]) == 0 {
			t.Errorf("no golden cases for %s", name)
		}
	}
	for name, cases := range groups {
		run, ok := handlers[name]
		if !ok {
			t.Errorf("no golden handler for %s", name)
			continue
		}
		t.Run(name, func(t *testing.T) {
			for i, tc := range cases {
				t.Run(fmt.Sprintf("%03d", i+1), func(t *testing.T) {
					encoded, err := json.Marshal(run(t, tc.Input))
					if err != nil {
						t.Fatal(err)
					}
					got := arg[any](t, []json.RawMessage{encoded}, 0)
					want := arg[any](t, []json.RawMessage{tc.Output}, 0)
					if diff := cmp.Diff(want, got); diff != "" {
						t.Errorf("input %s: (-Python +Go):\n%s", tc.Input, diff)
					}
				})
			}
		})
	}
}

func TestExchangeOrder(t *testing.T) {
	got := normalize.ParseECDICTExchange("i: early /p:甲:乙/r: two words /i: last")
	want := normalize.Exchange{
		{Key: "i", Value: "last"},
		{Key: "p", Value: "甲:乙"},
		{Key: "r", Value: "two words"},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Fatalf("(-want +got):\n%s", diff)
	}
}

func TestCompoundPOSBacktracksToEarlierDot(t *testing.T) {
	// The last dot has no gloss. The Python regexp uses the first dot
	// instead, even though the resulting gloss looks like another label.
	got := normalize.SplitBilingualSenses("vt. & vi.", "", "")
	gloss := "& vi."
	want := []normalize.Sense{{POS: "v", EN: &gloss, Source: ""}}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Fatalf("(-want +got):\n%s", diff)
	}
}

func TestNormalizeTextLongCombiningRun(t *testing.T) {
	// Python does not insert a CGJ to limit nonstarter runs. The cedilla
	// reorders before the accents; an explicit CGJ must still be preserved.
	const acute = "\u0301"
	marks := strings.Repeat(acute, 35)
	got := normalize.NormalizeText("C" + marks + "\u0327\u034fe\u0301")
	want := "Ḉ" + strings.Repeat(acute, 34) + "\u034fé"
	if got != want {
		t.Fatalf("NormalizeText = %q, want %q", got, want)
	}
}

func TestStripControlBoundaries(t *testing.T) {
	raw := "\x00\x1f ~\x7f\u0080\u009f\u00a0"
	if got := normalize.StripControls(raw); got != " ~\u00a0" {
		t.Errorf("single line = %q", got)
	}
	raw = "a\t\r\nb\v\f\x1c\x1d\x1e\u0085c\x1fd\x1b"
	if got := normalize.StripMultilineControls(raw); got != "a\t\nb\n\n\n\n\n\nc d" {
		t.Errorf("multiline = %q", got)
	}
}
