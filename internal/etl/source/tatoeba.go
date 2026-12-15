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
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
	"golang.org/x/text/cases"
)

// TatoebaPaths names the five per-language TSV exports, plain or bzip2.
type TatoebaPaths struct {
	Tags, CmnTags, Links, CmnSentences, EngSentences string
}

// ParseTatoebaProverbs yields human-translated proverbs in English ID order.
// Sentence cleanup strips controls, simplifies Traditional Chinese only when
// detected, and tidies Chinese punctuation spacing.
func ParseTatoebaProverbs(paths TatoebaPaths, simp *Simplifier) corpus.Quotes {
	return func(yield func(corpus.Quote, error) bool) {
		var counts tatoebaCounts
		if err := readTatoebaProverbs(paths, simp, &counts, yield); err != nil {
			yield(corpus.Quote{}, fmt.Errorf("parse Tatoeba proverbs: %w", err))
		}
	}
}

type tatoebaCounts struct {
	kept, excludedTag, excludedCmnTag, metaSentence, vulgar, noEnglish, noChinese, ambiguousChinese, overLength int
}

var (
	tatoebaMeta       = regexp.MustCompile(`(?i:\b(?:proverbs?|adages?|maxims?|sayings)\b)|(?i:\b(?:a|an|the|this|that|old|famous|popular|common|wise)\s+saying\b)|\b\p{Lu}[\pL\pM'-]*\s+(?i:saying)\b`)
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
	err = readTatoebaTSV(paths.CmnTags, 2, func(id uint64, fields [][]byte) error {
		if _, linked := cmn[id]; linked && tatoebaMaintenance(string(fields[1]), "cmn") {
			delete(cmn, id)
			counts.excludedCmnTag++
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
		if en.text == "" {
			// A tag can outlive its sentence in the detailed export.
			slog.Warn("Missing Tatoeba English sentence", "id", id)
			counts.noEnglish++
			continue
		}
		if tatoebaMeta.MatchString(en.text) {
			counts.metaSentence++
			continue
		}
		zh, found := tatoebaChinese(links[id], cmn, simp)
		zh.text = tidyChinese(zh.text)
		switch {
		case !found:
			counts.noChinese++
		case zh.text == "":
			counts.ambiguousChinese++
		case quoteProfaneEN.MatchString(en.text) || quoteProfaneZH.MatchString(zh.text):
			counts.vulgar++
		case utf8.RuneCountInString(en.text) > 200 || utf8.RuneCountInString(zh.text) > 100:
			counts.overLength++
		default:
			q := corpus.Quote{
				EN: en.text, ZH: zh.text, KeyZH: false, Author: "Proverb",
				Category: corpus.CategoryProverb, Source: "tatoeba_proverb", License: corpus.LicenseCCBY20FR,
				Attribution: tatoebaAttribution(en, zh),
			}
			counts.kept++
			if !yield(q, nil) {
				return nil
			}
		}
	}
	slog.Info("Tatoeba proverbs", "kept", counts.kept, "excluded_tag", counts.excludedTag,
		"excluded_cmn_tag", counts.excludedCmnTag, "meta_sentence", counts.metaSentence, "vulgar", counts.vulgar,
		"no_english", counts.noEnglish, "no_chinese", counts.noChinese,
		"ambiguous_chinese", counts.ambiguousChinese, "over_length", counts.overLength)
	return nil
}

var tatoebaTranslationCheck = regexp.MustCompile(`^@check eng-to-([a-z]{3}) translation$`)

// Ignore maintenance unrelated to the sentence text or the English–Mandarin
// link. Mandarin transliteration tags concern romanization, not the Han text.
func tatoebaMaintenance(tag, lang string) bool {
	tag = strings.ToLower(strings.TrimSpace(tag))
	if !strings.HasPrefix(tag, "@") || strings.Contains(tag, "audio") {
		return false
	}
	switch tag {
	case "@unblock", "@please adopt", "@change flag":
		return false
	case "@wrong transliteration":
		return lang != "cmn"
	}
	match := tatoebaTranslationCheck.FindStringSubmatch(tag)
	return match == nil || match[1] == "cmn"
}

func tatoebaCandidates(path string, counts *tatoebaCounts) (map[uint64]tatoebaSentence, error) {
	eng := make(map[uint64]tatoebaSentence)
	excluded := make(map[uint64]bool)
	fold := cases.Fold()
	err := readTatoebaTSV(path, 2, func(id uint64, fields [][]byte) error {
		tag := fold.String(string(bytes.TrimSpace(fields[1])))
		if strings.HasPrefix(tag, "@") {
			if tatoebaMaintenance(tag, "eng") {
				excluded[id] = true
			}
			return nil
		}
		switch tag {
		case "proverb", "proverb-like", "saying", "proverb (universal)", "translated-proverb":
			eng[id] = tatoebaSentence{}
		default:
			if strings.HasSuffix(tag, " proverb") && !strings.HasPrefix(tag, "not ") &&
				!strings.HasPrefix(tag, "anti") && !strings.HasPrefix(tag, "pseudo") &&
				!strings.HasPrefix(tag, "modified") && !strings.HasPrefix(tag, "about") {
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
	if s.user != "" {
		credit += " (" + s.user + ")"
	}
	return credit
}

func tatoebaAttribution(en, zh tatoebaSentence) string {
	const suffix = " · CC BY 2.0 FR"
	if en.user == `\N` {
		en.user = ""
	}
	if zh.user == `\N` {
		zh.user = ""
	}
	build := func() string { return "Tatoeba " + en.credit() + " & " + zh.credit() + suffix }
	attr := build()
	if pystr.Len(attr) <= 255 {
		return attr
	}
	// Divide the available username space evenly. If one username is shorter,
	// the other receives the unused portion.
	fixed := pystr.Len(attr) - pystr.Len(en.user) - pystr.Len(zh.user)
	budget := 255 - fixed
	enLimit, zhLimit := budget/2, budget-budget/2
	if pystr.Len(en.user) < enLimit {
		zhLimit += enLimit - pystr.Len(en.user)
	} else if pystr.Len(zh.user) < zhLimit {
		enLimit += zhLimit - pystr.Len(zh.user)
	}
	en.user = pystr.Truncate(en.user, enLimit)
	zh.user = pystr.Truncate(zh.user, zhLimit)
	return build()
}

func readTatoebaSentences(path, lang string, wanted map[uint64]tatoebaSentence) error {
	return readTatoebaTSV(path, 6, func(id uint64, fields [][]byte) error {
		if string(fields[1]) != lang {
			return fmt.Errorf("expected language %q, got %q", lang, fields[1])
		}
		if _, ok := wanted[id]; ok {
			text := strings.TrimSpace(normalize.StripControls(string(fields[2])))
			user := strings.TrimSpace(normalize.StripControls(string(fields[3])))
			wanted[id] = tatoebaSentence{id, text, user}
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
		converted, ok := simp.Simplify(s.text)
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
		raw = bytes.TrimSuffix(raw, []byte{'\r'})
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
