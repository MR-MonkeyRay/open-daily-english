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
	want := wiktionaryCounts{kept: 7, notMandarin: 1, noGloss: 1, ambiguousChinese: 1, duplicate: 1}
	if err != nil || counts != want || len(got) != want.kept {
		t.Fatalf("got %+v, %v, %v; want %+v", counts, got, err, want)
	}
	// A canonical form beats an alternative. A Wu form alone falls back to
	// conversion, preserving punctuation and spaces.
	if got[0].ZH != "细发知风" || got[1].ZH != "风起,  龙醒" || got[2].ZH != "月照静水" || got[3].ZH != "石上生诗" ||
		got[4].EN != "Morning grows through hardship; evening rests in ease." ||
		got[5].EN != "Every day is a good day." || got[6].EN != "Wind crosses above the bridge, water passes below." {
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
{"pos":"proverb","lang_code":"zh","word":"茅坑","categories":["Mandarin proverbs"],"senses":[{"glosses":["filtered headword"]}]}
{"pos":"proverb","lang_code":"zh","word":"龍","categories":["Chinese proverbs"],"forms":[{"form":"替","tags":["alternative"]},{"form":"異","tags":["Cantonese","Simplified-Chinese"]},{"form":"另","tags":["Simplified-Chinese","Hakka"]},{"form":"小龙","tags":["Simplified-Chinese"]}],"senses":[{"categories":["Cantonese proverbs",{"name":"Cantonese proverbs","name":"Mandarin proverbs"}],"glosses":["a little dragon"]}]}`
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
		{"glosses":["  Short FOR something","ALTERNATIVE form of another","AbBreviation of a title","sEe\tabove",
			"Used to warn the greedy","describes a river town","Refers to spring","said of old friends","; a stray variant",
			"  (évery day)\n  see　the [old]  moon; keep sb company  ","later gloss"]},
		{"glosses":["later sense"]}]}`
	entry, err := decodeWiktionaryProverb([]byte(input))
	if err != nil || entry == nil {
		t.Fatalf("decode: %+v, %v", entry, err)
	}
	if got := entry.english("甲"); got != "A stray variant." {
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
		"see the opportunity and act; act now":             "See the opportunity and act.",
	} {
		entry.Senses[0].Glosses = []string{gloss}
		if got := entry.english("甲"); got != want {
			t.Errorf("format %q = %q, want %q", gloss, got, want)
		}
	}
}

func TestWiktionarySenseEligibility(t *testing.T) {
	const input = `{"pos":"proverb","lang_code":"zh","word":"甲","categories":["Mandarin proverbs"],"senses":[
		{"categories":["Cantonese proverbs"],"glosses":["wrong Cantonese gloss"]},
		{"glosses":["entry-level Mandarin gloss"]},
		{"categories":["Hokkien proverbs","Mandarin proverbs"],"glosses":["also explicitly Mandarin"]}]}`
	entry, err := decodeWiktionaryProverb([]byte(input))
	if err != nil || entry == nil {
		t.Fatalf("decode: %+v, %v", entry, err)
	}
	if got := entry.english("甲"); got != "Entry-level Mandarin gloss." {
		t.Fatalf("eligible gloss = %q", got)
	}
	entry.Senses = entry.Senses[2:]
	if got := entry.english("甲"); got != "Also explicitly Mandarin." {
		t.Fatalf("explicit Mandarin gloss = %q", got)
	}
}

func TestWiktionarySemicolonsAndLiterals(t *testing.T) {
	entry, err := decodeWiktionaryProverb([]byte(`{"pos":"proverb","lang_code":"zh","word":"甲","categories":["Mandarin proverbs"],"senses":[{"glosses":["placeholder"]}]}`))
	if err != nil || entry == nil {
		t.Fatalf("decode: %+v, %v", entry, err)
	}
	for _, tc := range []struct{ zh, gloss, want string }{
		{"国有国法，家有家规", "A country has its laws and a family its rules; One must do things according to rules and established practice.",
			"A country has its laws and a family its rules. One must do things according to rules and established practice."},
		{"甲，乙", "listen!; Then act", "Listen! Then act."},
		{"甲，乙", "ready?; Take care", "Ready? Take care."},
		{"甲，乙", "go now.; Be quick", "Go now. Be quick."},
		{"甲，乙", "first; USA", "First; USA."},
		{"甲，乙", "first; A second", "First. A second."},
		{"甲，乙", "Go now!; I will follow.", "Go now! I will follow."},
		{"甲，乙", `He said, "Listen!"; Then act`, `He said, "Listen!" Then act.`},
		{"甲，乙", "Wait…; Then act", "Wait… Then act."},
		// A lowercase rendering cannot continue a finished sentence.
		{"甲，乙", "Every cloud has a silver lining. / Alt; sunshine follows rain.", "Every cloud has a silver lining."},
		// Only a top-level slash separates renderings.
		{"甲", "Even a wise person (scholar / sage) makes mistakes.", "Even a wise person (scholar / sage) makes mistakes."},
		{"甲", "“yes / no” is not enough", "“Yes / no” is not enough."},
		{"甲", "first (a / b...)", ""},
		{"甲", "Every cloud has a silver lining. / A setback may turn out to be a blessing in disguise.", "Every cloud has a silver lining."},
		{"甲，乙", "first / other / more; second / another", "First; second."},
		{"甲", "either/or", "Either/or."},
		{"甲", "Even though a husband and wife were originally birds from the same forest (...when adversity strikes, they fly in separate directions)", ""},
		{"甲，乙", "first; (opening...) second", "First."},
		{"甲，乙", "first (…completion); second", "Second."},
		{"甲，乙", "first (opening…); second", "Second."},
		{"生于忧患，死于安乐", "Life springs from sorrow and calamity; death comes from ease and pleasure.", "Life springs from sorrow and calamity; death comes from ease and pleasure."},
		{"一石二鸟", "kill two birds with one stone; accomplish two things at once", "Kill two birds with one stone."},
		{"甲，乙", "first rendering; second rendering; third rendering", "First rendering."},
		{"甲，乙", "first rendering; used to explain it", "First rendering."},
		{"甲，乙", "first rendering; mention of 龍", "First rendering."},
		{"上有天堂，下有苏杭", "Above, there is heaven, below, there is Suzhou and Hangzhou; this phrase praises the virtues of these two cities", "Above, there is heaven, below, there is Suzhou and Hangzhou."},
		{"甲，乙", "first (compare: one; two); second", "First (compare: one; two); second."},
		{"甲，乙", `first "one; two"; second`, `First "one; two"; second.`},
		{"甲，乙", "‘don't split; stay together’; second", "‘Don't split; stay together’; second."},
		{"甲，乙", "lit. literal words; natural rendering", "Natural rendering."},
		{"甲", "literally only literal words", "Only literal words."},
		{"甲", "lit. first literal; literally second literal", "First literal."},
	} {
		entry.Senses[0].Glosses = []string{tc.gloss}
		if got := entry.english(tc.zh); got != tc.want {
			t.Errorf("%q / %q = %q, want %q", tc.zh, tc.gloss, got, tc.want)
		}
	}
}

func TestWiktionaryForms(t *testing.T) {
	const row = `{"pos":"proverb","lang_code":"zh","word":"龍","categories":["Mandarin proverbs"],"forms":[
		{"form":"\u0007","tags":["Simplified-Chinese"]},
		{"form":"方言龙","tags":["Simplified-Chinese","Min-Dong"]},
		{"form":"旧龙","tags":["Simplified-Chinese","dated"]},
		{"form":"另龙","tags":["Simplified-Chinese","alternative"]},
		{"form":"官龙","raw_tags":["simp. ("],"tags":["Mandarin"]}],"senses":[{"glosses":["dragon"]}]}`
	entry, err := decodeWiktionaryProverb([]byte(row))
	if err != nil || entry == nil {
		t.Fatalf("decode: %+v, %v", entry, err)
	}
	if got, ok := entry.chinese(tatoebaSimplifier(t)); !ok || got != "官龙" {
		t.Fatalf("canonical raw_tags Mandarin form = %q, %v", got, ok)
	}
	entry.Forms = entry.Forms[:4]
	if got, ok := entry.chinese(tatoebaSimplifier(t)); !ok || got != "另龙" {
		t.Fatalf("alternative form = %q, %v", got, ok)
	}

	const rawTag = `{"pos":"proverb","lang_code":"zh","word":"一日一蘋果，醫生遠離我","categories":["Mandarin proverbs"],"forms":[{"form":"方言苹果","raw_tags":["simp. ("],"tags":["Hokkien"]},{"form":"一日一苹果，医生远离我","raw_tags":["simp. ("]}],"senses":[{"glosses":["an apple a day keeps the doctor away"]}]}`
	entry, err = decodeWiktionaryProverb([]byte(rawTag))
	if err != nil || entry == nil {
		t.Fatalf("decode raw_tags form: %+v, %v", entry, err)
	}
	if got, ok := entry.chinese(tatoebaSimplifier(t)); !ok || got != "一日一苹果，医生远离我" {
		t.Fatalf("raw_tags simplified form = %q, %v", got, ok)
	}
}

func TestWiktionaryEmptyKeyAndControls(t *testing.T) {
	input := `{"pos":"proverb","lang_code":"zh","word":"\u0007！","categories":["Mandarin proverbs"],"senses":[{"glosses":["empty key"]}]}` + "\n" +
		`{"pos":"proverb","lang_code":"zh","word":"星\u0007光","categories":["Mandarin proverbs"],"senses":[{"alt_of":[],"form_of":null,"glosses":["star\u0007light"]}]}` + "\n" +
		`{"pos":"proverb","lang_code":"zh","word":"月光","categories":["Mandarin proverbs"],"senses":[{"alt_of":null,"glosses":["moonlight"]}]}`
	rows := quoteRows(t, ParseWiktionaryProverbs(writeInput(t, "controls.jsonl", input), tatoebaSimplifier(t), nil))
	if len(rows) != 2 || rows[0]["zh"] != "星光" || rows[0]["en"] != "Starlight." || rows[1]["en"] != "Moonlight." {
		t.Fatalf("control stripping and falsy lexical fields: %v", rows)
	}
}

func TestWiktionaryDialectTags(t *testing.T) {
	if wiktionaryDialect("Mandarin") {
		t.Fatal("Mandarin form was rejected as dialectal")
	}
	for _, tag := range []string{"dialectal", "regional", "Min-Dong", "Eastern-Min", "Southern-Min", "Hainanese",
		"Sichuanese", "Beijing", "Northeastern-Mandarin", "Southwestern-Mandarin", "Taiwanese-Hokkien", "Teochew"} {
		if !wiktionaryDialect(tag) {
			t.Errorf("dialect/regional tag %q was accepted", tag)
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
		`{"lang_code":1,"pos":"proverb"}`,
		`{"lang_code":"zh","pos":1}`,
		`{"lang_code":"zh","pos":"proverb","categories":[{"name":1}]}`,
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
