// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
)

const wiktionaryFixture = "../testdata/upstream/kaikki-zh-proverb.jsonl"

func TestWiktionaryStream(t *testing.T) {
	simp := tatoebaSimplifier(t)
	var counts wiktionaryCounts
	var got []corpus.Quote
	err := readWiktionaryProverbs(wiktionaryFixture, simp, nil, &counts, func(q corpus.Quote, _ error) bool {
		got = append(got, q)
		return true
	})
	want := wiktionaryCounts{kept: 4, notMandarin: 1, noGloss: 1, ambiguousChinese: 1, duplicate: 1}
	if err != nil || counts != want || len(got) != want.kept {
		t.Fatalf("got %+v, %v, %v; want %+v", counts, got, err, want)
	}
	// A non-dialect alternative beats conversion of ambiguous 髮. A Wu
	// form alone falls back to conversion, preserving punctuation and spaces.
	if got[0].ZH != "一发知风" || got[1].ZH != "风起,  龙醒" || got[2].ZH != "月照静水" || got[3].ZH != "石上生诗" {
		t.Fatalf("Chinese selection or order: %+v", got)
	}
	stream := ParseWiktionaryProverbs(wiktionaryFixture+".gz", simp, new(2))
	if first, err := firstResult(t, stream); err != nil || first != got[0] {
		t.Fatalf("early break: %+v, %v", first, err)
	}
	// A second iteration starts fresh. Neither the dialect-only entry nor
	// the punctuation-only duplicate counts against maxRows.
	if rows := quoteRows(t, stream); len(rows) != 2 || rows[0]["zh"] != got[0].ZH || rows[1]["zh"] != got[1].ZH {
		t.Fatalf("limited stream: %v", rows)
	}
}

func TestWiktionaryEntries(t *testing.T) {
	const input = `{"pos":"noun","lang_code":"zh","word":"甲","categories":["Mandarin proverbs"],"senses":[{"glosses":["wrong part of speech"]}]}
{"pos":"proverb","lang_code":"en","word":"乙","categories":["Mandarin proverbs"],"senses":[{"glosses":["wrong language"]}]}
{"pos":"proverb","lang_code":"zh","word":"丙","senses":[{"categories":["Old Mandarin proverbs"],"glosses":["wrong category"]}]}
{"pos":"proverb","lang_code":"zh","word":"丁","senses":[{"glosses":["no category"]}]}
{"pos":"proverb","lang_code":"zh","word":"龍","categories":["Chinese proverbs"],"forms":[{"form":"替","tags":["alternative"]},{"form":"異","tags":["Cantonese","Simplified-Chinese"]},{"form":"另","tags":["Simplified-Chinese","Hakka"]},{"form":"小龙","tags":["Simplified-Chinese"]}],"senses":[{"categories":["Cantonese proverbs",{"name":"Mandarin proverbs"}],"glosses":["a little dragon"]}]}`
	rows := quoteRows(t, ParseWiktionaryProverbs(writeInput(t, "entries.jsonl", input), tatoebaSimplifier(t), nil))
	if len(rows) != 1 || rows[0]["zh"] != "小龙" {
		t.Fatalf("entry filtering and form preference: %v", rows)
	}
}

func TestWiktionaryGlosses(t *testing.T) {
	const input = `{"pos":"proverb","lang_code":"zh","word":"甲","categories":["Mandarin proverbs"],"senses":[
		{"alt_of":[{"word":"乙"}],"glosses":["ignore this sense"]},
		{"form_of":[{"word":"丙"}],"glosses":["ignore this too"]},
		{"glosses":["","  \t ","an aside (漢)","supplementary 𠀀","あ","カ","한","ㄅ"]},
		{"glosses":["  Short FOR something","ALTERNATIVE form of another","AbBreviation of a title","sEe\telsewhere",
			"Used to warn the greedy","describes a river town","Refers to spring","said of old friends","; a stray variant",
			"  (évery day)\n  see　the [old]  moon; keep sb company  ","later gloss"]},
		{"glosses":["later sense"]}]}`
	entry, err := decodeWiktionaryProverb([]byte(input))
	if err != nil || entry == nil {
		t.Fatalf("decode: %+v, %v", entry, err)
	}
	if got := entry.english(); got != "(Évery day) see the [old] moon." {
		t.Fatalf("first usable gloss = %q", got)
	}
	entry.Senses = entry.Senses[2:3]
	for gloss, want := range map[string]string{
		"seeing is easy": "Seeing is easy.",
		"try again!":     "Try again!",
		"does it work?":  "Does it work?",
		"it works.":      "It works.",
		"many hands make light work; the more the merrier": "Many hands make light work.",
		"usefulness; used to keep the next clause":         "Usefulness.",
	} {
		entry.Senses[0].Glosses = []string{gloss}
		if got := entry.english(); got != want {
			t.Errorf("format %q = %q, want %q", gloss, got, want)
		}
	}
}

func TestWiktionaryRuneLimits(t *testing.T) {
	zh, en := strings.Repeat("星", 40), strings.Repeat("é", 199)
	const row = `{"pos":"proverb","lang_code":"zh","word":" %s ","categories":["Mandarin proverbs"],"senses":[{"glosses":[" %s ","shorter fallback"]}]}` + "\n"
	// The final period counts. A later gloss cannot rescue an oversized
	// first usable gloss, and rejected rows do not reserve the Chinese key.
	input := fmt.Sprintf(row, zh+"星", "short") + fmt.Sprintf(row, zh, en+"é") + fmt.Sprintf(row, zh, en)
	var counts wiktionaryCounts
	err := readWiktionaryProverbs(writeInput(t, "limits.jsonl", input), tatoebaSimplifier(t), nil, &counts, func(q corpus.Quote, _ error) bool {
		if q.ZH != zh || q.EN != "É"+strings.Repeat("é", 198)+"." {
			t.Errorf("at both rune limits: %+v", q)
		}
		return true
	})
	if err != nil || counts != (wiktionaryCounts{kept: 1, overLength: 2}) {
		t.Fatalf("counts = %+v, error = %v", counts, err)
	}
}

func TestWiktionaryMalformed(t *testing.T) {
	simp := tatoebaSimplifier(t)
	const good = `{"lang_code":"zh","pos":"proverb","word":"漢","categories":["Mandarin proverbs"],"senses":[{"glosses":["keep this"]}]}`
	for _, bad := range []string{
		`{"word":`, `null`, `[]`, `{} {}`, `{"ignored":"\ud800"}`,
		"{\"lang_code\":\"en\",\"ignored\":\"\xff\"}",
		`{"lang_code":"zh","pos":"proverb","senses":true}`,
	} {
		path := writeInput(t, "bad.jsonl", good+"\n\v\f\n"+bad+"\n"+good)
		n := 0
		for q, err := range ParseWiktionaryProverbs(path, simp, nil) {
			n++
			switch n {
			case 1:
				if err != nil || q.ZH != "汉" {
					t.Fatalf("first quote = %+v, %v", q, err)
				}
			case 2:
				if q != (corpus.Quote{}) || err == nil || !strings.Contains(err.Error(), path+": line 3:") {
					t.Fatalf("bad line %q: %+v, %v", bad, q, err)
				}
				if strings.Contains(bad, "\xff") && !strings.Contains(err.Error(), "UTF-8") {
					t.Fatalf("invalid UTF-8: %v", err)
				}
			}
		}
		if n != 2 {
			t.Fatalf("bad line %q: got %d results, want one quote then one error", bad, n)
		}
	}
}

func TestWiktionaryErrorsAndLimits(t *testing.T) {
	if q, err := firstResult(t, ParseWiktionaryProverbs(wiktionaryFixture, nil, nil)); err == nil || q != (corpus.Quote{}) {
		t.Fatalf("nil simplifier: %+v, %v", q, err)
	}
	simp := tatoebaSimplifier(t)
	missing := t.TempDir() + "/missing"
	if _, err := firstResult(t, ParseWiktionaryProverbs(missing, simp, nil)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing file: %v", err)
	}
	if rows := quoteRows(t, ParseWiktionaryProverbs(missing, simp, new(0))); len(rows) != 0 {
		t.Fatalf("zero limit: %v", rows)
	}
	path := writeInput(t, "bad.jsonl.gz", "\x1f\x8b")
	if _, err := firstResult(t, ParseWiktionaryProverbs(path, simp, nil)); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated gzip: %v", err)
	}
	old := kaikkiLineLimit
	t.Cleanup(func() { kaikkiLineLimit = old })
	kaikkiLineLimit = 128
	const good = `{"lang_code":"zh","pos":"proverb","word":"星","categories":["Mandarin proverbs"],"senses":[{"glosses":["star"]}]}`
	path = writeInput(t, "long.jsonl", good+"\n"+strings.Repeat(" ", 129))
	if rows := quoteRows(t, ParseWiktionaryProverbs(path, simp, new(1))); len(rows) != 1 {
		t.Fatalf("limit before oversized line: %v", rows)
	}
	if _, err := firstResult(t, ParseWiktionaryProverbs(path, simp, nil)); err != nil {
		t.Fatalf("early break before oversized line: %v", err)
	}
	path = writeInput(t, "long.jsonl", "\n"+strings.Repeat(" ", 129))
	if _, err := firstResult(t, ParseWiktionaryProverbs(path, simp, nil)); err == nil || !strings.Contains(err.Error(), path+": line 2 exceeds 128 bytes") {
		t.Fatalf("line limit: %v", err)
	}
}
