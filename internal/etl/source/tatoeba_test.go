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
		CmnTags:      dir + "cmn_tags" + suffix,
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

func TestTatoebaMaintenance(t *testing.T) {
	for _, tc := range []struct {
		tag      string
		eng, cmn bool
	}{
		{"proverb", false, false},
		{" @CHANGE Audio　", false, false},
		{"@move audio", false, false},
		{"@audio needed", false, false},
		{"@unblock", false, false},
		{"@please adopt", false, false},
		{"@Change Flag", false, false},
		{"@check eng-to-FRA translation", false, false},
		{"@wrong transliteration", true, false},
		{"@check eng-to-CMN translation", true, true},
		{"@check eng-to-en translation", true, true},
		{"@check eng-to-deu translation now", true, true},
		{"@change flag now", true, true},
		{"@check translation", true, true},
		{"@check links", true, true},
		{"@change", true, true},
		{"@delete", true, true},
		{"@not a sentence", true, true},
		{"@possible copyright infringement", true, true},
		{" @needs native check ", true, true},
	} {
		eng, cmn := tatoebaMaintenance(tc.tag, "eng"), tatoebaMaintenance(tc.tag, "cmn")
		if eng != tc.eng || cmn != tc.cmn {
			t.Errorf("%q: excluded (eng, cmn) = (%t, %t), want (%t, %t)", tc.tag, eng, cmn, tc.eng, tc.cmn)
		}
	}
}

func TestTatoebaTags(t *testing.T) {
	var tags strings.Builder
	for i, tag := range []string{
		"proverb", "proverb-like", "saying", "proverb (universal)", "translated proverb", "translated-proverb", "Japanese proverb",
		"anti-proverb", "not proverb", "not really proverb", "pseudo proverb", "modified proverb", "about proverb", "proverb parody", "proverbial phrase", "Proverbs 31:10", "nonproverb", "@delete",
	} {
		fmt.Fprintf(&tags, "%d\t  %s　\n", i+1, strings.ToUpper(tag))
	}
	excluded := []string{"@change", "@new maintenance tag"}
	for i, tag := range excluded {
		id := i + 20
		fmt.Fprintf(&tags, "%d\t %s \n%d\tproverb\n%d\tsaying\n", id, strings.ToUpper(tag), id, id)
	}
	tags.WriteString("1\t@change audio\n30\tproverb\n30\t@delete\n30\t@change\n")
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
	for _, term := range []string{"proverb", "Adage", "maxim"} {
		for _, suffix := range []string{"", "s"} {
			if !tatoebaMeta.MatchString("Read these " + term + suffix + ".") {
				t.Errorf("missed %s%s", term, suffix)
			}
		}
	}
	for _, text := range []string{"Saying and doing are two different things.", "A proverbial storm.", "Maximize the day.", "No gainsaying it."} {
		if tatoebaMeta.MatchString(text) {
			t.Errorf("rejected %q", text)
		}
	}
	for _, text := range []string{"Read these sayings.", "This saying is old.", "an old saying", "Chinese saying", "Chinese Saying"} {
		if !tatoebaMeta.MatchString(text) {
			t.Errorf("accepted metadata sentence %q", text)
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
	want := tatoebaCounts{kept: 3, excludedTag: 1, excludedCmnTag: 1, metaSentence: 1, noEnglish: 1, noChinese: 2, ambiguousChinese: 1}
	if counts != want || len(got) != want.kept {
		t.Fatalf("got %+v and %d quotes, want %+v", counts, len(got), want)
	}
	// #7 converts, but unchanged #25 beats it; #100 has a maintenance tag.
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

func TestTatoebaProfanity(t *testing.T) {
	paths := TatoebaPaths{
		Tags:         writeInput(t, "tags.tsv", "1\tproverb\n2\tproverb\n"),
		CmnTags:      writeInput(t, "cmn-tags.tsv", ""),
		Links:        writeInput(t, "links.tsv", "1\t3\n2\t4\n"),
		CmnSentences: writeInput(t, "cmn.tsv", "3\tcmn\t甲\tA\tx\ty\n4\tcmn\t茅房\tB\tx\ty\n"),
		EngSentences: writeInput(t, "eng.tsv", "1\teng\tObscene.\tC\tx\ty\n2\teng\tClean.\tD\tx\ty\n"),
	}
	var counts tatoebaCounts
	err := readTatoebaProverbs(paths, tatoebaSimplifier(t), &counts, func(corpus.Quote, error) bool { return true })
	if err != nil || counts != (tatoebaCounts{vulgar: 2}) {
		t.Fatalf("counts = %+v, error = %v", counts, err)
	}
}

func TestTatoebaRuneLimits(t *testing.T) {
	en, zh := strings.Repeat("é", 200), strings.Repeat("星", 100)
	paths := TatoebaPaths{
		Tags:         writeInput(t, "tags.tsv", "1\tproverb\n2\tproverb\n3\tproverb\n"),
		CmnTags:      writeInput(t, "cmn-tags.tsv", ""),
		Links:        writeInput(t, "links.tsv", "1\t4\r\n2\t4\r\n3\t5\r\n3\t6\r\n"),
		EngSentences: writeInput(t, "eng.tsv", "1\teng\t "+en+" \tA\tx\ty\n2\teng\t"+en+"é\tA\tx\ty\n3\teng\tShort\tA\tx\ty\n"),
		CmnSentences: writeInput(t, "cmn.tsv", "4\tcmn\t "+zh+"\x00 \t\tx\ty\n5\tcmn\t"+zh+"星\tB\tx\ty\n6\tcmn\t短\tB\tx\ty\n"),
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

func TestTatoebaCMNTagsAndMissingEnglish(t *testing.T) {
	paths := TatoebaPaths{
		Tags:         writeInput(t, "tags.tsv", "1\tproverb\n2\tproverb\n"),
		CmnTags:      writeInput(t, "cmn-tags.tsv", "3\t@future maintenance tag\n"),
		Links:        writeInput(t, "links.tsv", "1\t3\n2\t4\n"),
		CmnSentences: writeInput(t, "cmn.tsv", "3\tcmn\t甲\tA\tx\ty\n4\tcmn\t乙\tB\tx\ty\n"),
		EngSentences: writeInput(t, "eng.tsv", "1\teng\tKept only without a maintenance tag.\tC\tx\ty\n"),
	}
	var counts tatoebaCounts
	if err := readTatoebaProverbs(paths, tatoebaSimplifier(t), &counts, func(corpus.Quote, error) bool { return true }); err != nil {
		t.Fatal(err)
	}
	if counts.excludedCmnTag != 1 || counts.noChinese != 1 || counts.noEnglish != 1 || counts.kept != 0 {
		t.Fatalf("counts = %+v", counts)
	}
}

func TestTatoebaControlsCRLFAndAttributionLimit(t *testing.T) {
	line := "1\teng\t A\x00 sentence. \t  U\x7fser  \tx\ty\r\n"
	wanted := map[uint64]tatoebaSentence{1: {}}
	if err := readTatoebaSentences(writeInput(t, "sentences.tsv", line), "eng", wanted); err != nil {
		t.Fatal(err)
	}
	if got := wanted[1]; got.text != "A sentence." || got.user != "User" {
		t.Fatalf("normalized sentence = %+v", got)
	}
	long := strings.Repeat("名", 300)
	attr := tatoebaAttribution(tatoebaSentence{id: 1, user: long}, tatoebaSentence{id: 2, user: long})
	if len([]rune(attr)) != 255 || !strings.HasSuffix(attr, " · CC BY 2.0 FR") {
		t.Fatalf("attribution length = %d: %q", len([]rune(attr)), attr)
	}
	if strings.Count(attr, strings.Repeat("名", 100)) != 2 {
		t.Fatalf("both long usernames should retain a substantial prefix: %q", attr)
	}
}

func TestTatoebaMalformed(t *testing.T) {
	simp := tatoebaSimplifier(t)
	for _, tc := range []struct{ file, good, bad, want string }{
		{"tags", "2\tproverb", "2", "2 columns"},
		{"tags", "2\tproverb", "x\ttag", "ID"},
		{"cmn-tags", "25\t@check", "25", "2 columns"},
		{"cmn-tags", "25\t@check", "x\t@check", "ID"},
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
			case "cmn-tags":
				paths.CmnTags = path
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
	for _, tc := range []struct{ in, want string }{
		{"男人老不老，自己心中有数;女人老不老，别人一目了然.", "男人老不老，自己心中有数；女人老不老，别人一目了然。"},
		{"爱情就像麻疹──一生总要经历一次。", "爱情就像麻疹——一生总要经历一次。"},
		{"甲:乙?丙!丁,戊;", "甲：乙？丙！丁，戊；"},
		{"甲.乙. 丙.", "甲。乙。丙。"},
		{"甲.3.5 元.A.I. Tom! 1,000; A:B?", "甲.3.5 元.A.I. Tom! 1,000; A:B?"},
		{"甲 ;乙 .丙...丁─戊", "甲 ;乙 .丙...丁─戊"},
		{"莠草易长， 恶习易染。", "莠草易长，恶习易染。"},
		{"没有肮脏的爱情, 也没有美丽的监狱。", "没有肮脏的爱情，也没有美丽的监狱。"},
		{"甲,乙,丙,丁", "甲，乙，丙，丁"},
		{"我叫 Tom , 你呢 ？", "我叫 Tom , 你呢？"},
		{"1,000 元", "1,000 元"},
		{"真的吗?!", "真的吗？！"},
		{"太棒了!!", "太棒了！！"},
		{"他说：“人无完人.”", "他说：“人无完人。”"},
		{"爱情就像麻疹───一生总要经历一次。", "爱情就像麻疹——一生总要经历一次。"},
	} {
		if got := tidyChinese(tc.in); got != tc.want {
			t.Errorf("tidyChinese(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
