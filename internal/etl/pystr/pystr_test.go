// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package pystr

import (
	"bytes"
	"reflect"
	"strings"
	"testing"
)

func TestDecodeUTF8ReplaceMatchesPythonMaximalSubparts(t *testing.T) {
	tests := []struct {
		hex  []byte
		want string
	}{
		{[]byte("valid \xe2\x82\xac"), "valid €"},
		{[]byte{0x80, 0x80}, "��"},
		{[]byte{0xc0, 0x80}, "��"},
		{[]byte{0xe0, 0x80, 0x80}, "���"},
		{[]byte{0xe0, 0x9f}, "��"},
		{[]byte{0xe0, 0xa0}, "�"},
		{[]byte{0xe1, 0x80}, "�"},
		{[]byte{0xe1, 0x80, 'A'}, "�A"},
		{[]byte{0xe1, 'A', 0x80}, "�A�"},
		{[]byte{0xed, 0xa0, 0x80}, "���"},
		{[]byte{0xed, 0x9f}, "�"},
		{[]byte{0xf0, 0x80, 0x80, 0x80}, "����"},
		{[]byte{0xf0, 0x8f, 0x80}, "���"},
		{[]byte{0xf0, 0x90, 0x80}, "�"},
		{[]byte{0xf1, 0x80}, "�"},
		{[]byte{0xf1, 0x80, 0x80}, "�"},
		{[]byte{0xf1, 0x80, 0x80, 'A'}, "�A"},
		{[]byte{0xf4, 0x90, 0x80, 0x80}, "����"},
		{[]byte{0xf4, 0x8f, 0x80}, "�"},
		{[]byte{0xf5, 0x80, 0x80, 0x80}, "����"},
	}
	for _, tt := range tests {
		if got := DecodeUTF8Replace(tt.hex); got != tt.want {
			t.Errorf("DecodeUTF8Replace(%x) = %q, want %q", tt.hex, got, tt.want)
		}
	}

	// Exercise every split point so callers can stream bytes without changing
	// replacement boundaries.
	input := []byte("a\xe1\x80b\xf1\x80\x80c")
	for split := range len(input) + 1 {
		joined := bytes.Join([][]byte{input[:split], input[split:]}, nil)
		if got, want := DecodeUTF8Replace(joined), "a�b�c"; got != want {
			t.Fatalf("split %d: got %q, want %q", split, got, want)
		}
	}
}

func TestWhitespaceHelpers(t *testing.T) {
	const spaces = "\t\n\v\f\r\x1c\x1d\x1e\x1f \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
	if got := Strip(spaces + "a" + spaces); got != "a" {
		t.Fatalf("Strip() = %q, want a", got)
	}
	if got, want := Split("a\x1fb\u0085c\u2007d"), []string{"a", "b", "c", "d"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Split() = %#v, want %#v", got, want)
	}
	for _, r := range spaces {
		if !IsSpace(r) {
			t.Errorf("IsSpace(%U) = false", r)
		}
	}
	for _, r := range "\x00\x1b\u180e\u200b\ufeff" {
		if IsSpace(r) {
			t.Errorf("IsSpace(%U) = true", r)
		}
	}
}

func TestSplitLines(t *testing.T) {
	tests := []struct {
		in   string
		want []string
	}{
		{"", []string{}},
		{"\r\n", []string{""}},
		{"\r\r\n", []string{"", ""}},
		{"\na\n\nb\n", []string{"", "a", "", "b"}},
		{"\x0ba\x0cb\x1cc\x1dd\x1ee\u0085f\u2028g\u2029h", []string{"", "a", "b", "c", "d", "e", "f", "g", "h"}},
		{"\x1fa\x1fb", []string{"\x1fa\x1fb"}},
	}
	for _, tt := range tests {
		if got := SplitLines(tt.in); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("SplitLines(%q) = %#v, want %#v", tt.in, got, tt.want)
		}
	}
}

func TestUnicodeCaseConversion(t *testing.T) {
	lower := map[string]string{
		"İSTANBUL": "i̇stanbul",
		"ΟΣ":       "ος",
		"ΟΣΑ":      "οσα",
		"ΣΟΣ":      "σος",
		"Σ":        "σ",
		"AΣ́":      "aς́",
		"AΣ́B":     "aσ́b",
		"AΣ B":     "aς b",
		"AǅKẞß":    "aǆkßß",
	}
	for in, want := range lower {
		if got := Lower(in); got != want {
			t.Errorf("Lower(%q) = %q, want %q", in, got, want)
		}
	}
	const longIgnorable = "........................................"
	if got, want := Lower("ΟΣ"+longIgnorable+"A"), "οσ"+longIgnorable+"a"; got != want {
		t.Errorf("Lower() bounded final-sigma lookahead = %q, want %q", got, want)
	}
	if got, want := Lower("ΟΣ"+longIgnorable+" "), "ος"+longIgnorable+" "; got != want {
		t.Errorf("Lower() bounded final-sigma lookahead = %q, want %q", got, want)
	}
	if got, want := Lower("AΣ\u0301\u2019B AΣ\u0301\u2019 "), "aσ\u0301\u2019b aς\u0301\u2019 "; got != want {
		t.Errorf("Lower() case-ignorable context = %q, want %q", got, want)
	}
	for in, want := range map[string]string{
		"AΣʰ": "aςʰ",
		"ʰΣ":  "ʰσ",
		"AΣͅ": "aςͅ",
		"ͅΣ":  "ͅσ",
	} {
		if got := Lower(in); got != want {
			t.Errorf("Lower(%q) with cased case-ignorable = %q, want %q", in, got, want)
		}
	}
	if got, want := Upper("ﬃ ı i İ ß ς σ"), "FFI I I İ SS Σ Σ"; got != want {
		t.Errorf("Upper() = %q, want %q", got, want)
	}
	if IsUpper('ǅ') || !IsUpper('Σ') || IsUpper('ß') || IsUpper('1') || !IsUpper('Ⅰ') {
		t.Error("IsUpper does not match Python for representative code points")
	}
}

func TestCodePointOperations(t *testing.T) {
	const in = "鱼🦉é𠀀尾"
	if got := Len(in); got != 6 {
		t.Fatalf("Len() = %d, want 6", got)
	}
	tests := []struct {
		n    int
		want string
	}{{0, ""}, {1, "鱼"}, {3, "鱼🦉e"}, {99, in}, {-1, "鱼🦉é𠀀"}, {-99, ""}}
	for _, tt := range tests {
		if got := Truncate(in, tt.n); got != tt.want {
			t.Errorf("Truncate(%q, %d) = %q, want %q", in, tt.n, got, tt.want)
		}
	}
}

func TestDigitSemantics(t *testing.T) {
	tests := []struct {
		in      string
		digit   bool
		value   int
		parseOK bool
	}{
		{"", false, 0, false},
		{"123", true, 123, true},
		{"１２３", true, 123, true},
		{"١٢٣", true, 123, true},
		{"𝟡", true, 9, true},
		{"²", true, 0, false},
		{"⑴", true, 0, false},
		{"፩", true, 0, false},
		{"1_2", false, 0, false},
		{"-1", false, 0, false},
	}
	for _, tt := range tests {
		if got := IsDigit(tt.in); got != tt.digit {
			t.Errorf("IsDigit(%q) = %t, want %t", tt.in, got, tt.digit)
		}
		got, ok := ParseDigits(tt.in)
		if got != tt.value || ok != tt.parseOK {
			t.Errorf("ParseDigits(%q) = (%d, %t), want (%d, %t)", tt.in, got, ok, tt.value, tt.parseOK)
		}
	}
	if _, ok := ParseDigits(strings.Repeat("1", 4301)); ok {
		t.Error("ParseDigits accepted a string beyond Python's default conversion limit")
	}
	if _, ok := ParseDigits(strings.Repeat("9", 100)); ok {
		t.Error("ParseDigits accepted an int overflow")
	}
}
