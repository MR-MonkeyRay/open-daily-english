// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"errors"
	"io"
	"strings"
	"testing"
)

type oneByteReader string

func (r *oneByteReader) Read(p []byte) (int, error) {
	if len(*r) == 0 {
		return 0, io.EOF
	}
	p[0] = (*r)[0]
	*r = (*r)[1:]
	return 1, nil
}

type errorAfterReader struct {
	data []byte
	err  error
}

func (r *errorAfterReader) Read(p []byte) (int, error) {
	if len(r.data) == 0 {
		return 0, r.err
	}
	p[0] = r.data[0]
	r.data = r.data[1:]
	return 1, nil
}

func TestTextReaderUniversalNewlinesAndReplacement(t *testing.T) {
	raw := oneByteReader("a\r\nb\rc\n\xe1\x80d")
	r := newTextReader(&raw)
	for i, want := range []string{"a\n", "b\n", "c\n", "�d"} {
		got, err := r.readLine()
		if err != nil || got != want {
			t.Fatalf("line %d = (%q, %v), want (%q, nil)", i, got, err, want)
		}
	}
	if got, err := r.readLine(); got != "" || !errors.Is(err, io.EOF) {
		t.Fatalf("after final line = (%q, %v), want EOF", got, err)
	}
}

func TestTextReaderPropagatesNonEOFErrorMidLine(t *testing.T) {
	want := errors.New("broken input")
	r := newTextReader(&errorAfterReader{data: []byte("partial"), err: want})
	if got, err := r.readLine(); got != "" || !errors.Is(err, want) {
		t.Fatalf("readLine() = (%q, %v), want empty and %v", got, err, want)
	}

	csv := newCSVReader(&errorAfterReader{data: []byte("partial"), err: want})
	if got, err := csv.readRecord(); got != nil || !errors.Is(err, want) {
		t.Fatalf("readRecord() = (%#v, %v), want nil and %v", got, err, want)
	}
}

func TestDictReaderPythonDialectAndMapping(t *testing.T) {
	input := "a,a,b\r\n1,2,3,extra\r\nshort\r\n\r\n4,\"line 1\r\nline 2\",6\r\n"
	r := newDictReader(strings.NewReader(input))

	row, err := r.readRow()
	if err != nil || row.get("a") != "2" || row.get("b") != "3" || len(row.extra()) != 1 || row.extra()[0] != "extra" {
		t.Fatalf("first row = %#v, extra %#v, %v", row, row.extra(), err)
	}
	row, err = r.readRow()
	// The later duplicate `a` header is missing and therefore overwrites the
	// first column with DictReader's None rest value.
	if err != nil || row.value("a").present || row.value("b").present {
		t.Fatalf("short row = %#v, %v", row, err)
	}
	row, err = r.readRow()
	if err != nil || row.get("a") != "line 1\nline 2" || row.get("b") != "6" {
		t.Fatalf("multiline row = %#v, %v", row, err)
	}
	if _, err := r.readRow(); !errors.Is(err, io.EOF) {
		t.Fatalf("readRow() error = %v, want EOF", err)
	}
}

func TestCSVReaderMatchesNonStrictQuoteEdges(t *testing.T) {
	tests := []struct {
		input string
		want  []string
	}{
		{"1,\"x\"oops,2\n", []string{"1", "xoops", "2"}},
		{"1,\"x\"\"oops,2\n", []string{"1", "x\"oops,2\n"}},
		{"1,\"x", []string{"1", "x"}},
		{"\x00,2\n", []string{"\x00", "2"}},
		{" a, \"b\"\n", []string{" a", " \"b\""}},
	}
	for _, tt := range tests {
		r := newCSVReader(strings.NewReader(tt.input))
		got, err := r.readRecord()
		if err != nil || !slicesEqual(got, tt.want) {
			t.Errorf("readRecord(%q) = %#v, %v; want %#v", tt.input, got, err, tt.want)
		}
	}
}

func TestCSVReaderFieldLimit(t *testing.T) {
	r := newCSVReader(strings.NewReader(strings.Repeat("x", csvFieldSizeLimit+1) + "\n"))
	if _, err := r.readRecord(); err == nil || !strings.Contains(err.Error(), "field larger than field limit") {
		t.Fatalf("readRecord() error = %v, want field limit", err)
	}
}

func slicesEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
