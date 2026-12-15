package quiz

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

const (
	minContainmentRunes = 2
	minFuzzyRunes       = 4
	maxFuzzyRunes       = 64 // Bound the edit-distance work on long definitions.
	runesPerEdit        = 5  // At most one edit per five runes in the longer item.
)

func headwordKey(word string) string {
	return comparisonKey(strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Mn, r) {
			return -1
		}
		if r == 'ʼ' || r == '’' {
			return '\''
		}
		return r
	}, norm.NFKD.String(word)))
}

func comparisonKey(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return unicode.ToLower(r)
	}, s)
}

type glossItem struct {
	key   string
	runes int
}

func glossItems(zh, pos string) []glossItem {
	text := stripNotes(norm.NFKC.String(zh))
	var items []glossItem
	// Keep periods inside ellipses and English abbreviations until keying.
	for item := range strings.FieldsFuncSeq(text, isGlossSeparator) {
		key := comparisonKey(stripPOSPrefix(item))
		if key == "" {
			continue
		}
		n := utf8.RuneCountInString(key)
		// Keep lexical endings such as 地 in the noun 草地.
		if n >= 2 && (pos == "adj" || pos == "adv") {
			last, size := utf8.DecodeLastRuneInString(key)
			if last == '的' || (pos == "adv" && last == '地') {
				key = key[:len(key)-size]
				n--
			}
		}
		items = append(items, glossItem{key, n})
	}
	return items
}

// isGlossSeparator reports whether r separates gloss items in NFKC text.
func isGlossSeparator(r rune) bool {
	return strings.ContainsRune(",;、/|。!?\r\n\u2028\u2029", r)
}

// stripNotes replaces balanced, possibly nested notes with item boundaries.
// Unclosed brackets do not hide later items.
func stripNotes(s string) string {
	var out strings.Builder
	var closers []rune
	start, kept := 0, 0
	for i, r := range s {
		if n := len(closers); n > 0 && r == closers[n-1] {
			closers = closers[:n-1]
			if len(closers) == 0 {
				out.WriteString(s[kept:start])
				out.WriteByte(';')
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
	case '〈':
		return '〉'
	case '{':
		return '}'
	}
	return 0
}

func stripPOSPrefix(s string) string {
	s = strings.TrimSpace(s)
	// Accept both "vt. & vi." and "vt & vi.", but consume only complete
	// prefixes so an unknown abbreviation remains part of the gloss.
	rest := s
	for {
		i := strings.IndexAny(rest, ".:&")
		if i < 0 {
			return s
		}
		code := strings.ToLower(strings.TrimSpace(rest[:i]))
		if _, ok := normalize.POSAliasMap[code]; !ok && code != "det" {
			return s
		}
		sep := rest[i]
		rest = strings.TrimSpace(rest[i+1:])
		if sep != '&' {
			s = rest
			rest = strings.TrimSpace(strings.TrimPrefix(rest, "&"))
		}
	}
}

func glossConflict(a, b []glossItem) bool {
	for _, x := range a {
		for _, y := range b {
			if sameGloss(x, y) {
				return true
			}
		}
	}
	return false
}

func sameGloss(a, b glossItem) bool {
	if a.key == b.key {
		return true
	}
	if a.runes > b.runes {
		a, b = b, a
	}
	if a.runes >= minContainmentRunes && strings.Contains(b.key, a.key) {
		return true
	}
	limit := b.runes / runesPerEdit
	return limit > 0 && a.runes >= minFuzzyRunes && b.runes <= maxFuzzyRunes &&
		b.runes-a.runes <= limit && editDistance(a.key, b.key, limit) <= limit
}

// editDistance returns the rune-based Levenshtein distance, or any value
// above limit when no match is possible. Inputs are bounded by maxFuzzyRunes.
func editDistance(a, b string, limit int) int {
	var letters [maxFuzzyRunes + 1]rune
	var row [maxFuzzyRunes + 1]int
	n := 0
	for _, r := range b {
		n++
		letters[n], row[n] = r, n
	}
	i := 0
	for _, x := range a {
		i++
		// A path outside this band already costs more than limit.
		lo, hi := max(1, i-limit), min(n, i+limit)
		diagonal := row[lo-1]
		row[lo-1] = i
		rowMin := i
		for j := lo; j <= hi; j++ {
			cost := 0
			if x != letters[j] {
				cost = 1
			}
			next := min(row[j-1]+1, row[j]+1, diagonal+cost)
			diagonal, row[j] = row[j], next
			rowMin = min(rowMin, next)
		}
		if rowMin > limit {
			return limit + 1
		}
	}
	return row[n]
}
