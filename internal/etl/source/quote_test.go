// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bytes"
	"compress/gzip"
	"log/slog"
	"strconv"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
)

func TestQuoteGzip(t *testing.T) {
	var member bytes.Buffer
	if err := gzip.NewWriter(&member).Close(); err != nil {
		t.Fatal(err)
	}
	simp := tatoebaSimplifier(t)
	for name, parse := range map[string]func(string) corpus.Quotes{
		"cedict.txt.gz":     func(path string) corpus.Quotes { return ParseCEDICTQuotes(path, nil) },
		"proverbs.jsonl.gz": func(path string) corpus.Quotes { return ParseWiktionaryProverbs(path, simp, nil) },
	} {
		t.Run(name, func(t *testing.T) {
			path := writeInput(t, name, "")
			if q, err := firstResult(t, parse(path)); err == nil || q != (corpus.Quote{}) || !strings.Contains(err.Error(), path) {
				t.Fatalf("zero-byte gzip: %+v, %v", q, err)
			}
			if rows := quoteRows(t, parse(writeInput(t, name, member.String()))); len(rows) != 0 {
				t.Fatalf("empty gzip member yielded %v", rows)
			}
		})
	}
}

func TestQuoteSummaries(t *testing.T) {
	var log bytes.Buffer
	old := slog.Default()
	t.Cleanup(func() { slog.SetDefault(old) })
	slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
	for name, stream := range map[string]corpus.Quotes{
		"CC-CEDICT":  ParseCEDICTQuotes("../testdata/upstream/cedict.txt", nil),
		"Wiktionary": ParseWiktionaryProverbs(wiktionaryFixture, tatoebaSimplifier(t), nil),
	} {
		log.Reset()
		if _, err := firstResult(t, stream); err != nil || log.Len() != 0 {
			t.Fatalf("%s early stop: %v, log %q", name, err, log.String())
		}
		kept := len(quoteRows(t, stream))
		summary := log.String()
		if strings.Count(summary, "level=INFO") != 1 || !strings.Contains(summary, name) ||
			!strings.Contains(summary, "kept="+strconv.Itoa(kept)+" ") || !strings.Contains(summary, "duplicate=1") {
			t.Errorf("%s summary: %q", name, summary)
		}
	}
}

func TestQuoteProfanity(t *testing.T) {
	for _, s := range []string{
		"Don't shit where you eat.", "to bitch endlessly", "FUCKING hell", "piss off", "a whore",
		"sexual", "sexually", "actual sex", "Sex-crazy!", "prostitute", "prostitution", "brothel", "brothels",
		"obscene", "lust", "lusts", "lustful", "lusting",
		"to talk bullshit", "horseshit", "motherfucker", "arsehole", "a whorehouse", "whoring",
		"he lusted after power", "to gaze lustfully", "to hurl obscenities", "obscenity", "obscenely rich",
	} {
		if !quoteProfaneEN.MatchString(s) {
			t.Errorf("%q was not flagged", s)
		}
	}
	for _, s := range []string{
		"Every cock crows on its own dunghill.", "An ass in a lion's skin.", "Dickens", "bastion", "passing",
		"the fairer sex", "lustrous", "licentious", "luster", "lusty", "wanderlust", "shiitake", "Scunthorpe",
	} {
		if quoteProfaneEN.MatchString(s) {
			t.Errorf("%q was flagged", s)
		}
	}
	for _, s := range []string{"嘴馋屄浪，早晚上当", "他妈的", "狗改不了吃屎", "尿", "屁", "婊", "嫖", "娼", "茅坑", "茅房"} {
		if !quoteProfaneZH.MatchString(s) {
			t.Errorf("%q was not flagged", s)
		}
	}
	if quoteProfaneZH.MatchString("乐而不淫") {
		t.Error("乐而不淫 was flagged")
	}

	// A profane clause loses to a clean one; a profane-only entry has no gloss.
	if got := cedictEnglish("(idiom) to bitch endlessly; to complain without end", corpus.CategoryIdiom); got != "to complain without end" {
		t.Errorf("CC-CEDICT clean clause = %q", got)
	}
	if got := cedictEnglish("(idiom) to bitch endlessly", corpus.CategoryIdiom); got != "" {
		t.Errorf("CC-CEDICT profane-only = %q", got)
	}
	if got := cedictEnglish("(idiom) lustful; keep this", corpus.CategoryIdiom); got != "keep this" {
		t.Errorf("CC-CEDICT clean clause = %q", got)
	}
	const entry = `{"pos":"proverb","lang_code":"zh","word":"甲乙","categories":["Mandarin proverbs"],"senses":[` +
		`{"tags":["vulgar"],"glosses":["a vulgar sense"]},{"tags":["derogatory"],"glosses":["a derogatory sense"]},` +
		`{"glosses":["Don't shit where you eat.","a brothel"]},{"glosses":["keep this"]}]}`
	e, err := decodeWiktionaryProverb([]byte(entry))
	if err != nil || e == nil {
		t.Fatalf("decode: %v", err)
	}
	if got := e.english("甲乙"); got != "Keep this." {
		t.Errorf("Wiktionary gloss = %q", got)
	}
}
