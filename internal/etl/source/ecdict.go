// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package source fetches upstream corpora and streams normalized records.
package source

import (
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"strings"
	"unicode"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

// CEFRLevel records a vocabulary profile's level and provenance.
type CEFRLevel struct {
	Level  string
	Source string
}

// LoadCEFRMap merges the optional profiles, taking the lowest level for each
// headword and preferring CEFR-J on ties. Empty and absent paths are skipped.
func LoadCEFRMap(cefrjPath, octanovePath string) (map[string]CEFRLevel, error) {
	levels := make(map[string]CEFRLevel)
	for _, input := range []struct{ path, source string }{{cefrjPath, "cefrj"}, {octanovePath, "octanove"}} {
		if input.path == "" {
			continue
		}
		if err := loadCEFRProfile(input.path, input.source, levels); err != nil {
			return nil, fmt.Errorf("load %s profile %s: %w", input.source, input.path, err)
		}
	}
	return levels, nil
}

func loadCEFRProfile(path, source string, levels map[string]CEFRLevel) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	r := newDictReader(f)
	for {
		row, err := r.readRow()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		headword, level := row.get("headword"), row.get("CEFR")
		if headword == "" {
			headword = row.get("word")
		}
		if level == "" {
			level = row.get("cefr")
		}
		level = pystr.Upper(pystr.Strip(level))
		switch level {
		case "A1", "A2", "B1", "B2", "C1", "C2":
		default:
			continue
		}
		for variant := range strings.SplitSeq(headword, "/") {
			key := pystr.Lower(pystr.Strip(normalize.StripControls(variant)))
			if existing := levels[key]; key != "" && (existing.Level == "" || level < existing.Level) {
				levels[key] = CEFRLevel{Level: level, Source: source}
			}
		}
	}
}

// LoadLemmaLookup maps lowercased ECDICT forms to their stems. An empty or
// absent path yields an empty map.
func LoadLemmaLookup(path string) (map[string]string, error) {
	lookup := make(map[string]string)
	if path == "" {
		return lookup, nil
	}
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return lookup, nil
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	r := newTextReader(f)
	for {
		line, err := r.readLine()
		if errors.Is(err, io.EOF) {
			return lookup, nil
		}
		if err != nil {
			return nil, fmt.Errorf("read lemma lookup %s: %w", path, err)
		}
		line = pystr.Strip(line)
		left, right, ok := strings.Cut(line, "->")
		if !ok || strings.HasPrefix(line, ";") {
			continue
		}
		left, _, _ = strings.Cut(left, "/")
		stem := pystr.Lower(pystr.Strip(normalize.StripControls(left)))
		if stem == "" {
			continue
		}
		for variant := range strings.SplitSeq(right, ",") {
			if key := pystr.Lower(pystr.Strip(normalize.StripControls(variant))); key != "" {
				lookup[key] = stem
			}
		}
	}
}

// ParseECDICT streams words in CSV order. maxRows limits raw data rows
// inspected, including rows the parser filters out; nil means unlimited.
func ParseECDICT(path string, cefr map[string]CEFRLevel, ngsl map[string]string, maxRows *int) corpus.Words {
	return func(yield func(corpus.Word, error) bool) {
		f, err := os.Open(path)
		if err != nil {
			yield(corpus.Word{}, err)
			return
		}
		defer func() { _ = f.Close() }()
		r := newDictReader(f)
		for i := 0; ; i++ {
			row, err := r.readRow()
			if errors.Is(err, io.EOF) {
				return
			}
			if err != nil {
				yield(corpus.Word{}, fmt.Errorf("read ECDICT %s, row %d: %w", path, i+1, err))
				return
			}
			if maxRows != nil && i >= *maxRows {
				return
			}
			word, err := ecdictWord(row.get, cefr, ngsl)
			if err != nil {
				yield(corpus.Word{}, fmt.Errorf("parse ECDICT %s, row %d: %w", path, i+1, err))
				return
			}
			if word.Word != "" && !yield(word, nil) {
				return
			}
		}
	}
}

func ecdictWord(get func(string) string, cefr map[string]CEFRLevel, ngsl map[string]string) (corpus.Word, error) {
	word := pystr.Strip(normalize.StripControls(get("word")))
	if word == "" || pystr.Len(word) > 96 {
		return corpus.Word{}, nil
	}
	sw := normalize.StripWord(word)
	if sw == "" {
		return corpus.Word{}, nil
	}
	senses := normalize.SplitBilingualSenses(get("definition"), get("translation"))
	if len(senses) == 0 {
		return corpus.Word{}, nil
	}
	w := corpus.Word{Word: word, SW: sw, Senses: senses}
	if phonetic := normalize.NormalizeSingleLine(get("phonetic")); phonetic != "" {
		w.IPAUK = new("/" + strings.Trim(phonetic, "/") + "/")
	}
	var bnc, frq int
	for _, field := range []struct {
		key string
		dst *int
	}{{"collins", &w.Collins}, {"bnc", &bnc}, {"frq", &frq}} {
		raw := get(field.key)
		if !pystr.IsDigit(raw) {
			continue
		}
		value, ok := pystr.ParseDigits(raw)
		if !ok {
			// Python ints can exceed Go int. Oversized ranks are above every
			// inference cutoff, but Collins is carried verbatim in the record.
			if field.key == "collins" || pystr.Len(raw) > 4300 ||
				strings.IndexFunc(raw, func(r rune) bool { return !unicode.IsDigit(r) }) >= 0 {
				return corpus.Word{}, fmt.Errorf("invalid integer in %s: %q", field.key, raw)
			}
			value = math.MaxInt
		}
		*field.dst = value
	}
	if pystr.Strip(get("oxford")) == "1" {
		w.Oxford3000 = 1
	}
	key := pystr.Lower(word)
	tier := normalize.StripControls(ngsl[key])
	if tier != "" {
		w.NGSLTier = &tier
	}
	w.Tags = normalize.NormalizeTags(get("tag"), tier)
	if explicit, ok := cefr[key]; ok {
		w.CEFR, w.CEFRSource = &explicit.Level, &explicit.Source
	} else {
		var tags string
		if w.Tags != nil {
			tags = *w.Tags
		}
		w.CEFR = normalize.InferCEFRLevel("", bnc, frq, w.Collins, tags)
		if w.CEFR != nil {
			w.CEFRSource = new("inferred")
		}
	}
	w.Exchange = normalize.ParseECDICTExchange(get("exchange"))
	for _, s := range senses {
		w.POSMask |= int(lexicon.POSBit(s.POS))
	}
	return w, nil
}
