// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package normalize

import (
	"slices"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

// POSBitMap maps canonical POS codes to their database mask bits. Treat as read-only.
var POSBitMap = map[string]int{
	"n": 1, "v": 2, "adj": 4, "adv": 8, "prep": 16, "pron": 32,
	"conj": 64, "interj": 128, "phrase": 256,
}

// POSAliasMap maps source POS labels to canonical codes. Treat as read-only.
var POSAliasMap = map[string]string{
	"n": "n", "noun": "n", "abbr": "n", "pl": "n", "num": "n", "art": "n",
	"pref": "n", "suf": "n", "suff": "n", "comb": "n", "un": "n", "na": "n",
	"v": "v", "vt": "v", "vi": "v", "verb": "v", "aux": "v", "vbl": "v",
	"pp": "v", "imp": "v", "p": "v", "pret": "v",
	"a": "adj", "adj": "adj", "adjective": "adj", "s": "adj", "superl": "adj",
	"r": "adv", "adv": "adv", "adverb": "adv", "ad": "adv",
	"prep": "prep", "preposition": "prep", "pron": "pron", "pronoun": "pron",
	"conj": "conj", "conjunction": "conj",
	"int": "interj", "interj": "interj", "interjection": "interj", "exclam": "interj", "intj": "interj",
	"phrase": "phrase", "idiom": "phrase", "proverb": "phrase", "phr": "phrase", "st": "phrase", "pr": "phrase",
}

// CanonicalizePOS maps source labels to short codes, defaulting to phrase or noun.
func CanonicalizePOS(raw string) string {
	token := strings.TrimRight(pystr.Lower(pystr.Strip(raw)), ".")
	if strings.ContainsAny(token, "&/") {
		// The Python compound branch strips again after trimming trailing dots.
		token = pystr.Strip(token)
		if i := strings.IndexFunc(token, func(r rune) bool {
			return r == '&' || r == '/' || pystr.IsSpace(r)
		}); i >= 0 {
			token = token[:i]
		}
		if canon, ok := POSAliasMap[strings.TrimRight(token, ".")]; ok {
			return canon
		}
		return "n"
	}
	if canon, ok := POSAliasMap[token]; ok {
		return canon
	}
	if strings.ContainsRune(token, ' ') {
		return "phrase"
	}
	return "n"
}

// ComputePOSMask merges the bits of all canonicalized POS labels.
func ComputePOSMask(positions []string) int {
	mask := 0
	for _, pos := range positions {
		mask |= POSBitMap[CanonicalizePOS(pos)]
	}
	return mask
}

// ExchangePair is one ECDICT inflection key and its raw value.
type ExchangePair struct {
	Key, Value string
}

// Exchange lists unique keys in first-insertion order.
type Exchange []ExchangePair

// ParseECDICTExchange parses slash-separated pairs, updating duplicate keys in place.
func ParseECDICTExchange(raw string) Exchange {
	var exchange Exchange
	for part := range strings.SplitSeq(raw, "/") {
		key, value, ok := strings.Cut(part, ":")
		if !ok {
			continue
		}
		key, value = pystr.Strip(StripControls(key)), pystr.Strip(StripControls(value))
		if key == "" || value == "" {
			continue
		}
		if i := slices.IndexFunc(exchange, func(p ExchangePair) bool { return p.Key == key }); i >= 0 {
			exchange[i].Value = value
		} else {
			exchange = append(exchange, ExchangePair{Key: key, Value: value})
		}
	}
	return exchange
}

// Sense contains POS-aligned glosses. A missing gloss is nil.
type Sense struct {
	POS    string
	ZH, EN *string
	Source string
}

// SplitBilingualSenses groups deduplicated glosses in first-seen POS order,
// visiting Chinese before English. The optional source defaults to "ecdict".
func SplitBilingualSenses(definition, translation string, source ...string) []Sense {
	origin := "ecdict"
	if len(source) != 0 {
		origin = source[0]
	}
	zh, en := NormalizeText(translation), NormalizeText(definition)
	var storage [9]senseBucket // One bucket per canonical POS.
	buckets := registerSenses(storage[:0], zh, 0)
	buckets = registerSenses(buckets, en, 1)
	if len(buckets) == 0 && (zh != "" || en != "") {
		return []Sense{{POS: "n", ZH: nullable(zh), EN: nullable(en), Source: origin}}
	}
	out := make([]Sense, len(buckets))
	for i, b := range buckets {
		out[i] = Sense{POS: b.pos, ZH: b.gloss[0].joined("；"), EN: b.gloss[1].joined("; "), Source: origin}
	}
	return out
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

type senseBucket struct {
	pos   string
	gloss [2]glosses // Chinese, then English.
}

// Most buckets have one gloss. Keep it inline and allocate a slice only when
// a second distinct gloss needs to be kept.
type glosses struct {
	first string
	more  []string
}

func (g *glosses) add(s string) {
	if g.first == "" {
		g.first = s
	} else if g.first != s && !slices.Contains(g.more, s) {
		g.more = append(g.more, s)
	}
}

func (g glosses) joined(sep string) *string {
	if len(g.more) == 0 {
		return nullable(g.first)
	}
	return nullable(g.first + sep + strings.Join(g.more, sep))
}

func registerSenses(buckets []senseBucket, block string, lang int) []senseBucket {
	for line := range strings.SplitSeq(block, "\n") {
		if line == "" || (line[0] == '[' && strings.ContainsRune(line, ']')) {
			continue
		}
		pos, gloss := "n", line
		if label, matchedGloss, ok := posLine(line); ok {
			if canon, known := POSAliasMap[pystr.Lower(label)]; known {
				pos, gloss = canon, matchedGloss
			}
		} else if strings.ContainsRune(line, ' ') && pystr.Len(line) < 25 {
			pos = "phrase"
		}

		i := slices.IndexFunc(buckets, func(b senseBucket) bool { return b.pos == pos })
		if i < 0 {
			i = len(buckets)
			buckets = append(buckets, senseBucket{pos: pos})
		}
		buckets[i].gloss[lang].add(gloss)
	}
	return buckets
}

// posLine matches the Python POS-line regexp on normalized, nonempty lines.
// NormalizeText has already collapsed Unicode whitespace to ASCII spaces and
// stripped trailing spaces. Track the last viable dot: a greedy compound match
// can fall back to an earlier dot if a later label has no gloss.
func posLine(line string) (label, gloss string, ok bool) {
	end, glossStart := 0, -1
	for {
		start := end
		for end < len(line) && asciiLetter(line[end]) {
			end++
		}
		if end-start < 1 || end-start > 10 {
			break
		}
		if start == 0 {
			label = line[:end]
		}
		if end < len(line) && line[end] == '.' {
			end++
			next := skipSpace(line, end)
			if next < len(line) {
				glossStart = next
			}
		}
		end = skipSpace(line, end)
		if end == len(line) || (line[end] != '&' && line[end] != '/') {
			break
		}
		end = skipSpace(line, end+1)
	}
	if glossStart >= 0 {
		return label, line[glossStart:], true
	}
	return "", "", false
}

func skipSpace(line string, i int) int {
	for i < len(line) && line[i] == ' ' {
		i++
	}
	return i
}
