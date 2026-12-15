// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package normalize

import (
	"cmp"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

func nfkc(text string) string {
	normalized := norm.NFKC.String(text)
	if strings.Contains(normalized, norm.GraphemeJoiner) {
		return normalizeWithoutStreamLimit(text)
	}
	return normalized
}

type combiningRune struct {
	r   rune
	ccc uint8
}

// normalizeWithoutStreamLimit runs only when NFKC encounters an explicit or
// inserted CGJ. Decomposing one code point at a time avoids inserted CGJs;
// canonical ordering and pairwise composition then span the full run. Removing
// CGJs from NFKC's output would not restore reordering or composition.
func normalizeWithoutStreamLimit(text string) string {
	rs := make([]combiningRune, 0, utf8.RuneCountInString(text))
	marks := 0
	order := func() {
		slices.SortStableFunc(rs[marks:], func(a, b combiningRune) int {
			return cmp.Compare(a.ccc, b.ccc)
		})
	}
	for _, r := range text {
		s := norm.NFKD.String(string(r))
		for len(s) != 0 {
			d, size := utf8.DecodeRuneInString(s)
			ccc := norm.NFD.PropertiesString(s).CCC()
			if ccc == 0 {
				order()
				marks = len(rs) + 1
			}
			rs = append(rs, combiningRune{d, ccc})
			s = s[size:]
		}
	}
	order()

	starter, n := -1, 0
	var lastCCC uint8
	for _, v := range rs {
		if starter >= 0 && (lastCCC == 0 || lastCCC < v.ccc) {
			pair := string([]rune{rs[starter].r, v.r})
			combined := norm.NFC.String(pair)
			if r, size := utf8.DecodeRuneInString(combined); size == len(combined) {
				rs[starter].r = r
				continue
			}
		}
		if v.ccc == 0 {
			starter = n
		}
		rs[n] = v
		n++
		lastCCC = v.ccc
	}
	var out strings.Builder
	out.Grow(len(text))
	for _, v := range rs[:n] {
		out.WriteRune(v.r)
	}
	return out.String()
}
