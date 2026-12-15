// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"regexp"
	"slices"
	"strings"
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
			return
		}
		slog.Info("Wiktionary proverbs", "kept", counts.kept, "not_mandarin", counts.notMandarin,
			"no_gloss", counts.noGloss, "ambiguous_chinese", counts.ambiguousChinese,
			"over_length", counts.overLength, "duplicate", counts.duplicate)
	}
}

type wiktionaryCounts struct {
	kept, notMandarin, noGloss, ambiguousChinese, overLength, duplicate int
}

func readWiktionaryProverbs(path string, simp *Simplifier, maxRows *int, counts *wiktionaryCounts, yield func(corpus.Quote, error) bool) error {
	if simp == nil {
		return errors.New("nil CC-CEDICT simplifier")
	}
	if maxRows != nil && *maxRows <= 0 {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	r := bufio.NewReader(f)
	if corpusSuffix(path) == ".gz" {
		gz, err := gzip.NewReader(r)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		defer func() { _ = gz.Close() }()
		gz.Multistream(false)
		r = bufio.NewReader(&kaikkiGzip{input: r, member: gz})
	}

	seen := make(map[string]bool)
	for line := 1; maxRows == nil || counts.kept < *maxRows; line++ {
		raw, err := readKaikkiLine(r, line)
		if errors.Is(err, io.EOF) {
			break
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
		zh = strings.TrimSpace(zh)
		if utf8.RuneCountInString(zh) > cedictMaxZH {
			counts.overLength++
			continue
		}
		en := entry.english()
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
			break
		}
	}
	return nil
}

type wiktionaryEntry struct {
	Word       string               `json:"word"`
	Categories []wiktionaryCategory `json:"categories"`
	Forms      []struct {
		Form string   `json:"form"`
		Tags []string `json:"tags"`
	} `json:"forms"`
	Senses []struct {
		Categories []wiktionaryCategory `json:"categories"`
		Glosses    []string             `json:"glosses"`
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
	if err := jsonv2.Unmarshal(raw, &category); err != nil {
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
	for _, form := range e.Forms {
		if slices.Contains(form.Tags, "Simplified-Chinese") && !slices.ContainsFunc(form.Tags, wiktionaryDialect) {
			return form.Form, true
		}
	}
	return simp.Convert(e.Word)
}

func wiktionaryDialect(tag string) bool {
	switch tag {
	case "dialectal", "Mandarin", "Cantonese", "Hokkien", "Wu", "Hakka", "Teochew", "Taishanese", "Puxian-Min",
		"Min", "Min-Nan", "Gan", "Xiang", "Jin", "Yue", "Shanghainese", "Fuzhounese":
		return true
	}
	return false
}

var (
	wiktionaryCJK       = regexp.MustCompile(`[` + cedictCJK + `]`)
	wiktionaryReference = regexp.MustCompile(`(?i)^(short for|alternative form of|abbreviation of|see )`)
	// Usage notes describe a proverb instead of translating it.
	wiktionaryUsage = regexp.MustCompile(`(?i)^(used (to|for|as|when|of)|describes?|refers? to|said (of|to|about|when))\b`)
)

func (e *wiktionaryEntry) english() string {
	for _, sense := range e.Senses {
		if sense.AltOf != nil || sense.FormOf != nil {
			continue
		}
		for _, gloss := range sense.Glosses {
			gloss = strings.Join(strings.Fields(gloss), " ")
			// "; " separates equivalent renderings, best first.
			gloss, _, _ = strings.Cut(gloss, "; ")
			gloss = strings.TrimSpace(gloss)
			if gloss == "" || wiktionaryCJK.MatchString(gloss) || wiktionaryReference.MatchString(gloss) ||
				wiktionaryUsage.MatchString(gloss) {
				continue
			}
			return formatCEDICT(gloss, corpus.CategoryProverb)
		}
	}
	return ""
}
