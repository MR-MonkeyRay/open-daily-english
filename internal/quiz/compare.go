package quiz

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

const (
	minContainmentRunes = 2
	minFuzzyRunes       = 4
	maxFuzzyRunes       = 64 // Bound the edit-distance work on long definitions.
	runesPerEdit        = 5  // At most one edit per five runes in the longer item.
)

func headwordKey(word string) string {
	return comparisonKey(norm.NFKC.String(word))
}

func comparisonKey(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return unicode.ToLower(r)
	}, s)
}

func glossItems(zh string) []string {
	text := stripNotes(norm.NFKC.String(zh))
	var items []string
	for _, item := range strings.FieldsFunc(text, func(r rune) bool {
		return strings.ContainsRune(",;、/|。!?\r\n\u2028\u2029", r)
	}) {
		// A full stop separates items after consuming any POS abbreviation.
		for item != "" {
			var gloss string
			gloss, item, _ = strings.Cut(stripPOSPrefix(item), ".")
			if key := comparisonKey(gloss); key != "" {
				items = append(items, key)
			}
		}
	}
	return items
}

// stripNotes removes balanced, possibly nested notes without splitting items
// on the punctuation inside them. Unclosed brackets do not hide later items.
func stripNotes(s string) string {
	var out strings.Builder
	var closers []rune
	start, kept := 0, 0
	for i, r := range s {
		if n := len(closers); n > 0 && r == closers[n-1] {
			closers = closers[:n-1]
			if len(closers) == 0 {
				out.WriteString(s[kept:start])
				kept = i + utf8.RuneLen(r)
			}
			continue
		}
		if close := noteCloser(r); close != 0 {
			if len(closers) == 0 {
				start = i
			}
			closers = append(closers, close)
		}
	}
	if kept == 0 {
		return s
	}
	out.WriteString(s[kept:])
	return out.String()
}

func noteCloser(r rune) rune {
	switch r {
	case '(':
		return ')'
	case '[':
		return ']'
	case '【':
		return '】'
	case '〔':
		return '〕'
	}
	return 0
}

func stripPOSPrefix(s string) string {
	s = strings.TrimSpace(s)
	for {
		i := strings.IndexAny(s, ".:")
		if i < 0 {
			return s
		}
		code := strings.ToLower(strings.TrimSpace(s[:i]))
		switch code {
		case "vt", "vi", "aux", "num", "det", "art", "abbr", "pl":
		default:
			if lexicon.POSBit(code) == 0 {
				return s
			}
		}
		s = strings.TrimSpace(s[i+1:])
	}
}

func glossConflict(a, b []string) bool {
	for _, x := range a {
		for _, y := range b {
			if sameGloss(x, y) {
				return true
			}
		}
	}
	return false
}

func sameGloss(a, b string) bool {
	if a == b {
		return true
	}
	short, long := utf8.RuneCountInString(a), utf8.RuneCountInString(b)
	if short > long {
		short, long = long, short
		a, b = b, a
	}
	if short >= minContainmentRunes && strings.Contains(b, a) {
		return true
	}
	limit := long / runesPerEdit
	return short >= minFuzzyRunes && long <= maxFuzzyRunes &&
		long-short <= limit && editDistance(a, b) <= limit
}

// editDistance computes rune-based Levenshtein distance with one row.
// The caller bounds both strings to maxFuzzyRunes.
func editDistance(a, b string) int {
	bRunes := []rune(b)
	var row [maxFuzzyRunes + 1]int
	for j := 1; j <= len(bRunes); j++ {
		row[j] = j
	}
	for _, x := range a {
		diagonal := row[0]
		row[0]++
		for j, y := range bRunes {
			cost := 0
			if x != y {
				cost = 1
			}
			next := min(row[j]+1, row[j+1]+1, diagonal+cost)
			diagonal, row[j+1] = row[j+1], next
		}
	}
	return row[len(bRunes)]
}
