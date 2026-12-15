// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"compress/gzip"
	"os"
	"regexp"
	"strings"
	"unicode"
)

// QuoteRulesRevision is part of the import fingerprint. Bump it whenever
// a quote parser's filtering or selection rules change.
const QuoteRulesRevision = "2"

// Usage notes describe the expression rather than translate it.
var quoteUsage = regexp.MustCompile(`(?i)^(used (to|for|as|when|in|of|by)|describes?|describing|refers? to|referring to|said (of|to|about|when|by)|this (phrase|idiom|saying|proverb|expression)|many translations|often used|usually used)\b`)

// A daily quote must be fit to show anyone. Profane English disqualifies a
// clause, so another gloss may still win; profane Chinese drops the record.
// "cock" and "ass" are left out: roosters and donkeys appear in proverbs.
var (
	quoteProfaneEN = regexp.MustCompile(`(?i)\b(fuck\w*|shit\w*|cunts?|bitch\w*|assholes?|whores?|sluts?|piss(es|ed|ing)?|` +
		`sexual(ly)?|actual sex|sex-crazy|prostitut\w*|brothels?|obscene|lust(s|ful|ing)?)\b`)
	quoteProfaneZH = regexp.MustCompile(`[屄屌肏屎尿屁婊嫖娼]|他妈的|操你|茅坑|茅房`)
)

// chinesePunctuation leaves Latin abbreviations and decimal points intact.
func chinesePunctuation(s string) string {
	runes := []rune(strings.ReplaceAll(s, "──", "——"))
	for i, r := range runes {
		if i == 0 || !unicode.Is(unicode.Han, runes[i-1]) {
			continue
		}
		switch r {
		case ';', ',', ':', '?', '!':
			runes[i] = r + ('！' - '!')
		case '.':
			if i+1 == len(runes) || unicode.IsSpace(runes[i+1]) || unicode.Is(unicode.Han, runes[i+1]) {
				runes[i] = '。'
			}
		}
	}
	return string(runes)
}

// Unlike the English Kaikki import, compressed quote inputs require a
// complete gzip header even if the member contains no lines.
func openQuoteLines(path string) (*bufio.Reader, func(), error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	r := bufio.NewReader(f)
	if corpusSuffix(path) != ".gz" {
		return r, func() { _ = f.Close() }, nil
	}
	gz, err := gzip.NewReader(r)
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	gz.Multistream(false)
	return bufio.NewReader(&kaikkiGzip{input: r, member: gz}), func() {
		_ = gz.Close()
		_ = f.Close()
	}, nil
}
