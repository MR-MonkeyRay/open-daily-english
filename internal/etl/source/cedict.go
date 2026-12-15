// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

const (
	cedictMaxEN = 200
	cedictMaxZH = 40
)

// ParseCEDICTQuotes streams idioms and proverbs from CC-CEDICT text or gzip.
// maxRows limits unique quotes yielded after filtering; nil means unlimited.
func ParseCEDICTQuotes(path string, maxRows *int) corpus.Quotes {
	return func(yield func(corpus.Quote, error) bool) {
		if maxRows != nil && *maxRows <= 0 {
			return
		}
		seen := make(map[string]bool)
		err := readCEDICT(path, func(e cedictEntry) bool {
			kind := e.kind()
			if kind == "" || pystr.Len(e.simp) > cedictMaxZH {
				return true
			}
			en := cedictEnglish(e.senses, kind)
			if en == "" || pystr.Len(en) > cedictMaxEN {
				return true
			}
			key := normalize.QuoteZHKey(e.simp)
			if key == "" || seen[key] {
				return true
			}
			seen[key] = true
			author := "Chinese Idiom"
			if kind == corpus.CategoryProverb {
				author = "Chinese Proverb"
			}
			q := corpus.Quote{
				EN: en, ZH: e.simp, KeyZH: true, Author: author, Category: kind,
				Source: "cc_cedict", License: corpus.LicenseCCBYSA40,
				Attribution: "CC-CEDICT (MDBG) · CC BY-SA 4.0",
			}
			return yield(q, nil) && (maxRows == nil || len(seen) < *maxRows)
		})
		if err != nil {
			yield(corpus.Quote{}, fmt.Errorf("parse CC-CEDICT %s: %w", path, err))
		}
	}
}

type cedictEntry struct {
	trad, simp, senses string
}

var cedictLine = regexp.MustCompile(`^(\S+) (\S+) \[([^\[\]/]+)\] /(.+)/$`)

// Both consumers validate the entire entry, including headwords they skip.
func readCEDICT(path string, visit func(cedictEntry) bool) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	r := bufio.NewReader(f)
	if corpusSuffix(path) == ".gz" {
		gz, err := gzip.NewReader(r)
		if err != nil {
			return err
		}
		defer func() { _ = gz.Close() }()
		gz.Multistream(false)
		r = bufio.NewReader(&kaikkiGzip{input: r, member: gz})
	}
	for line := 1; ; line++ {
		raw, err := readKaikkiLine(r, line)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		raw = bytes.TrimSpace(raw)
		if len(raw) == 0 || raw[0] == '#' {
			continue
		}
		if !utf8.Valid(raw) {
			return fmt.Errorf("line %d: invalid UTF-8", line)
		}
		fields := cedictLine.FindStringSubmatch(string(raw))
		if fields == nil || strings.TrimSpace(fields[3]) == "" {
			return fmt.Errorf("line %d: expected TRAD SIMP [pinyin] /senses/", line)
		}
		for sense := range strings.SplitSeq(fields[4], "/") {
			if strings.TrimSpace(sense) == "" {
				return fmt.Errorf("line %d: empty sense", line)
			}
		}
		if !visit(cedictEntry{trad: fields[1], simp: fields[2], senses: fields[4]}) {
			return nil
		}
	}
}

var (
	cedictTag    = regexp.MustCompile(`\((idiom|proverb|saying)\b[^()]*\)`)
	cedictEndTag = regexp.MustCompile(cedictTag.String() + "$")
)

func (e cedictEntry) kind() string {
	kind := ""
	for _, tag := range cedictTag.FindAllStringSubmatch(e.senses, -1) {
		if tag[1] != "idiom" {
			return corpus.CategoryProverb
		}
		kind = corpus.CategoryIdiom
	}
	// Chengyu are single phrases; a tagged idiom with two clauses is a saying.
	if strings.Contains(e.simp, "，") && (kind == corpus.CategoryIdiom || pystr.Len(e.simp) >= 7) {
		return corpus.CategoryProverb
	}
	return kind
}

// Lower ranks win. Explicit labels take precedence over a trailing tag.
type cedictRank int

const (
	cedictFig cedictRank = iota
	cedictPlain
	cedictLiteralish
	cedictLit
	cedictNone
)

func cedictEnglish(senses, kind string) string {
	best := cedictNone
	var first, second string
	for sense := range strings.SplitSeq(senses, "/") {
		// Only the next surviving clause in this sense can extend the winner.
		wantNext := false
		for sense != "" {
			raw, rest, more := strings.Cut(sense, "; ")
			sense = rest
			text, rank := cedictClause(raw, more)
			if text == "" {
				continue
			}
			if rank < best {
				best, first, second = rank, text, ""
				wantNext = true
			} else if wantNext {
				if rank == cedictFig || rank == cedictPlain {
					second = text
				}
				wantNext = false
			}
		}
	}
	if second != "" {
		joined := formatCEDICT(first+"; "+second, kind)
		if pystr.Len(joined) <= cedictMaxEN {
			return joined
		}
	}
	return formatCEDICT(first, kind)
}

func cedictClause(raw string, more bool) (string, cedictRank) {
	raw = strings.TrimSpace(raw)
	s := strings.TrimSpace(cedictTag.ReplaceAllString(raw, " "))
	label, rest, _ := strings.Cut(s, " ")
	rank := cedictPlain
	switch {
	case label == "lit." || label == "(lit.)":
		rank, s = cedictLit, rest
	case label == "fig." || label == "(fig.)":
		rank, s = cedictFig, rest
	case strings.HasPrefix(s, "(lit. and fig.)"):
		s = strings.TrimPrefix(s, "(lit. and fig.)")
	case more && cedictEndTag.MatchString(raw):
		rank = cedictLiteralish
	}
	return cleanCEDICT(s), rank
}

const cedictCJK = `\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}\p{Bopomofo}`

var (
	cedictNote       = regexp.MustCompile(`\([^()]*[` + cedictCJK + `\[][^()]*\)`)
	cedictNonEnglish = regexp.MustCompile(`[` + cedictCJK + `\[|]`)
	cedictReference  = regexp.MustCompile(`^(see |variant of|old variant of|also written|abbr\. for|CL:)`)
	cedictWord       = regexp.MustCompile(`[\pL\pN_]+`)
	cedictSlogan     = regexp.MustCompile(`(?i)\b(slogan|motto)s?\b`)
	cedictLooseStop  = regexp.MustCompile(`\s+([.,;:!?])`)
)

func cleanCEDICT(s string) string {
	s = cedictNote.ReplaceAllString(s, " ")
	s = cedictLooseStop.ReplaceAllString(strings.Join(strings.Fields(s), " "), "$1")
	s = strings.Trim(s, " ;,")
	// Slogans and mottos describe a usage rather than translate the saying.
	if cedictNonEnglish.MatchString(s) || cedictReference.MatchString(s) || cedictSlogan.MatchString(s) {
		return ""
	}
	// Match whole Unicode words, leaving possessive endings intact.
	return cedictWord.ReplaceAllStringFunc(s, func(word string) string {
		switch word {
		case "sb":
			return "somebody"
		case "sth":
			return "something"
		}
		return word
	})
}

func formatCEDICT(s, kind string) string {
	if kind != corpus.CategoryProverb || s == "" {
		return s
	}
	for i, r := range s {
		if unicode.IsLetter(r) {
			s = s[:i] + string(unicode.ToUpper(r)) + s[i+utf8.RuneLen(r):]
			break
		}
	}
	switch s[len(s)-1] {
	case '.', '!', '?':
		return s
	}
	return s + "."
}

// Simplifier converts single characters using unambiguous CC-CEDICT mappings.
type Simplifier struct {
	mapping   map[rune]rune
	ambiguous map[rune]bool
}

// cedictDominantPercent is the share of a traditional rune's aligned
// occurrences that one counterpart must reach for an unambiguous mapping.
const cedictDominantPercent = 95

// LoadCEDICTSimplifier learns rune mappings from every entry whose traditional
// and simplified headwords have the same number of runes, aligned rune by rune.
// Identity pairs count too: 乾 stays 乾 in 乾坤 but becomes 干 in 乾淨. A
// traditional rune maps to its most frequent counterpart when that counterpart
// covers at least cedictDominantPercent of its occurrences; otherwise it is
// ambiguous. A rune whose dominant counterpart is itself is left unchanged.
func LoadCEDICTSimplifier(path string) (*Simplifier, error) {
	counts := make(map[rune]map[rune]int)
	err := readCEDICT(path, func(e cedictEntry) bool {
		if utf8.RuneCountInString(e.trad) != utf8.RuneCountInString(e.simp) {
			return true
		}
		simp := e.simp
		for _, trad := range e.trad {
			r, n := utf8.DecodeRuneInString(simp)
			simp = simp[n:]
			if counts[trad] == nil {
				counts[trad] = make(map[rune]int)
			}
			counts[trad][r]++
		}
		return true
	})
	if err != nil {
		return nil, fmt.Errorf("load CC-CEDICT simplifier %s: %w", path, err)
	}
	s := &Simplifier{mapping: make(map[rune]rune), ambiguous: make(map[rune]bool)}
	for trad, targets := range counts {
		total, top, topCount := 0, rune(0), 0
		for target, n := range targets {
			total += n
			if n > topCount || (n == topCount && target < top) {
				top, topCount = target, n
			}
		}
		switch {
		case topCount*100 < total*cedictDominantPercent:
			s.ambiguous[trad] = true
		case top != trad:
			s.mapping[trad] = top
		}
	}
	return s, nil
}

// Convert leaves unknown runes unchanged. An ambiguous rune rejects the
// entire sentence, returning an empty string and false.
func (s *Simplifier) Convert(text string) (string, bool) {
	var b strings.Builder
	b.Grow(len(text))
	for _, r := range text {
		if s.ambiguous[r] {
			return "", false
		}
		if simp, ok := s.mapping[r]; ok {
			r = simp
		}
		b.WriteRune(r)
	}
	return b.String(), true
}
