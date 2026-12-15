// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package quotemerge_test

import (
	"bytes"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/quotemerge"
)

func TestENKey(t *testing.T) {
	for _, tc := range []struct{ en, want string }{
		{"", ""},
		{" \t—☆！ • + $ ", ""},
		{"  ＴＨＥ\tﬁrst\nＣＡＦＥ\u0301　", "the first café"},
		{"“Don’t” ‘stop’—now!", "dont stop now"},
		{"\"Don't\" 'stop'-now!", "dont stop now"},
		{"Donʼt stop – now!", "dont stop now"},
		{"Excellence, then,\u2060—is a habit/custom", "excellence then is a habit custom"},
		{"well-known", "well known"},
		{"Where there's a will, there's a way.", "where theres a will theres a way"},
		{"Where there is a will there's a way", "where there is a will theres a way"},
		{"Favour COLOUR Honour labour neighbour behaviour", "favor color honor labor neighbor behavior"},
		{"humour rumour harbour valour vigour armour endeavour savour", "humor rumor harbor valor vigor armor endeavor savor"},
		{"centre theatre metre grey travelled travelling", "center theater meter gray traveled traveling"},
		{"realise recognise organise apologise criticise", "realize recognize organize apologize criticize"},
		{"favoured colours honoured neighbours centred theatres metres", "favored colors honored neighbors centered theaters meters"},
		{"realised recognises organised apologised criticises", "realized recognizes organized apologized criticizes"},
		{"devour colourful disorganised", "devour colourful disorganised"},
	} {
		if got := quotemerge.ENKey(tc.en); got != tc.want {
			t.Errorf("ENKey(%q) = %q, want %q", tc.en, got, tc.want)
		}
	}
}

func source(name string, quotes ...corpus.Quote) quotemerge.Source {
	return quotemerge.Source{Name: name, Quotes: corpus.Slice(quotes)}
}

func checkQuotes(t *testing.T, stream corpus.Quotes, want ...corpus.Quote) {
	t.Helper()
	var got []corpus.Quote
	for q, err := range stream {
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, q)
	}
	if !slices.Equal(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

func TestMergePrecedence(t *testing.T) {
	idiom := corpus.Quote{EN: "Good things take time.", ZH: "　Ａ，大器晚成。", KeyZH: true}
	other := corpus.Quote{EN: "Rome was not built in a day.", ZH: "A大器晚成"}
	for _, tc := range []struct {
		name          string
		first, second corpus.Quote
		drop          bool
	}{
		{"zh", corpus.Quote{EN: "Be brave.", ZH: "勇敢。"}, corpus.Quote{EN: "Have courage.", ZH: "勇 敢!"}, true},
		{"en", corpus.Quote{EN: "Honour isn’t cheap.", ZH: "甲"}, corpus.Quote{EN: "HONOR isn't cheap", ZH: "乙"}, true},
		{"near", corpus.Quote{EN: "The early bird catches the worm.", ZH: "甲"}, corpus.Quote{EN: "An early bird catches a worm.", ZH: "乙"}, true},
		{"shared gloss", idiom, corpus.Quote{EN: idiom.EN, ZH: "欲速则不达", KeyZH: true}, false},
		{"gloss before English", idiom, corpus.Quote{EN: idiom.EN, ZH: "乙"}, false},
		{"gloss after English", corpus.Quote{EN: idiom.EN, ZH: "乙"}, idiom, false},
		{"idiom first zh collision", idiom, other, true},
		{"English first zh collision", other, idiom, true},
		{"empty zh keys", corpus.Quote{EN: "Yes!", ZH: "。"}, corpus.Quote{EN: "No?", ZH: "！"}, false},
		// quote_hash lowercases, so the Chinese key must too.
		{"zh Latin case", corpus.Quote{EN: "Going Dutch.", ZH: "AA制", KeyZH: true}, corpus.Quote{EN: "Split the bill.", ZH: "aa制", KeyZH: true}, true},
		{"zh format characters", corpus.Quote{EN: "Be brave.", ZH: "勇敢"}, corpus.Quote{EN: "Have courage.", ZH: "勇\u200b敢\ufeff"}, true},
		{"negation is not near", corpus.Quote{EN: "Smooth seas do not make skillful sailors.", ZH: "甲"},
			corpus.Quote{EN: "Smooth seas make skillful sailors.", ZH: "乙"}, false},
		{"double negation is positive", corpus.Quote{EN: "Smooth seas make skillful sailors.", ZH: "甲"},
			corpus.Quote{EN: "Smooth seas never fail to make skillful sailors, not ever.", ZH: "乙"}, false},
		{"same polarity is near", corpus.Quote{EN: "Smooth seas do not make skillful sailors.", ZH: "甲"},
			corpus.Quote{EN: "Smooth seas do not make very skillful sailors.", ZH: "乙"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.first.Source = "seed"
			tc.first.Attribution = "original attribution"
			stream := quotemerge.Merge(source("seed", tc.first), source("upstream", tc.second))
			want := []corpus.Quote{tc.first}
			if !tc.drop {
				want = append(want, tc.second)
			}
			checkQuotes(t, stream, want...)
		})
	}
}

func TestNearMatches(t *testing.T) {
	for _, tc := range []struct {
		name, first, second string
		drop                bool
	}{
		{"below 4/5", "red blue green gold black pink white", "red blue green gold black pink white gray brown", false},
		{"exactly 4/5", "red blue green gold", "gold green blue red white", true},
		{"both have extra words", "red blue green gold black pink white gray brown", "red blue green gold black pink white gray purple", true},
		{"three of four", "red blue green", "green gold red blue", false},
		{"three after stopwords", "red blue green", "the green is in your red blue", true},
		{"two distinct", "red blue red", "blue red blue", false},
		{"equivalent negations", "Never look a gift horse in the mouth.", "Don't look a gift horse in the mouth.", true},
		{"negation below minimum", "never look back", "look back never", false},
		{"negation excluded from Jaccard", "never red blue green", "never red blue green gold", false},
		{"opposite polarity", "never red blue green", "red blue green", false},
		{"two negations", "never red blue green never", "red blue green", true},
		{"stopwords below minimum", "a red in the blue", "blue is red", false},
		{"repetitions count once", "red blue green", "red red red blue yellow", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			first := corpus.Quote{EN: tc.first, ZH: "甲"}
			second := corpus.Quote{EN: tc.second, ZH: "乙"}
			want := []corpus.Quote{first}
			if !tc.drop {
				want = append(want, second)
			}
			checkQuotes(t, quotemerge.Merge(source("one", first, second)), want...)
		})
	}
}

func mergeLogs(t *testing.T, level slog.Level) *bytes.Buffer {
	t.Helper()
	var logs bytes.Buffer
	prior := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: level})))
	t.Cleanup(func() { slog.SetDefault(prior) })
	return &logs
}

func TestMergeBlocklist(t *testing.T) {
	logs := mergeLogs(t, slog.LevelInfo)
	first := corpus.Quote{EN: "First.", ZH: "甲"}
	last := corpus.Quote{EN: "Last.", ZH: "乙"}
	checkQuotes(t, quotemerge.Merge(
		source("seed", first, corpus.Quote{EN: last.EN, ZH: " 国有难，回必乱。 "}),
		source("upstream", corpus.Quote{EN: first.EN, ZH: "国有难回必乱"},
			corpus.Quote{EN: "Another.", ZH: "牡丹花下死, 做鬼也风流！", KeyZH: true, Category: corpus.CategoryIdiom}, last),
	), first, last)
	const want = "seed: kept=1 dropped(empty=0 blocked=1 zh=0 variant=0 en=0 near=0); " +
		"upstream: kept=1 dropped(empty=0 blocked=2 zh=0 variant=0 en=0 near=0)"
	if !strings.Contains(logs.String(), want) {
		t.Errorf("expected %q in %q", want, logs.String())
	}
}

func TestMergePublisherEnglishKeys(t *testing.T) {
	logs := mergeLogs(t, slog.LevelInfo)
	// ENKey uses simple lowercase, but the publisher expands İ to i + U+0307.
	first := corpus.Quote{EN: "İstanbul is far away", ZH: "甲"}
	other := corpus.Quote{EN: "i\u0307stanbul is far away", ZH: "乙"}
	gloss := corpus.Quote{EN: "!!!", ZH: "丙", KeyZH: true}
	checkQuotes(t, quotemerge.Merge(source("Tatoeba",
		corpus.Quote{EN: "!!!", ZH: first.ZH},
		corpus.Quote{EN: "!!!", ZH: other.ZH},
		first, other), source("idioms", gloss)), first, gloss)
	const want = "Tatoeba: kept=1 dropped(empty=2 blocked=0 zh=0 variant=0 en=1 near=0)"
	if !strings.Contains(logs.String(), want) {
		t.Errorf("expected %q in %q", want, logs.String())
	}
}

func TestMergeOrderAndSummary(t *testing.T) {
	logs := mergeLogs(t, slog.LevelInfo)
	first := corpus.Quote{EN: "Red blue green gold", ZH: "甲"}
	second := corpus.Quote{EN: "Honour", ZH: "乙"}
	third := corpus.Quote{EN: "Patience", ZH: "丙"}
	fourth := corpus.Quote{EN: "Courage", ZH: "丁"}
	// Dropped records must not reserve the keys of third and fourth, or
	// cause a transitive near match with fifth (4/6 shared with first).
	fifth := corpus.Quote{EN: "Red blue green gold black white", ZH: "戊"}
	stream := quotemerge.Merge(
		source("seed", first, second),
		source("empty"),
		source("upstream",
			corpus.Quote{EN: third.EN, ZH: first.ZH}, third,
			corpus.Quote{EN: second.EN, ZH: fourth.ZH}, fourth,
			corpus.Quote{EN: "Red blue green gold black", ZH: fifth.ZH}),
		source("last", fifth),
	)
	checkQuotes(t, stream, first, second, third, fourth, fifth)
	const want = "seed: kept=2 dropped(empty=0 blocked=0 zh=0 variant=0 en=0 near=0); empty: kept=0 dropped(empty=0 blocked=0 zh=0 variant=0 en=0 near=0); " +
		"upstream: kept=2 dropped(empty=0 blocked=0 zh=1 variant=0 en=1 near=1); last: kept=1 dropped(empty=0 blocked=0 zh=0 variant=0 en=0 near=0)"
	if strings.Count(logs.String(), "\n") != 1 || !strings.Contains(logs.String(), want) {
		t.Errorf("expected one summary containing %q, got %q", want, logs.String())
	}
}

func TestMergeStopsOnError(t *testing.T) {
	boom := errors.New("bad input")
	first := corpus.Quote{EN: "One", ZH: "一"}
	middle := quotemerge.Source{Name: "classics", Quotes: func(yield func(corpus.Quote, error) bool) {
		yield(corpus.Quote{}, boom)
	}}
	last := quotemerge.Source{Name: "last", Quotes: func(func(corpus.Quote, error) bool) {
		t.Fatal("read past the failing source")
	}}
	var got []corpus.Quote
	var failure error
	for q, err := range quotemerge.Merge(source("seed", first), middle, last) {
		if err != nil {
			if q != (corpus.Quote{}) || failure != nil {
				t.Fatalf("unexpected error record: %+v, %v", q, err)
			}
			failure = err
			continue
		}
		got = append(got, q)
	}
	if !slices.Equal(got, []corpus.Quote{first}) || !errors.Is(failure, boom) || !strings.Contains(failure.Error(), middle.Name) {
		t.Errorf("expected first quote then named error wrapping boom, got %+v, %v", got, failure)
	}
}

func TestMergeConsumerStops(t *testing.T) {
	first := corpus.Quote{EN: "One", ZH: "一"}
	seed := quotemerge.Source{Name: "seed", Quotes: func(yield func(corpus.Quote, error) bool) {
		if yield(first, nil) {
			t.Fatal("read past consumer break")
		}
	}}
	last := quotemerge.Source{Name: "last", Quotes: func(func(corpus.Quote, error) bool) {
		t.Fatal("started another source after break")
	}}
	var got corpus.Quote
	for q, err := range quotemerge.Merge(seed, last) {
		if err != nil {
			t.Fatal(err)
		}
		got = q
		break
	}
	if got != first {
		t.Errorf("got %+v, want first quote", got)
	}
}

// Records the publisher would skip must not claim keys that a later, complete
// record needs.
func TestMergeSkipsUnpublishableRecords(t *testing.T) {
	complete := corpus.Quote{EN: "Still waters run deep.", ZH: "静水流深。"}
	stream := quotemerge.Merge(
		source("broken",
			corpus.Quote{EN: " ", ZH: complete.ZH},
			corpus.Quote{EN: complete.EN, ZH: "\u3000"},
			corpus.Quote{EN: "Punctuation only.", ZH: "！？", KeyZH: true}),
		quotemerge.Source{Name: "disabled"},
		source("upstream", complete, corpus.Quote{EN: "Another.", ZH: "！？", KeyZH: true}),
	)
	checkQuotes(t, stream, complete)
}

func TestMergeChineseVariants(t *testing.T) {
	logs := mergeLogs(t, slog.LevelDebug)
	for _, tc := range []struct {
		first, second                 string
		firstKind, secondKind         string
		firstKeyZH, secondKeyZH, drop bool
	}{
		{"三人行，则必有我师", "三人行，必有我师", corpus.CategoryQuote, corpus.CategoryProverb, true, true, true},
		{"知己知彼，百战不殆", "知彼知己，百战不殆", corpus.CategoryProverb, corpus.CategoryQuote, false, false, true},
		{"说曹操，曹操就到。", "说曹操，曹操到", corpus.CategoryProverb, corpus.CategoryProverb, false, true, true},
		{"心有余而力不足。", "心有余，力不足", corpus.CategoryQuote, corpus.CategoryProverb, true, false, true},
		{"一口吃个胖子", "一口吃不成胖子", corpus.CategoryProverb, corpus.CategoryProverb, true, true, false},
		{"甲乙丙甲", "丙乙甲丙", corpus.CategoryQuote, corpus.CategoryQuote, true, true, false},
		{"甲乙丙丁", "丁丙乙甲", corpus.CategoryIdiom, corpus.CategoryIdiom, true, true, false},
		{"甲乙丙丁", "丁丙乙甲", corpus.CategoryIdiom, corpus.CategoryQuote, true, false, false},
		{"甲乙丙丁", "丁丙乙甲", corpus.CategoryQuote, corpus.CategoryIdiom, false, true, false},
	} {
		logs.Reset()
		first := corpus.Quote{ZH: tc.first, EN: "Original.", Category: tc.firstKind, KeyZH: tc.firstKeyZH}
		second := corpus.Quote{ZH: tc.second, EN: "Another translation.", Category: tc.secondKind, KeyZH: tc.secondKeyZH}
		stream := quotemerge.Merge(source("one", first), source("two", second))
		if !tc.drop {
			checkQuotes(t, stream, first, second)
			continue
		}
		checkQuotes(t, stream, first)
		if !strings.Contains(logs.String(), "level=DEBUG") || !strings.Contains(logs.String(), "dropped_zh="+tc.second+" kept_zh="+tc.first) ||
			!strings.Contains(logs.String(), "variant=1") {
			t.Errorf("missing variant log: %s", logs.String())
		}
	}
}

func TestMergeVariants(t *testing.T) {
	logs := mergeLogs(t, slog.LevelDebug)
	idiom := func(zh, en string) corpus.Quote {
		return corpus.Quote{ZH: zh, EN: en, KeyZH: true, Category: corpus.CategoryIdiom}
	}
	first := idiom("温故知新", "to review the old and know the new")
	arrogant := idiom("目空一切", "arrogant")
	// Same gloss, different characters: a different idiom.
	other := idiom("趾高气扬", "arrogant")
	// Similar characters, different gloss: kept.
	friends := idiom("温故知旧", "to cherish old friends")
	// Below half: 2 shared of 7 combined characters.
	distant := idiom("温和新篇章", "to review the old and know the new")
	checkQuotes(t, quotemerge.Merge(
		source("first", first, arrogant),
		source("second",
			// Half or more of the combined characters are shared: variants,
			// even when the gloss differs in case and punctuation.
			idiom("温故而知新", "To review the old and know the new."),
			idiom("新故知温", "to review the old and know the new"),
			other, friends,
			// An English-keyed proverb with a different Chinese key is
			// checked the same way.
			corpus.Quote{ZH: "目空一切啊。", EN: "Arrogant!", Category: corpus.CategoryProverb},
			distant),
	), first, arrogant, other, friends, distant)
	const want = `dropped_zh=温故而知新 kept_zh=温故知新 en_key="to review the old and know the new"`
	if !strings.Contains(logs.String(), "level=DEBUG") || !strings.Contains(logs.String(), want) {
		t.Errorf("expected debug log with %q, got %q", want, logs.String())
	}
	if summary := "second: kept=3 dropped(empty=0 blocked=0 zh=0 variant=3 en=0 near=0)"; !strings.Contains(logs.String(), summary) {
		t.Errorf("expected summary %q, got %q", summary, logs.String())
	}
}

func TestMergeVariantThreshold(t *testing.T) {
	idiom := func(zh string) corpus.Quote {
		return corpus.Quote{ZH: zh, EN: "same gloss", KeyZH: true, Category: corpus.CategoryIdiom}
	}
	// An English-keyed record claims the gloss for later Chinese-keyed ones.
	english := corpus.Quote{ZH: "甲乙丙。", EN: "Same gloss!", Category: corpus.CategoryProverb}
	half := idiom("甲乙丁")   // 2 shared of 4 combined: exactly half, a variant.
	below := idiom("甲乙戊己") // 2 shared of 5 combined: kept.
	checkQuotes(t, quotemerge.Merge(source("first", english), source("second", half, below)), english, below)
}
