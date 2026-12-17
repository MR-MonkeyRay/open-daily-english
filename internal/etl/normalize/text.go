// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package normalize applies the ETL's lexical, example-sentence, and quote rules.
package normalize

import (
	"crypto/sha1" // Stable corpus keys must match the Python ETL.
	"encoding/hex"
	"slices"
	"strings"
	"unicode"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

// RulesRevision is part of the import fingerprint. Bump it whenever a
// normalization rule changes, including changes in the underlying Unicode rules.
const RulesRevision = "3"

func asciiLetter(c byte) bool {
	c |= 0x20
	return 'a' <= c && c <= 'z'
}

// StripWord removes non-ASCII alphanumerics, lowercases, and caps at 128 characters.
func StripWord(word string) string {
	var out strings.Builder
	for i := 0; i < len(word) && out.Len() < 128; i++ {
		c := word[i]
		switch {
		case asciiLetter(c):
			c |= 0x20
		case c >= '0' && c <= '9':
		default:
			continue
		}
		if out.Cap() == 0 {
			out.Grow(min(len(word), 128))
		}
		out.WriteByte(c)
	}
	return out.String()
}

// StripControls removes C0, DEL, and C1 from single-line fields.
func StripControls(text string) string {
	return stripControls(text, false)
}

// StripMultilineControls keeps LF and tab in prose. Translate legacy line
// delimiters to LF, preserving the structure of glosses without storing them.
func StripMultilineControls(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	return stripControls(text, true)
}

func stripControls(text string, multiline bool) string {
	control := func(r rune) bool {
		return (r < ' ' || (r >= 0x7f && r <= 0x9f)) && (!multiline || (r != '\n' && r != '\t'))
	}
	if !strings.ContainsFunc(text, control) {
		return text
	}
	return strings.Map(func(r rune) rune {
		if !control(r) {
			return r
		}
		if multiline {
			switch {
			case pystr.IsLineBreak(r):
				return '\n'
			case pystr.IsSpace(r):
				return ' '
			}
		}
		return -1
	}, text)
}

var lineEscapes = strings.NewReplacer("\\n", "\n", "\\r", "")

// NormalizeText applies NFKC, decodes literal backslash-n/backslash-r sequences,
// strips HTML-style tags, and collapses whitespace within nonempty lines.
func NormalizeText(text string) string {
	normalized := nfkc(text)
	if strings.ContainsRune(normalized, '\\') {
		normalized = lineEscapes.Replace(normalized)
	}
	return collapseSpace(StripMultilineControls(stripTags(normalized)))
}

// NormalizeSingleLine normalizes prose without merging words across line breaks.
func NormalizeSingleLine(text string) string {
	return strings.ReplaceAll(NormalizeText(text), "\n", " ")
}

func stripTags(s string) string {
	var out strings.Builder
	kept, scan := 0, 0
	for {
		start := strings.IndexByte(s[scan:], '<')
		if start < 0 {
			break
		}
		start += scan
		end := strings.IndexByte(s[start+1:], '>')
		if end < 0 {
			break
		}
		scan = start + end + 2
		if end == 0 { // <> does not match <[^>]+>.
			continue
		}
		if kept == 0 {
			out.Grow(len(s))
		}
		out.WriteString(s[kept:start])
		kept = scan
	}
	if kept == 0 {
		return s
	}
	out.WriteString(s[kept:])
	return out.String()
}

// collapseSpace defers copying until an interior gap actually changes. Leading
// and trailing gaps alone can be removed by returning a substring.
func collapseSpace(s string) string {
	var out strings.Builder
	start, end := -1, 0
	var sep byte
	for i, r := range s {
		if pystr.IsSpace(r) {
			if sep == 0 {
				sep = ' '
				end = i
			}
			if pystr.IsLineBreak(r) {
				sep = '\n'
			}
			continue
		}
		if start < 0 {
			start = i
		} else if sep != 0 && (i-end != 1 || s[end] != sep) {
			if out.Cap() == 0 {
				out.Grow(len(s))
			}
			out.WriteString(s[start:end])
			out.WriteByte(sep)
			start = i
		}
		sep = 0
	}
	if start < 0 {
		return ""
	}
	if sep == 0 {
		end = len(s)
	}
	if out.Cap() == 0 {
		return s[start:end]
	}
	out.WriteString(s[start:end])
	return out.String()
}

// NormalizeTags merges lowercase tags into a sorted CSV string of up to 128
// code points. A nonempty tier is lowercased but not trimmed or split.
func NormalizeTags(raw, tier string) *string {
	tags := make(map[string]struct{})
	for tag := range strings.FieldsFuncSeq(pystr.Lower(pystr.Strip(raw)), func(r rune) bool {
		return r == ',' || r == '|' || pystr.IsSpace(r)
	}) {
		if tag := StripControls(tag); tag != "" {
			tags[tag] = struct{}{}
		}
	}
	if tier = StripControls(tier); tier != "" {
		tags[pystr.Lower(tier)] = struct{}{}
	}
	if len(tags) == 0 {
		return nil
	}
	sorted := make([]string, 0, len(tags))
	for tag := range tags {
		sorted = append(sorted, tag)
	}
	slices.Sort(sorted)
	result := pystr.Truncate(strings.Join(sorted, ","), 128)
	return &result
}

// QuoteENKey returns the text hashed for an English-keyed quote. Unlike the
// merge's spelling comparison, it preserves punctuation and internal spaces.
func QuoteENKey(en string) string {
	return pystr.Lower(pystr.Strip(en))
}

// QuoteZHKey keys Chinese quote text; it does not produce display text. It
// applies NFKC, removes whitespace, Unicode punctuation (P*), symbols (S*) and
// invisible format characters (Cf), and lowercases Latin letters, as SHA1Hex
// would, so callers that compare keys directly agree with quote_hash.
func QuoteZHKey(zh string) string {
	return pystr.Lower(strings.Map(func(r rune) rune {
		if pystr.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, nfkc(zh)))
}

// SHA1Hex returns the stable corpus key for the trimmed, lowercased input.
func SHA1Hex(text string) string {
	digest := SHA1Digest(text)
	return hex.EncodeToString(digest[:])
}

// SHA1Digest returns the binary form of the stable corpus key.
func SHA1Digest(text string) [20]byte {
	return sha1.Sum([]byte(pystr.Lower(pystr.Strip(text))))
}
