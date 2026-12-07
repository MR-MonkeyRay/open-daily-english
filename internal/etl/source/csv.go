// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"errors"
	"fmt"
	"io"
)

const csvFieldSizeLimit = 131072

type csvReader struct {
	text *textReader
}

func newCSVReader(r io.Reader) *csvReader {
	return &csvReader{text: newTextReader(r)}
}

type csvState uint8

const (
	startRecord csvState = iota
	startField
	inField
	inQuotedField
	quoteInQuotedField
)

func (r *csvReader) readRecord() ([]string, error) {
	state := startRecord
	fields := make([]string, 0, 16)
	field := make([]rune, 0, 64)
	appendRune := func(ch rune) error {
		if len(field) >= csvFieldSizeLimit {
			return fmt.Errorf("field larger than field limit (%d)", csvFieldSizeLimit)
		}
		field = append(field, ch)
		return nil
	}
	saveField := func() {
		fields = append(fields, string(field))
		field = field[:0]
	}

	// Enforce the physical line limit before interpreting CSV quoting.
	for {
		line, err := r.text.readLine()
		if err != nil {
			if !errors.Is(err, io.EOF) || state == startRecord {
				return nil, err
			}
			saveField()
			return fields, nil
		}
		for _, ch := range line {
			switch state {
			case startRecord:
				if ch == '\n' {
					return fields, nil
				}
				state = startField
				fallthrough
			case startField:
				switch ch {
				case ',':
					saveField()
				case '\n':
					saveField()
					return fields, nil
				case '"':
					state = inQuotedField
				default:
					if err := appendRune(ch); err != nil {
						return nil, err
					}
					state = inField
				}
			case inField:
				switch ch {
				case ',':
					saveField()
					state = startField
				case '\n':
					saveField()
					return fields, nil
				default:
					if err := appendRune(ch); err != nil {
						return nil, err
					}
				}
			case inQuotedField:
				if ch == '"' {
					state = quoteInQuotedField
				} else if err := appendRune(ch); err != nil {
					return nil, err
				}
			case quoteInQuotedField:
				switch ch {
				case '"':
					if err := appendRune(ch); err != nil {
						return nil, err
					}
					state = inQuotedField
				case ',':
					saveField()
					state = startField
				case '\n':
					saveField()
					return fields, nil
				default:
					if err := appendRune(ch); err != nil {
						return nil, err
					}
					state = inField
				}
			}
		}
	}
}

type dictValue struct {
	text    string
	present bool
}

type dictRow struct {
	fields  []string
	columns map[string]int
	headerN int
}

func (r dictRow) value(key string) dictValue {
	i, ok := r.columns[key]
	if !ok || i >= len(r.fields) {
		return dictValue{}
	}
	return dictValue{text: r.fields[i], present: true}
}

func (r dictRow) get(key string) string { return r.value(key).text }

func (r dictRow) extra() []string {
	if len(r.fields) <= r.headerN {
		return nil
	}
	return r.fields[r.headerN:]
}

type dictReader struct {
	csv     *csvReader
	header  []string
	columns map[string]int
}

func newDictReader(r io.Reader) *dictReader {
	return &dictReader{csv: newCSVReader(r)}
}

func (r *dictReader) readRow() (dictRow, error) {
	if r.header == nil {
		header, err := r.csv.readRecord()
		if err != nil {
			return dictRow{}, err
		}
		r.header = header
		r.columns = make(map[string]int, len(header))
		for i, key := range header {
			r.columns[key] = i // Duplicate headers: the later column wins.
		}
	}
	for {
		fields, err := r.csv.readRecord()
		if err != nil {
			return dictRow{}, err
		}
		if len(fields) == 0 { // DictReader skips blank records after its header.
			continue
		}
		return dictRow{fields: fields, columns: r.columns, headerN: len(r.header)}, nil
	}
}
