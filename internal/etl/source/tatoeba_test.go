// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
)

func tatoebaFixtures(suffix string) TatoebaPaths {
	const dir = "../testdata/upstream/tatoeba/"
	return TatoebaPaths{
		Tags:         dir + "eng_tags" + suffix,
		Links:        dir + "eng-cmn_links" + suffix,
		CmnSentences: dir + "cmn_sentences_detailed" + suffix,
		EngSentences: dir + "eng_sentences_detailed" + suffix,
	}
}

func tatoebaSimplifier(t *testing.T) *Simplifier {
	t.Helper()
	simp, err := LoadCEDICTSimplifier("../testdata/upstream/cedict.txt")
	if err != nil {
		t.Fatal(err)
	}
	return simp
}

func TestTatoebaTags(t *testing.T) {
	var tags strings.Builder
	for i, tag := range []string{
		"proverb", "proverb-like", "saying", "proverb (universal)", "translated proverb", "translated-proverb", "Japanese proverb",
		"anti-proverb", "proverb parody", "proverbial phrase", "Proverbs 31:10", "nonproverb", "@delete",
	} {
		fmt.Fprintf(&tags, "%d\t  %s　\n", i+1, strings.ToUpper(tag))
	}
	excluded := []string{"@change", "@check", "@check translation", "@delete", "@duplicate",
		"@needs native check", "@neologism", "@not a sentence", "@wrong translation"}
	for i, tag := range excluded {
		id := i + 20
		fmt.Fprintf(&tags, "%d\t %s \n%d\tproverb\n%d\tsaying\n", id, strings.ToUpper(tag), id, id)
	}
	tags.WriteString("30\tproverb\n30\t@delete\n30\t@change\n")
	var counts tatoebaCounts
	got, err := tatoebaCandidates(writeInput(t, "tags.tsv", tags.String()), &counts)
	if err != nil {
		t.Fatal(err)
	}
	if ids := slices.Sorted(maps.Keys(got)); !slices.Equal(ids, []uint64{1, 2, 3, 4, 5, 6, 7}) || counts.excludedTag != len(excluded)+1 {
		t.Fatalf("candidate IDs = %v, excluded = %d", ids, counts.excludedTag)
	}
}

func TestTatoebaMeta(t *testing.T) {
	for _, term := range []string{"proverb", "SAYING", "Adage", "maxim"} {
		for _, suffix := range []string{"", "s"} {
			if !tatoebaMeta.MatchString("Read these " + term + suffix + ".") {
				t.Errorf("missed %s%s", term, suffix)
			}
		}
	}
	for _, text := range []string{"A proverbial storm.", "Maximize the day.", "No gainsaying it."} {
		if tatoebaMeta.MatchString(text) {
			t.Errorf("rejected %q", text)
		}
	}
}

func TestTatoebaStream(t *testing.T) {
	paths := tatoebaFixtures(".tsv")
	simp := tatoebaSimplifier(t)
	stream := ParseTatoebaProverbs(paths, simp)
	// Stop after one record, then consume the same stream from the beginning.
	first, err := firstResult(t, stream)
	if err != nil || first.Attribution != "Tatoeba #2 (Ada) & #25 (Mei) · CC BY 2.0 FR" {
		t.Fatalf("first record = %+v, %v", first, err)
	}
	if rows := quoteRows(t, stream); len(rows) != 3 || rows[0]["en"] != first.EN {
		t.Fatalf("second iteration = %v", rows)
	}
	var counts tatoebaCounts
	var got []corpus.Quote
	err = readTatoebaProverbs(paths, simp, &counts, func(q corpus.Quote, _ error) bool {
		got = append(got, q)
		return true
	})
	if err != nil {
		t.Fatal(err)
	}
	// #15 links to a missing translation, #16 has no link, and #19 is a tag
	// with neither a link nor an English sentence in the detailed export.
	want := tatoebaCounts{kept: 3, excludedTag: 1, metaSentence: 1, noChinese: 3, ambiguousChinese: 1}
	if counts != want || len(got) != want.kept {
		t.Fatalf("got %+v and %d quotes, want %+v", counts, len(got), want)
	}
	// #7 converts, but unchanged #25 beats it and the higher unchanged #100.
	if got[0] != first || got[0].ZH != "风过桥留。" {
		t.Fatalf("simplified preference: %+v", got[0])
	}
	// #8 is ambiguous; #30 is the lowest convertible ID, with no username.
	if got[1].ZH != "静夜闻龙息。" || got[1].Attribution != "Tatoeba #9 & #30 · CC BY 2.0 FR" {
		t.Fatalf("traditional fallback: %+v", got[1])
	}
	if got[2].EN != first.EN || got[2].ZH != first.ZH || got[2].Attribution != "Tatoeba #12 & #25 (Mei) · CC BY 2.0 FR" {
		t.Fatalf("duplicate text under a different ID: %+v", got[2])
	}
}

func TestTatoebaRuneLimits(t *testing.T) {
	en, zh := strings.Repeat("é", 200), strings.Repeat("星", 100)
	paths := TatoebaPaths{
		Tags:         writeInput(t, "tags.tsv", "1\tproverb\n2\tproverb\n3\tproverb\n"),
		Links:        writeInput(t, "links.tsv", "1\t4\n2\t4\n3\t5\n3\t6\n"),
		EngSentences: writeInput(t, "eng.tsv", "1\teng\t "+en+" \tA\tx\ty\n2\teng\t"+en+"é\tA\tx\ty\n3\teng\tShort\tA\tx\ty\n"),
		CmnSentences: writeInput(t, "cmn.tsv", "4\tcmn\t "+zh+" \t\tx\ty\n5\tcmn\t"+zh+"星\tB\tx\ty\n6\tcmn\t短\tB\tx\ty\n"),
	}
	// The length check follows selection: #6 cannot rescue oversized #5.
	var counts tatoebaCounts
	err := readTatoebaProverbs(paths, tatoebaSimplifier(t), &counts, func(q corpus.Quote, _ error) bool {
		if q.EN != en || q.ZH != zh || q.Attribution != "Tatoeba #1 (A) & #4 · CC BY 2.0 FR" {
			t.Errorf("unexpected quote: %+v", q)
		}
		return true
	})
	if err != nil || counts != (tatoebaCounts{kept: 1, overLength: 2}) {
		t.Fatalf("counts = %+v, error = %v", counts, err)
	}
}

func TestTatoebaMalformed(t *testing.T) {
	simp := tatoebaSimplifier(t)
	for _, tc := range []struct{ file, good, bad, want string }{
		{"tags", "2\tproverb", "2", "2 columns"},
		{"tags", "2\tproverb", "x\ttag", "ID"},
		{"links", "2\t25", "1\t2\t3", "2 columns"},
		{"links", "2\t25", "x\t25", "ID"},
		{"links", "2\t25", "999\tx", "cmn ID"},
		{"cmn", "25\tcmn\t文\t\tx\ty", "999\tcmn\t文\t\tx", "6 columns"},
		{"cmn", "25\tcmn\t文\t\tx\ty", "x\tcmn\t文\t\tx\ty", "ID"},
		{"cmn", "25\tcmn\t文\t\tx\ty", "999\teng\ttext\t\tx\ty", "language"},
		{"eng", "2\teng\ttext\t\tx\ty", "999\teng\ttext\t\tx\ty\tz", "6 columns"},
		{"eng", "2\teng\ttext\t\tx\ty", "x\teng\ttext\t\tx\ty", "ID"},
		{"eng", "2\teng\ttext\t\tx\ty", "999\tcmn\t文\t\tx\ty", "language"},
		{"eng", "2\teng\ttext\t\tx\ty", "999\teng\t\xff\t\tx\ty", "UTF-8"},
	} {
		t.Run(tc.file+"/"+tc.want, func(t *testing.T) {
			paths := tatoebaFixtures(".tsv")
			path := writeInput(t, tc.file+".tsv", tc.good+"\n"+tc.bad+"\n")
			switch tc.file {
			case "tags":
				paths.Tags = path
			case "links":
				paths.Links = path
			case "cmn":
				paths.CmnSentences = path
			case "eng":
				paths.EngSentences = path
			}
			q, err := firstResult(t, ParseTatoebaProverbs(paths, simp))
			if q != (corpus.Quote{}) || err == nil || !strings.Contains(err.Error(), path+": line 2") || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("quote = %+v, error = %v", q, err)
			}
		})
	}
}

func TestTatoebaErrors(t *testing.T) {
	paths := tatoebaFixtures(".tsv")
	if q, err := firstResult(t, ParseTatoebaProverbs(paths, nil)); err == nil || q != (corpus.Quote{}) {
		t.Fatalf("nil simplifier: %+v, %v", q, err)
	}
	simp := tatoebaSimplifier(t)
	paths.Tags = t.TempDir() + "/missing"
	if _, err := firstResult(t, ParseTatoebaProverbs(paths, simp)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing file: %v", err)
	}
	paths.Tags = writeInput(t, "bad.tsv.bz2", "not bzip2")
	if _, err := firstResult(t, ParseTatoebaProverbs(paths, simp)); err == nil || !strings.Contains(err.Error(), paths.Tags) {
		t.Fatalf("invalid bzip2: %v", err)
	}
	old := kaikkiLineLimit
	t.Cleanup(func() { kaikkiLineLimit = old })
	kaikkiLineLimit = 16
	paths.Tags = writeInput(t, "long.tsv", "2\tproverb\n3\t"+strings.Repeat("a", 15))
	if _, err := firstResult(t, ParseTatoebaProverbs(paths, simp)); err == nil || !strings.Contains(err.Error(), paths.Tags+": line 2 exceeds 16 bytes") {
		t.Fatalf("line limit: %v", err)
	}
}

func TestTidyChinese(t *testing.T) {
	for in, want := range map[string]string{
		"莠草易长， 恶习易染。":        "莠草易长，恶习易染。",
		"没有肮脏的爱情, 也没有美丽的监狱。": "没有肮脏的爱情，也没有美丽的监狱。",
		"甲,乙,丙,丁":            "甲，乙，丙，丁",
		"我叫 Tom , 你呢 ？":      "我叫 Tom , 你呢？",
		"1,000 元":            "1,000 元",
	} {
		if got := tidyChinese(in); got != want {
			t.Errorf("tidyChinese(%q) = %q, want %q", in, got, want)
		}
	}
}
