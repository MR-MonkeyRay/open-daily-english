// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
)

const analectsDir = "../testdata/upstream/analects/"

func analectsFixture(t *testing.T) corpus.Quotes {
	t.Helper()
	// Deliberately reorder the first two matches and omit Chinese paragraph 1.2.
	table, err := os.ReadFile(analectsDir + "align.json")
	if err != nil {
		t.Fatal(err)
	}
	return ParseAnalectsWithAlignment(analectsDir+"lunyu.json", []string{
		analectsDir + "chapter-1.xhtml", analectsDir + "chapter-2.xhtml",
	}, table)
}

func TestAnalectsStream(t *testing.T) {
	stream := analectsFixture(t)
	first, err := firstResult(t, stream)
	if err != nil || first.Author != "Zengzi" {
		t.Fatalf("first quote = %+v, %v", first, err)
	}
	if rows := quoteRows(t, stream); len(rows) != 4 || rows[0]["zh"] != first.ZH {
		t.Fatalf("second iteration = %v", rows)
	}
	// The production parser must always use the complete embedded table.
	q, err := firstResult(t, ParseAnalects(analectsDir+"lunyu.json", []string{"a", "b"}))
	if q != (corpus.Quote{}) || err == nil || !strings.Contains(err.Error(), "want 20") {
		t.Fatalf("incomplete book list: %+v, %v", q, err)
	}
}

func TestAnalectsEmbeddedAlignment(t *testing.T) {
	var table map[int][][2]int
	if err := decodeAnalectsJSON("analects_align.json", analectsAlignment, &table); err != nil {
		t.Fatal(err)
	}
	if len(table) != 20 {
		t.Fatalf("books = %d, want 20", len(table))
	}
	total := 0
	for book := 1; book <= 20; book++ {
		pairs := table[book]
		if pairs == nil {
			t.Fatalf("missing book %d", book)
		}
		previous := [2]int{}
		for i, pair := range pairs {
			if pair[0] < 1 || pair[1] < 1 || pair[0] <= previous[0] || pair[1] <= previous[1] {
				t.Fatalf("book %d pair %d = %v after %v", book, i+1, pair, previous)
			}
			previous = pair
			total++
		}
	}
	if total != 481 {
		t.Fatalf("pairs = %d, want 481", total)
	}
}

func TestAnalectsSpeakers(t *testing.T) {
	for _, tc := range []struct{ zh, en, author string }{
		{"子", "The Master", "Confucius"},
		{"孔子", "Confucius", "Confucius"},
		{"孔子", "The Master", "Confucius"},
		{"曾子", "The philosopher Tsǎng", "Zengzi"},
		{"有子", "The philosopher Yû", "Youzi"},
		{"子夏", "Tsze-hsiâ", "Zixia"},
		{"子夏", "Tsze-hsîâ", "Zixia"},
		{"子贡", "Tsze-kung", "Zigong"},
		{"子游", "Tsze-yû", "Ziyou"},
		{"子张", "Tsze-chang", "Zizhang"},
		{"子路", "Tsze-lû", "Zilu"},
	} {
		var counts analectsCounts
		q, keep := counts.quote(tc.zh+"曰：“静。”", tc.en+" said, “Silence.”")
		if !keep || q.Author != tc.author {
			t.Errorf("%s / %s: got %+v, want %s", tc.zh, tc.en, q, tc.author)
		}
	}
}

func TestAnalectsFilters(t *testing.T) {
	zh, en := strings.Repeat("水", 60), strings.Repeat("é", 300)
	const goodZH, goodEN = "子曰：“静。”", "The Master said, “Silence.”"
	var counts analectsCounts
	q, keep := counts.quote("子曰：“"+zh+"”", "The Master said, “"+en+"”")
	if !keep || q.ZH != zh || q.EN != en || q.License != corpus.LicenseMIT {
		t.Fatalf("quote at both rune limits: %+v", q)
	}
	if q, keep := counts.quote("子\x00曰：“静。”", "The Master\x00 said, “Silence.”"); !keep || q.ZH != "静。" || q.EN != "Silence." {
		t.Fatalf("control cleanup: %+v, %v", q, keep)
	}
	// Legge once introduces a saying with a colon (4.12).
	if q, keep := counts.quote(goodZH, "The Master said: “Silence.”"); !keep || q.EN != "Silence." {
		t.Fatalf("colon intro: %+v, %v", q, keep)
	}
	for _, pair := range [][2]string{
		{"子曰：“静。", goodEN},
		{"子曰：“诗曰‘静’。”", goodEN},
		{"子曰：““静。””", goodEN},
		{"颜渊曰：“静。”", goodEN},
		{goodZH, "The Master said, “Silence?” Tsze-kung replied, “Yes.”"},
		{goodZH, "The Master said, “Silence."},
		{goodZH, "A stranger said, “Silence.”"},
		{"子游曰：“静。”", "Tsze-hsiâ said, “Silence.”"},
		{"子曰：“" + zh + "。”", goodEN},
		{goodZH, "The Master said, “" + en + ".”"},
	} {
		if q, keep := counts.quote(pair[0], pair[1]); keep {
			t.Errorf("unexpected quote: %+v", q)
		}
	}
	want := analectsCounts{kept: 3, notZH: 4, notEN: 3, mismatch: 1, longZH: 1, longEN: 1}
	if counts != want {
		t.Fatalf("counts = %+v, want %+v", counts, want)
	}
}

func TestAnalectsErrors(t *testing.T) {
	const table = `{"1":[[1,1]]}`
	const book = `[{"paragraphs":["子曰：“静。”"]}]`
	const chapter = `<section id="chapter-1-1"><p>The Master said, “Silence.”</p></section>`
	if _, err := firstResult(t, ParseAnalectsWithAlignment(t.TempDir()+"/missing-lunyu.json", []string{"ignored"}, []byte(table))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing lunyu: %v", err)
	}
	for _, tc := range []struct{ name, zh, en, align, want string }{
		{"syntax", "[}", chapter, table, "lunyu.json: byte 2"},
		{"wrong type", `[{"paragraphs":1}]`, chapter, table, "lunyu.json: byte "},
		{"missing book", "[]", chapter, table, "lunyu.json: book 1"},
		{"null book", "[null]", chapter, table, "lunyu.json: book 1"},
		{"bad table", book, chapter, `{"1":[[1,1,2]]}`, "analects_align.json: byte "},
		{"missing alignment", book, chapter, `{"2":[[1,1]]}`, "analects_align.json: missing book 1"},
		{"zero paragraph", book, chapter, `{"1":[[0,1]]}`, "lunyu.json: no paragraph 0"},
		{"past end", book, chapter, `{"1":[[2,1]]}`, "lunyu.json: no paragraph 2"},
		{"missing section", book, chapter, `{"1":[[1,2]]}`, "chapter-1.xhtml: no section chapter-1-2"},
		{"wrong book", book, strings.ReplaceAll(chapter, "chapter-1-1", "chapter-2-1"), table, "chapter-1.xhtml: no section chapter-1-1"},
		{"malformed XML", book, chapter + "\n</body>", table, "chapter-1.xhtml: line 2"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := writeInput(t, "lunyu.json", tc.zh)
			paths := []string{writeInput(t, "chapter-1.xhtml", tc.en)}
			q, err := firstResult(t, ParseAnalectsWithAlignment(path, paths, []byte(tc.align)))
			if q != (corpus.Quote{}) || err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %+v, %v; want error containing %q", q, err, tc.want)
			}
		})
	}
	paths := []string{analectsDir + "chapter-1.xhtml", t.TempDir() + "/missing.xhtml"}
	stream := ParseAnalectsWithAlignment(analectsDir+"lunyu.json", paths, []byte(`{"1":[[1,1]],"2":[[1,1]]}`))
	results := 0
	for q, err := range stream {
		results++
		if results == 1 && (err != nil || q.Author != "Confucius") ||
			results == 2 && (q != (corpus.Quote{}) || !errors.Is(err, os.ErrNotExist) || !strings.Contains(err.Error(), "book 2")) {
			t.Fatalf("result %d: %+v, %v", results, q, err)
		}
	}
	if results != 2 {
		t.Fatalf("got %d results; want one quote then a fatal error", results)
	}
}

func TestAnalectsInputLimits(t *testing.T) {
	oldFile, oldSection := analectsFileLimit, analectsSectionLimit
	t.Cleanup(func() { analectsFileLimit, analectsSectionLimit = oldFile, oldSection })

	analectsFileLimit = 8
	path := writeInput(t, "large-lunyu.json", "123456789")
	if _, err := firstResult(t, ParseAnalectsWithAlignment(path, []string{"ignored"}, []byte(`{"1":[[1,1]]}`))); err == nil || !strings.Contains(err.Error(), path+": exceeds 8 bytes") {
		t.Fatalf("lunyu limit: %v", err)
	}
	chapter := writeInput(t, "large-chapter.xhtml", "123456789")
	if _, err := readLeggeBook(chapter, 1); err == nil || !strings.Contains(err.Error(), chapter+": exceeds 8 bytes") {
		t.Fatalf("chapter limit: %v", err)
	}

	analectsFileLimit, analectsSectionLimit = 1<<20, 7
	chapter = writeInput(t, "large-section.xhtml", `<section id="chapter-1-1"><p>123</p><p>456<br/></p></section>`)
	if _, err := readLeggeBook(chapter, 1); err == nil || !strings.Contains(err.Error(), chapter+": section chapter-1-1 exceeds 7 bytes") {
		t.Fatalf("section limit: %v", err)
	}
}

func TestAnalectsXHTMLHardening(t *testing.T) {
	const xhtml = `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
<section id="chapter-1-1"><p>The Master<br/>said<sup>note</sup><a epub:type="footnote noteref">1<i>hidden</i></a>, “First.</p>
<section><p>“Nested.</p></section><p>“Last.”</p></section></body></html>`
	path := writeInput(t, "chapter-1.xhtml", xhtml)
	chapters, err := readLeggeBook(path, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := chapters["chapter-1-1"], "The Master said, “First. Nested. Last.”"; got != want {
		t.Fatalf("chapter = %q, want %q", got, want)
	}
}
