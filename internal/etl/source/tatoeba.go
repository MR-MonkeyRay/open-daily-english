// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"bytes"
	"compress/bzip2"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"golang.org/x/text/cases"
)

// TatoebaPaths names the four per-language TSV exports, plain or bzip2.
type TatoebaPaths struct {
	Tags, Links, CmnSentences, EngSentences string
}

// ParseTatoebaProverbs yields human-translated proverbs in English ID order.
// The only changes to either trimmed sentence are unambiguous simplification
// and tidying Chinese punctuation spacing.
func ParseTatoebaProverbs(paths TatoebaPaths, simp *Simplifier) corpus.Quotes {
	return func(yield func(corpus.Quote, error) bool) {
		var counts tatoebaCounts
		if err := readTatoebaProverbs(paths, simp, &counts, yield); err != nil {
			yield(corpus.Quote{}, fmt.Errorf("parse Tatoeba proverbs: %w", err))
		}
	}
}

type tatoebaCounts struct {
	kept, excludedTag, metaSentence, noChinese, ambiguousChinese, overLength int
}

var (
	tatoebaMeta       = regexp.MustCompile(`(?i)\b(proverb|saying|adage|maxim)s?\b`)
	tatoebaHanComma   = regexp.MustCompile(`(\p{Han})\s*,\s*(\p{Han})`)
	tatoebaPunctSpace = regexp.MustCompile(`\s*([，。！？；：、])\s*`)
)

// tidyChinese only touches punctuation and spacing: some contributors type an
// ASCII comma between Han characters or a space after full-width punctuation.
func tidyChinese(s string) string {
	for {
		next := tatoebaHanComma.ReplaceAllString(s, "$1，$2")
		if next == s {
			break
		}
		s = next
	}
	return tatoebaPunctSpace.ReplaceAllString(s, "$1")
}

func readTatoebaProverbs(paths TatoebaPaths, simp *Simplifier, counts *tatoebaCounts, yield func(corpus.Quote, error) bool) error {
	if simp == nil {
		return errors.New("nil CC-CEDICT simplifier")
	}
	eng, err := tatoebaCandidates(paths.Tags, counts)
	if err != nil {
		return err
	}
	links := make(map[uint64][]uint64)
	cmn := make(map[uint64]tatoebaSentence)
	err = readTatoebaTSV(paths.Links, 2, func(id uint64, fields [][]byte) error {
		target, err := strconv.ParseUint(string(fields[1]), 10, 64)
		if err != nil {
			return fmt.Errorf("invalid cmn ID: %w", err)
		}
		if _, ok := eng[id]; ok {
			links[id] = append(links[id], target)
			cmn[target] = tatoebaSentence{}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if err := readTatoebaSentences(paths.CmnSentences, "cmn", cmn); err != nil {
		return err
	}
	if err := readTatoebaSentences(paths.EngSentences, "eng", eng); err != nil {
		return err
	}

	for _, id := range slices.Sorted(maps.Keys(eng)) {
		en := eng[id]
		if tatoebaMeta.MatchString(en.text) {
			counts.metaSentence++
			continue
		}
		zh, found := tatoebaChinese(links[id], cmn, simp)
		zh.text = tidyChinese(zh.text)
		switch {
		case !found:
			counts.noChinese++
		case en.text == "":
			// A tag can outlive its sentence in the detailed export.
			slog.Warn("Missing Tatoeba English sentence", "id", id)
		case zh.text == "":
			counts.ambiguousChinese++
		case utf8.RuneCountInString(en.text) > 200 || utf8.RuneCountInString(zh.text) > 100:
			counts.overLength++
		default:
			q := corpus.Quote{
				EN: en.text, ZH: zh.text, KeyZH: false, Author: "Proverb",
				Category: corpus.CategoryProverb, Source: "tatoeba_proverb", License: corpus.LicenseCCBY20FR,
				Attribution: "Tatoeba " + en.credit() + " & " + zh.credit() + " · CC BY 2.0 FR",
			}
			counts.kept++
			if !yield(q, nil) {
				return nil
			}
		}
	}
	slog.Info("Tatoeba proverbs", "kept", counts.kept, "excluded_tag", counts.excludedTag,
		"meta_sentence", counts.metaSentence, "no_chinese", counts.noChinese,
		"ambiguous_chinese", counts.ambiguousChinese, "over_length", counts.overLength)
	return nil
}

func tatoebaCandidates(path string, counts *tatoebaCounts) (map[uint64]tatoebaSentence, error) {
	eng := make(map[uint64]tatoebaSentence)
	excluded := make(map[uint64]bool)
	fold := cases.Fold()
	err := readTatoebaTSV(path, 2, func(id uint64, fields [][]byte) error {
		tag := fold.String(string(bytes.TrimSpace(fields[1])))
		switch tag {
		case "@change", "@check", "@check translation", "@delete", "@duplicate",
			"@needs native check", "@neologism", "@not a sentence", "@wrong translation":
			excluded[id] = true
		case "proverb", "proverb-like", "saying", "proverb (universal)", "translated-proverb":
			eng[id] = tatoebaSentence{}
		default:
			if strings.HasSuffix(tag, " proverb") { // Includes "translated proverb".
				eng[id] = tatoebaSentence{}
			}
		}
		return nil
	})
	// Maintenance tags can precede or follow the proverb tag.
	for id := range eng {
		if excluded[id] {
			delete(eng, id)
			counts.excludedTag++
		}
	}
	return eng, err
}

type tatoebaSentence struct {
	id         uint64
	text, user string
}

func (s tatoebaSentence) credit() string {
	credit := "#" + strconv.FormatUint(s.id, 10)
	if s.user != "" && s.user != `\N` {
		credit += " (" + s.user + ")"
	}
	return credit
}

func readTatoebaSentences(path, lang string, wanted map[uint64]tatoebaSentence) error {
	return readTatoebaTSV(path, 6, func(id uint64, fields [][]byte) error {
		if string(fields[1]) != lang {
			return fmt.Errorf("expected language %q, got %q", lang, fields[1])
		}
		if _, ok := wanted[id]; ok {
			wanted[id] = tatoebaSentence{id, string(bytes.TrimSpace(fields[2])), string(fields[3])}
		}
		return nil
	})
}

// found distinguishes absent translations from sentences rejected as ambiguous.
func tatoebaChinese(ids []uint64, cmn map[uint64]tatoebaSentence, simp *Simplifier) (choice tatoebaSentence, found bool) {
	slices.Sort(ids)
	for _, id := range ids {
		s := cmn[id]
		if s.text == "" {
			continue
		}
		found = true
		converted, ok := simp.Convert(s.text)
		if !ok {
			continue
		}
		if converted == s.text {
			return s, true
		}
		if choice.text == "" {
			choice = s
			choice.text = converted
		}
	}
	return choice, found
}

// Validate every row, even for IDs that won't be kept. Fields borrow the
// line reader's buffer and are valid only during the callback.
func readTatoebaTSV(path string, columns int, visit func(uint64, [][]byte) error) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	var input io.Reader = f
	if corpusSuffix(path) == ".bz2" {
		input = bzip2.NewReader(f)
	}
	r := bufio.NewReader(input)
	for line := 1; ; line++ {
		raw, err := readKaikkiLine(r, line)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		fields := bytes.SplitN(raw, []byte{'\t'}, columns+1)
		if len(fields) != columns {
			return fmt.Errorf("%s: line %d: expected %d columns", path, line, columns)
		}
		if !utf8.Valid(raw) {
			return fmt.Errorf("%s: line %d: invalid UTF-8", path, line)
		}
		id, err := strconv.ParseUint(string(fields[0]), 10, 64)
		if err != nil {
			return fmt.Errorf("%s: line %d: invalid sentence ID: %w", path, line, err)
		}
		if err := visit(id, fields); err != nil {
			return fmt.Errorf("%s: line %d: %w", path, line, err)
		}
	}
}
