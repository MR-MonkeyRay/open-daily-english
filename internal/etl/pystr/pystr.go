// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package pystr implements the Python string semantics used by the ETL.
package pystr

import (
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/language"
)

var (
	lowerCasers = sync.Pool{New: func() any {
		c := cases.Lower(language.Und, cases.HandleFinalSigma(false))
		return &c
	}}
	upperCasers = sync.Pool{New: func() any {
		c := cases.Upper(language.Und)
		return &c
	}}
)

// IsSpace reports whether r is whitespace for Python str.split and str.strip.
func IsSpace(r rune) bool {
	// Python includes the four ASCII information separators, unlike Go's
	// unicode.White_Space table.
	return r >= '\x1c' && r <= '\x1f' || unicode.IsSpace(r)
}

// Strip removes Python whitespace from both ends of s.
func Strip(s string) string {
	return strings.TrimFunc(s, IsSpace)
}

// Split implements Python str.split() with no separator.
func Split(s string) []string {
	result := make([]string, 0)
	start := -1
	for i, r := range s {
		if IsSpace(r) {
			if start >= 0 {
				result = append(result, s[start:i])
				start = -1
			}
		} else if start < 0 {
			start = i
		}
	}
	if start >= 0 {
		result = append(result, s[start:])
	}
	return result
}

// IsLineBreak reports whether r terminates a line for Python str.splitlines.
func IsLineBreak(r rune) bool {
	switch r {
	case '\n', '\v', '\f', '\r', '\x1c', '\x1d', '\x1e', '\u0085', '\u2028', '\u2029':
		return true
	default:
		return false
	}
}

func lines(s string) func(func(string) bool) {
	return func(yield func(string) bool) {
		start := 0
		for i, r := range s {
			if i < start { // The LF of a CRLF pair was consumed with the CR.
				continue
			}
			if !IsLineBreak(r) {
				continue
			}
			if !yield(s[start:i]) {
				return
			}
			_, size := utf8.DecodeRuneInString(s[i:])
			start = i + size
			if r == '\r' && start < len(s) && s[start] == '\n' {
				start++
			}
		}
		if start < len(s) {
			yield(s[start:])
		}
	}
}

// SplitLines implements Python str.splitlines().
func SplitLines(s string) []string {
	result := make([]string, 0)
	for line := range lines(s) {
		result = append(result, line)
	}
	return result
}

// Len returns the number of Unicode code points in s, like Python len(str).
func Len(s string) int {
	return utf8.RuneCountInString(s)
}

// Truncate returns s[:n] using Python's code-point indexing semantics.
func Truncate(s string, n int) string {
	if n == 0 || s == "" {
		return ""
	}
	if n > 0 {
		if len(s) <= n {
			return s
		}
		count := 0
		for i := range s {
			if count == n {
				return s[:i]
			}
			count++
		}
		return s
	}
	length := utf8.RuneCountInString(s)
	n += length
	if n <= 0 {
		return ""
	}
	if n >= length {
		return s
	}
	for i := range s {
		if n == 0 {
			return s[:i]
		}
		n--
	}
	return s
}

// Lower implements Python's full Unicode str.lower mapping.
func Lower(s string) string {
	if result, ascii := asciiLower(s); ascii {
		return result
	}
	s = markFinalSigma(s)
	c := lowerCasers.Get().(*cases.Caser)
	c.Reset()
	result := c.String(s)
	c.Reset()
	lowerCasers.Put(c)
	return result
}

func markFinalSigma(s string) string {
	if !strings.ContainsRune(s, '\u03a3') {
		return s
	}
	runes := []rune(s)
	followsCased := make([]bool, len(runes))
	cased := false
	for i := len(runes) - 1; i >= 0; i-- {
		followsCased[i] = cased
		switch {
		case isCaseIgnorable(runes[i]):
		case isCased(runes[i]):
			cased = true
		default:
			cased = false
		}
	}
	precededCased := false
	changed := false
	for i, r := range runes {
		if r == '\u03a3' && precededCased && !followsCased[i] {
			runes[i] = '\u03c2'
			changed = true
		}
		switch {
		case isCaseIgnorable(r):
		case isCased(r):
			precededCased = true
		default:
			precededCased = false
		}
	}
	if !changed {
		return s
	}
	return string(runes)
}

func isCased(r rune) bool {
	return unicode.IsUpper(r) || unicode.IsLower(r) || unicode.IsTitle(r) ||
		unicode.Is(unicode.Other_Uppercase, r) || unicode.Is(unicode.Other_Lowercase, r)
}

func isCaseIgnorable(r rune) bool {
	if unicode.Is(unicode.Mn, r) || unicode.Is(unicode.Me, r) ||
		unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Lm, r) || unicode.Is(unicode.Sk, r) {
		return true
	}
	switch r {
	case '\'', '.', ':', '\u00b7', '\u0387', '\u055f', '\u05f4',
		'\u2018', '\u2019', '\u2024', '\u2027', '\ufe13', '\ufe52',
		'\ufe55', '\uff07', '\uff0e', '\uff1a':
		return true
	default:
		return false
	}
}

// Upper implements Python's full Unicode str.upper mapping.
func Upper(s string) string {
	if result, ascii := asciiUpper(s); ascii {
		return result
	}
	c := upperCasers.Get().(*cases.Caser)
	c.Reset()
	result := c.String(s)
	c.Reset()
	upperCasers.Put(c)
	return result
}

func asciiLower(s string) (string, bool) {
	first := -1
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return "", false
		}
		if first < 0 && s[i] >= 'A' && s[i] <= 'Z' {
			first = i
		}
	}
	if first < 0 {
		return s, true
	}
	b := []byte(s)
	for i := first; i < len(b); i++ {
		if b[i] >= 'A' && b[i] <= 'Z' {
			b[i] += 'a' - 'A'
		}
	}
	return string(b), true
}

func asciiUpper(s string) (string, bool) {
	first := -1
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return "", false
		}
		if first < 0 && s[i] >= 'a' && s[i] <= 'z' {
			first = i
		}
	}
	if first < 0 {
		return s, true
	}
	b := []byte(s)
	for i := first; i < len(b); i++ {
		if b[i] >= 'a' && b[i] <= 'z' {
			b[i] -= 'a' - 'A'
		}
	}
	return string(b), true
}

// IsUpper implements Python str.isupper for a single code point.
func IsUpper(r rune) bool {
	return unicode.IsUpper(r) || unicode.Is(unicode.Other_Uppercase, r)
}

// IsDigit implements Python str.isdigit. It accepts Unicode decimal digits and
// the legacy non-decimal digit characters for which Python returns true.
func IsDigit(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if !unicode.IsDigit(r) && !isOtherDigit(r) {
			return false
		}
	}
	return true
}

// ParseDigits parses a Python digit string when every code point is a Unicode
// decimal digit. Values rejected by Python int(), values beyond Python's
// default 4,300-digit limit, and values overflowing Go int return (0, false).
func ParseDigits(s string) (int, bool) {
	if s == "" {
		return 0, false
	}
	const maxDigits = 4300
	maxInt := int(^uint(0) >> 1)
	value := 0
	count := 0
	for _, r := range s {
		count++
		if count > maxDigits {
			return 0, false
		}
		digit, ok := decimalValue(r)
		if !ok || value > (maxInt-digit)/10 {
			return 0, false
		}
		value = value*10 + digit
	}
	return value, true
}

func decimalValue(r rune) (int, bool) {
	if r >= '0' && r <= '9' {
		return int(r - '0'), true
	}
	if r <= 0xffff {
		for _, rr := range unicode.Digit.R16 {
			if uint16(r) < rr.Lo {
				break
			}
			if uint16(r) <= rr.Hi && (uint16(r)-rr.Lo)%rr.Stride == 0 {
				return int((uint16(r)-rr.Lo)/rr.Stride) % 10, true
			}
		}
		return 0, false
	}
	for _, rr := range unicode.Digit.R32 {
		if uint32(r) < rr.Lo {
			break
		}
		if uint32(r) <= rr.Hi && (uint32(r)-rr.Lo)%rr.Stride == 0 {
			return int((uint32(r)-rr.Lo)/rr.Stride) % 10, true
		}
	}
	return 0, false
}

// isOtherDigit is Unicode's stable Other_Digit set. These characters satisfy
// Python isdigit but are intentionally rejected by Python int.
func isOtherDigit(r rune) bool {
	switch {
	case r >= 0x00b2 && r <= 0x00b3, r == 0x00b9,
		r >= 0x1369 && r <= 0x1371, r == 0x19da, r == 0x2070,
		r >= 0x2074 && r <= 0x2079, r >= 0x2080 && r <= 0x2089,
		r >= 0x2460 && r <= 0x2468, r >= 0x2474 && r <= 0x247c,
		r >= 0x2488 && r <= 0x2490, r == 0x24ea,
		r >= 0x24f5 && r <= 0x24fd, r == 0x24ff,
		r >= 0x2776 && r <= 0x277e, r >= 0x2780 && r <= 0x2788,
		r >= 0x278a && r <= 0x2792, r >= 0x10a40 && r <= 0x10a43,
		r >= 0x10e60 && r <= 0x10e68, r >= 0x11052 && r <= 0x1105a,
		r >= 0x1f100 && r <= 0x1f10a:
		return true
	default:
		return false
	}
}
