// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package normalize

import (
	"strings"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

// nextWord implements [A-Za-z][A-Za-z'-]*[A-Za-z]|[A-Za-z]. Greedily
// scan through interior apostrophes and hyphens, but end at the last letter.
func nextWord(s string) (word, rest string) {
	start := 0
	for start < len(s) && !asciiLetter(s[start]) {
		start++
	}
	if start == len(s) {
		return "", ""
	}
	end, i := start+1, start+1
	for ; i < len(s); i++ {
		c := s[i]
		if asciiLetter(c) {
			end = i + 1
		} else if c != '\'' && c != '-' {
			break
		}
	}
	return s[start:end], s[i:]
}

// TokenizeAndLemmatize returns a set of lowercase surface forms and resolved
// lemmas. Explicit lemmas take precedence over known headwords and guesses.
func TokenizeAndLemmatize(sentence string, lemmas map[string]string, knownHeadwords map[string]struct{}) map[string]struct{} {
	return TokenizeAndLemmatizeWithLookups(sentence, func(token string) (string, bool) {
		lemma, ok := lemmas[token]
		return lemma, ok
	}, func(token string) bool {
		_, known := knownHeadwords[token]
		return known
	})
}

// TokenizeAndLemmatizeWithLookups uses the same precedence as
// TokenizeAndLemmatize with caller-provided lemma and headword lookups.
func TokenizeAndLemmatizeWithLookups(sentence string, lookupLemma func(string) (string, bool), isKnown func(string) bool) map[string]struct{} {
	// A typical sentence contributes one surface form per word plus some
	// lemmas. A bounded hint avoids early growth without overallocating for a
	// long sentence made of repeated words or containing few ASCII tokens.
	matched := make(map[string]struct{}, min(len(sentence)/4, 16))
	for word, rest := nextWord(sentence); word != ""; word, rest = nextWord(rest) {
		n := len(word)
		if n < 2 {
			continue
		}
		token := strings.ToLower(word) // nextWord only matches ASCII.
		matched[token] = struct{}{}
		if lemma, ok := lookupLemma(token); ok {
			matched[lemma] = struct{}{}
			continue
		}
		if isKnown(token) {
			continue
		}
		switch {
		case n > 4 && strings.HasSuffix(token, "ies"):
			matched[token[:n-3]+"y"] = struct{}{}
		case n > 4 && strings.HasSuffix(token, "es"):
			matched[token[:n-2]] = struct{}{}
			matched[token[:n-1]] = struct{}{}
		case n > 3 && strings.HasSuffix(token, "s") && !strings.HasSuffix(token, "ss"):
			matched[token[:n-1]] = struct{}{}
		case n > 5 && strings.HasSuffix(token, "ing"):
			matched[token[:n-3]] = struct{}{}
			matched[token[:n-3]+"e"] = struct{}{}
		case n > 4 && strings.HasSuffix(token, "ed"):
			matched[token[:n-2]] = struct{}{}
			matched[token[:n-1]] = struct{}{}
		}
	}
	return matched
}

// ScoreExampleSentence returns the English token count and suitability score.
// A score of zero rejects the pair.
func ScoreExampleSentence(en, zh string) (wordCount, score int) {
	for word, rest := nextWord(en); word != ""; word, rest = nextWord(rest) {
		wordCount++
	}
	if wordCount < 4 || wordCount > 32 || pystr.Strip(zh) == "" {
		return wordCount, 0
	}
	switch {
	case 7 <= wordCount && wordCount <= 18:
		score = 90
	case 5 <= wordCount && wordCount <= 24:
		score = 75
	default:
		score = 55
	}
	first, _ := utf8.DecodeRuneInString(en)
	switch en[len(en)-1] {
	case '.', '!', '?':
		if pystr.IsUpper(first) {
			score += 8
		}
	}
	return wordCount, score
}
