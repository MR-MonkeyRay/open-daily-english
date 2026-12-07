// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package pystr

import (
	"strings"
	"unicode/utf8"
)

// DecodeUTF8Replace decodes UTF-8 with Python's errors="replace" behavior.
// Each maximal invalid subpart becomes one U+FFFD replacement character.
func DecodeUTF8Replace(src []byte) string {
	if utf8.Valid(src) {
		return string(src)
	}
	var out strings.Builder
	out.Grow(len(src))
	for len(src) != 0 {
		if src[0] < utf8.RuneSelf {
			out.WriteByte(src[0])
			src = src[1:]
			continue
		}
		r, size := utf8.DecodeRune(src)
		if r != utf8.RuneError || size != 1 {
			out.WriteRune(r)
			src = src[size:]
			continue
		}
		out.WriteRune(utf8.RuneError)
		src = src[invalidSubpartSize(src):]
	}
	return out.String()
}

func invalidSubpartSize(src []byte) int {
	lead := src[0]
	var want int
	switch {
	case lead >= 0xc2 && lead <= 0xdf:
		want = 2
	case lead >= 0xe0 && lead <= 0xef:
		want = 3
	case lead >= 0xf0 && lead <= 0xf4:
		want = 4
	default:
		return 1
	}
	// An invalid second byte makes the lead byte alone the maximal subpart.
	if len(src) < 2 || !continuation(src[1]) {
		return 1
	}
	if lead == 0xe0 && src[1] < 0xa0 || lead == 0xed && src[1] >= 0xa0 ||
		lead == 0xf0 && src[1] < 0x90 || lead == 0xf4 && src[1] >= 0x90 {
		return 1
	}
	n := 2
	for n < want && n < len(src) && continuation(src[n]) {
		n++
	}
	return n
}

func continuation(b byte) bool { return b >= 0x80 && b <= 0xbf }
