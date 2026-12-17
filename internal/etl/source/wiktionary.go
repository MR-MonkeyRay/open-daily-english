// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bytes"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

// ParseWiktionaryProverbs streams Mandarin proverbs from Kaikki JSONL or
// JSONL.GZ. maxRows limits unique quotes after filtering; nil means unlimited.
func ParseWiktionaryProverbs(path string, simp *Simplifier, maxRows *int) corpus.Quotes {
	return func(yield func(corpus.Quote, error) bool) {
		var counts wiktionaryCounts
		if err := readWiktionaryProverbs(path, simp, maxRows, &counts, yield); err != nil {
			yield(corpus.Quote{}, fmt.Errorf("parse Wiktionary proverbs %s: %w", path, err))
		}
	}
}

type wiktionaryCounts struct {
	kept, notMandarin, vulgar, noGloss, ambiguousChinese, overLength, duplicate int
}

func readWiktionaryProverbs(path string, simp *Simplifier, maxRows *int, counts *wiktionaryCounts, yield func(corpus.Quote, error) bool) error {
	if simp == nil {
		return errors.New("nil CC-CEDICT simplifier")
	}
	if maxRows != nil && *maxRows <= 0 {
		return nil
	}
	r, closeReader, err := openQuoteLines(path)
	if err != nil {
		return err
	}
	defer closeReader()

	seen := make(map[string]bool)
	for line := 1; ; line++ {
		if maxRows != nil && counts.kept >= *maxRows {
			return nil
		}
		raw, err := readKaikkiLine(r, line)
		if errors.Is(err, io.EOF) {
			slog.Info("Wiktionary proverbs", "kept", counts.kept, "not_mandarin", counts.notMandarin, "vulgar", counts.vulgar,
				"no_gloss", counts.noGloss, "ambiguous_chinese", counts.ambiguousChinese,
				"over_length", counts.overLength, "duplicate", counts.duplicate)
			return nil
		}
		if err != nil {
			return err
		}
		if len(bytes.Trim(raw, " \t\n\r\v\f")) == 0 {
			continue
		}
		entry, err := decodeWiktionaryProverb(raw)
		if err != nil {
			return fmt.Errorf("line %d: %w", line, err)
		}
		if entry == nil {
			counts.notMandarin++
			continue
		}
		zh, ok := entry.chinese(simp)
		if !ok {
			counts.ambiguousChinese++
			continue
		}
		if quoteProfaneZH.MatchString(zh) || quoteProfaneZH.MatchString(entry.Word) {
			counts.vulgar++
			continue
		}
		if utf8.RuneCountInString(zh) > cedictMaxZH {
			counts.overLength++
			continue
		}
		en := entry.english(zh)
		if en == "" {
			counts.noGloss++
			continue
		}
		if utf8.RuneCountInString(en) > cedictMaxEN {
			counts.overLength++
			continue
		}
		key := normalize.QuoteZHKey(zh)
		if key == "" {
			// As in CC-CEDICT, punctuation alone isn't a proverb.
			counts.notMandarin++
			continue
		}
		if seen[key] {
			counts.duplicate++
			continue
		}
		seen[key] = true
		q := corpus.Quote{
			EN: en, ZH: zh, KeyZH: true, Author: "Chinese Proverb", Category: corpus.CategoryProverb,
			Source: "wiktionary", License: corpus.LicenseCCBYSA40,
			Attribution: "Wiktionary via kaikki.org · CC BY-SA 4.0",
		}
		counts.kept++
		if !yield(q, nil) {
			return nil
		}
	}
}

type wiktionaryEntry struct {
	Word       string               `json:"word"`
	Categories []wiktionaryCategory `json:"categories"`
	Forms      []struct {
		Form    string   `json:"form"`
		Tags    []string `json:"tags"`
		RawTags []string `json:"raw_tags"`
	} `json:"forms"`
	Senses []struct {
		Categories []wiktionaryCategory `json:"categories"`
		Glosses    []string             `json:"glosses"`
		Tags       []string             `json:"tags"`
		AltOf      jsontext.Value       `json:"alt_of"`
		FormOf     jsontext.Value       `json:"form_of"`
	} `json:"senses"`
}

type wiktionaryCategory string

func (c *wiktionaryCategory) UnmarshalJSON(raw []byte) error {
	if raw[0] == '"' {
		return jsonv2.Unmarshal(raw, (*string)(c))
	}
	var category struct {
		Name string `json:"name"`
	}
	if err := jsonv2.Unmarshal(raw, &category, jsontext.AllowDuplicateNames(true)); err != nil {
		return err
	}
	*c = wiktionaryCategory(category.Name)
	return nil
}

func decodeWiktionaryProverb(raw []byte) (*wiktionaryEntry, error) {
	// Validate the entire Kaikki object, including fields we won't use.
	obj, err := decodeKaikkiObject(raw)
	if err != nil {
		return nil, err
	}
	lang, err := lexicalString(obj.Language)
	if err != nil {
		return nil, fmt.Errorf("lang_code: %w", err)
	}
	pos, err := lexicalString(obj.POS)
	if err != nil {
		return nil, fmt.Errorf("pos: %w", err)
	}
	if lang != "zh" || pos != "proverb" {
		return nil, nil
	}
	var entry wiktionaryEntry
	if err := jsonv2.Unmarshal(raw, &entry, jsontext.AllowDuplicateNames(true)); err != nil {
		return nil, err
	}
	if slices.Contains(entry.Categories, "Mandarin proverbs") {
		return &entry, nil
	}
	for _, sense := range entry.Senses {
		if slices.Contains(sense.Categories, "Mandarin proverbs") {
			return &entry, nil
		}
	}
	return nil, nil
}

func (e *wiktionaryEntry) chinese(simp *Simplifier) (string, bool) {
	var alternative string
	for _, form := range e.Forms {
		if !wiktionarySimplified(form.Tags, form.RawTags) || slices.ContainsFunc(form.Tags, wiktionaryDialect) {
			continue
		}
		zh := strings.TrimSpace(normalize.StripControls(form.Form))
		if zh == "" {
			continue
		}
		if !slices.ContainsFunc(form.Tags, wiktionaryNoncanonical) {
			return zh, true
		}
		if alternative == "" && slices.Contains(form.Tags, "alternative") {
			alternative = zh
		}
	}
	if alternative != "" {
		return alternative, true
	}
	return simp.Simplify(strings.TrimSpace(normalize.StripControls(e.Word)))
}

func wiktionarySimplified(tags, rawTags []string) bool {
	return slices.Contains(tags, "Simplified-Chinese") || slices.ContainsFunc(rawTags, func(tag string) bool {
		return strings.HasPrefix(tag, "simp.")
	})
}

func wiktionaryNoncanonical(tag string) bool {
	switch tag {
	case "alternative", "archaic", "dated", "nonstandard", "misspelling":
		return true
	}
	return false
}

func wiktionaryDialect(tag string) bool {
	switch tag {
	case "dialectal", "regional", "Cantonese", "Hokkien", "Wu", "Hakka", "Teochew", "Taishanese", "Puxian-Min",
		"Min", "Min-Nan", "Gan", "Xiang", "Jin", "Yue", "Shanghainese", "Fuzhounese", "Min-Dong",
		"Eastern-Min", "Southern-Min", "Hainanese", "Sichuanese", "Beijing", "Northeastern-Mandarin",
		"Southwestern-Mandarin", "Taiwanese-Hokkien":
		return true
	}
	return false
}

var (
	wiktionaryReference  = regexp.MustCompile(`(?i)^(short for|alternative form of|abbreviation of|see\s+(also|above|below)\b)`)
	wiktionaryLiteral    = regexp.MustCompile(`(?i)^(lit\.|literally\b)\s*`)
	wiktionarySentence   = regexp.MustCompile(`^([A-Z][a-z]|[AI] )`)
	wiktionaryEnd        = regexp.MustCompile(`([.!?]["'”’»)\]]*|…)$`)
	wiktionaryCompletion = regexp.MustCompile(`\((\.\.\.|…)|(\.\.\.|…)\)`)
)

func (e *wiktionaryEntry) english(chinese string) string {
	entryMandarin := slices.Contains(e.Categories, "Mandarin proverbs")
	for _, sense := range e.Senses {
		if !wiktionarySenseEligible(sense.Categories, entryMandarin) || lexicalTruthy(sense.AltOf) || lexicalTruthy(sense.FormOf) ||
			slices.ContainsFunc(sense.Tags, wiktionaryOffensive) {
			continue
		}
		for _, gloss := range sense.Glosses {
			gloss = normalize.StripControls(strings.Join(strings.Fields(gloss), " "))
			if gloss == "" {
				continue
			}
			segments := wiktionaryGlossSegments(gloss)
			if len(segments) == 0 {
				continue
			}
			gloss = segments[0]
			if len(segments) == 2 && wiktionaryChineseClauses(chinese) >= 2 {
				gloss = joinWiktionarySegments(gloss, segments[1])
			}
			return formatCEDICT(gloss, corpus.CategoryProverb)
		}
	}
	return ""
}

// A capitalized second rendering starts a new sentence. A lowercase one
// cannot follow a finished sentence, so the first rendering stands alone.
func joinWiktionarySegments(first, second string) string {
	ended := wiktionaryEnd.MatchString(first)
	switch {
	case wiktionarySentence.MatchString(second):
		if !ended {
			first += "."
		}
		return first + " " + second
	case ended:
		return first
	}
	return first + "; " + second
}

// Senses marked like this are not fit for a daily quote.
func wiktionaryOffensive(tag string) bool {
	switch tag {
	case "vulgar", "derogatory", "offensive", "slur", "ethnic-slur":
		return true
	}
	return false
}

func wiktionarySenseEligible(categories []wiktionaryCategory, entryMandarin bool) bool {
	if slices.Contains(categories, "Mandarin proverbs") {
		return true
	}
	if !entryMandarin {
		return false
	}
	return !slices.ContainsFunc(categories, func(category wiktionaryCategory) bool {
		name := string(category)
		return name != "Chinese proverbs" && strings.HasSuffix(name, " proverbs")
	})
}

func wiktionaryChineseClauses(chinese string) int {
	return len(strings.FieldsFunc(chinese, func(r rune) bool { return strings.ContainsRune("，；,;", r) }))
}

func wiktionaryGlossSegments(gloss string) []string {
	parts := wiktionarySplitTop(gloss, "; ")
	var plain []string
	var literal string
	for _, part := range parts {
		part = wiktionarySplitTop(part, " / ")[0]
		part = strings.TrimSpace(part)
		label := wiktionaryLiteral.FindString(part)
		part = strings.TrimSpace(strings.TrimPrefix(part, label))
		if part == "" || wiktionaryCompletion.MatchString(part) || quoteUsage.MatchString(part) ||
			cedictNonEnglish.MatchString(part) || wiktionaryReference.MatchString(part) ||
			quoteProfaneEN.MatchString(part) {
			continue
		}
		if label == "" {
			plain = append(plain, part)
		} else if literal == "" {
			literal = part
		}
	}
	if len(plain) == 0 && literal != "" {
		return []string{literal}
	}
	return plain
}

// Split only at a top-level separator: parenthetical notes and quoted text
// are part of a translation, not separators between renderings.
func wiktionarySplitTop(s, sep string) []string {
	var parts []string
	start, depth := 0, 0
	var quote rune
	for i, r := range s {
		switch {
		case quote != 0:
			if r == quote {
				// An apostrophe within a word does not close a quotation.
				if r == '\'' || r == '’' {
					next, _ := utf8.DecodeRuneInString(s[i+utf8.RuneLen(r):])
					if unicode.IsLetter(next) {
						continue
					}
				}
				quote = 0
			}
		case r == '(':
			depth++
		case r == ')' && depth > 0:
			depth--
		case r == '“':
			quote = '”'
		case r == '‘':
			quote = '’'
		case r == '"':
			quote = r
		case r == '\'' && (i == 0 || i+1 == len(s) || s[i-1] == ' '):
			quote = r
		case depth == 0 && strings.HasPrefix(s[i:], sep):
			parts = append(parts, s[start:i])
			start = i + len(sep)
		}
	}
	return append(parts, s[start:])
}
