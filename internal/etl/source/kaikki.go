// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

var kaikkiLineLimit = 64 << 20

// ParseKaikki streams English entries from JSONL or JSONL.GZ. maxRows limits
// the number of words yielded after filtering; nil means unlimited.
func ParseKaikki(path string, maxRows *int) corpus.Words {
	return func(yield func(corpus.Word, error) bool) {
		if err := readKaikki(path, maxRows, yield); err != nil {
			yield(corpus.Word{}, fmt.Errorf("parse Kaikki %s: %w", path, err))
		}
	}
}

func readKaikki(path string, maxRows *int, yield func(corpus.Word, error) bool) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	var input io.Reader = f
	if corpusSuffix(path) == ".gz" {
		compressed := bufio.NewReader(f)
		gz, err := gzip.NewReader(compressed)
		if errors.Is(err, io.EOF) {
			return nil // Python gzip accepts an empty file.
		}
		if err != nil {
			return err
		}
		defer func() { _ = gz.Close() }()
		gz.Multistream(false)
		input = &kaikkiGzip{input: compressed, member: gz}
	}

	r := bufio.NewReader(input)
	count := 0
	for line := 1; ; line++ {
		raw, err := readKaikkiLine(r, line)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if maxRows != nil && count >= *maxRows {
			return nil
		}
		// bytes.strip() is ASCII-only; pass nonblank lines to JSON verbatim.
		if len(bytes.Trim(raw, " \t\n\r\v\f")) == 0 {
			continue
		}
		word, err := kaikkiWord(raw)
		if err != nil {
			return fmt.Errorf("line %d: %w", line, err)
		}
		if word.Word != "" {
			count++
			if !yield(word, nil) {
				return nil
			}
		}
	}
}

// ReadSlice exposes at most one buffered fragment at a time. Check the
// limit before appending it to the line; do not retain the LF delimiter.
func readKaikkiLine(r *bufio.Reader, lineNo int) ([]byte, error) {
	var line []byte
	for {
		fragment, err := r.ReadSlice('\n')
		if err == nil {
			fragment = fragment[:len(fragment)-1]
		}
		if len(fragment) > kaikkiLineLimit-len(line) {
			return nil, lineLimitError(lineNo, kaikkiLineLimit)
		}
		switch {
		case err == nil:
			if line == nil {
				return fragment, nil
			}
			return appendLineBytes(line, fragment, kaikkiLineLimit), nil
		case errors.Is(err, io.EOF):
			if len(line) == 0 && len(fragment) == 0 {
				return nil, io.EOF
			}
			return appendLineBytes(line, fragment, kaikkiLineLimit), nil
		case errors.Is(err, bufio.ErrBufferFull):
			line = appendLineBytes(line, fragment, kaikkiLineLimit)
		default:
			return nil, err
		}
	}
}

// Python's gzip reader allows zero padding after each gzip member.
type kaikkiGzip struct {
	input     *bufio.Reader
	member    *gzip.Reader
	memberEOF bool
}

func (g *kaikkiGzip) Read(p []byte) (int, error) {
	for {
		if g.memberEOF {
			for {
				next, err := g.input.Peek(1)
				if err != nil {
					return 0, err
				}
				if next[0] != 0 {
					break
				}
				_, _ = g.input.Discard(1)
			}
			if err := g.member.Reset(g.input); err != nil {
				return 0, err
			}
			g.member.Multistream(false)
			g.memberEOF = false
		}
		n, err := g.member.Read(p)
		if !errors.Is(err, io.EOF) {
			return n, err
		}
		g.memberEOF = true
		if n > 0 {
			return n, nil
		}
	}
}

type kaikkiEntry struct {
	Language     jsontext.Value `json:"lang_code"`
	Word         jsontext.Value `json:"word"`
	POS          jsontext.Value `json:"pos"`
	Sounds       jsontext.Value `json:"sounds"`
	Translations jsontext.Value `json:"translations"`
	Senses       jsontext.Value `json:"senses"`
}

type kaikkiSound struct {
	IPA  jsontext.Value `json:"ipa"`
	Tags jsontext.Value `json:"tags"`
}

type kaikkiTranslation struct {
	Code jsontext.Value `json:"code"`
	Word jsontext.Value `json:"word"`
}

type kaikkiSense struct {
	Glosses jsontext.Value `json:"glosses"`
}

func decodeKaikkiObject(raw []byte) (*kaikkiEntry, error) {
	if !utf8.Valid(raw) {
		return nil, errors.New("invalid UTF-8 in JSON")
	}
	// Validate the whole line, including ignored fields and overwritten values,
	// without materializing their object trees. Keep the float64 range check
	// formerly performed by the generic v1 decoder.
	dec := jsontext.NewDecoder(bytes.NewBuffer(raw), jsontext.AllowDuplicateNames(true))
	for {
		token, err := dec.ReadToken()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if token.Kind() == '0' {
			if _, err := token.Float(); err != nil {
				return nil, err
			}
		}
	}
	var entry *kaikkiEntry
	// v2 matches field names exactly. Raw leaves defer type checks until
	// lexical fields are consumed and replace wholesale on duplicate keys.
	if err := jsonv2.Unmarshal(raw, &entry, jsontext.AllowDuplicateNames(true)); err != nil {
		return nil, err
	}
	if entry == nil {
		return nil, errors.New("expected a JSON object")
	}
	return entry, nil
}

// lexicalTruthy implements the existing Python-style falsy handling without
// decoding containers. raw is a validated token without surrounding whitespace.
func lexicalTruthy(raw jsontext.Value) bool {
	switch raw.Kind() {
	case 0, 'n', 'f':
		return false
	case '[', '{':
		return len(bytes.TrimSpace(raw[1:len(raw)-1])) != 0
	case '"':
		return len(raw) != 2
	case '0':
		number, _ := strconv.ParseFloat(string(raw), 64) // Range and syntax were already checked.
		return number != 0
	default:
		return true
	}
}

func lexicalString(raw jsontext.Value) (string, error) {
	if !lexicalTruthy(raw) {
		return "", nil
	}
	return requiredString(raw)
}

func requiredString(raw jsontext.Value) (string, error) {
	if raw.Kind() != '"' {
		return "", fmt.Errorf("expected a string, got JSON kind %s", raw.Kind())
	}
	var value string
	err := jsonv2.Unmarshal(raw, &value)
	return value, err
}

func kaikkiWord(raw []byte) (corpus.Word, error) {
	// Validate the entire object before filtering; lexical fields are read
	// only for English entries.
	obj, err := decodeKaikkiObject(raw)
	if err != nil {
		return corpus.Word{}, err
	}
	if language, _ := lexicalString(obj.Language); language != "en" {
		return corpus.Word{}, nil
	}
	word, err := lexicalString(obj.Word)
	if err != nil {
		return corpus.Word{}, fmt.Errorf("word: %w", err)
	}
	word = pystr.Strip(normalize.StripControls(word))
	sw := normalize.StripWord(word)
	if sw == "" || pystr.Len(word) > 96 {
		return corpus.Word{}, nil
	}
	rawPOS, err := lexicalString(obj.POS)
	if err != nil {
		return corpus.Word{}, fmt.Errorf("pos: %w", err)
	}
	pos := normalize.CanonicalizePOS(rawPOS)
	uk, us, err := kaikkiPronunciations(obj.Sounds)
	if err != nil {
		return corpus.Word{}, fmt.Errorf("sounds: %w", err)
	}
	zh, en, err := kaikkiGlosses(obj)
	if err != nil {
		return corpus.Word{}, err
	}
	if len(zh) == 0 && len(en) == 0 {
		return corpus.Word{}, nil
	}
	sense := normalize.Sense{POS: pos, Source: "kaikki"}
	if len(zh) != 0 {
		sense.ZH = new(strings.Join(zh[:min(5, len(zh))], "；"))
	}
	if len(en) != 0 {
		sense.EN = new(strings.Join(en, "; "))
	}
	return corpus.Word{
		Word: word, SW: sw, IPAUK: uk, IPAUS: us, POSMask: int(lexicon.POSBit(pos)),
		Senses: []normalize.Sense{sense},
	}, nil
}

func kaikkiPronunciations(raw jsontext.Value) (uk, us *string, err error) {
	err = visitObjects(raw, func(sound kaikkiSound) (bool, error) {
		ipa, err := lexicalString(sound.IPA)
		ipa = normalize.StripControls(ipa)
		if err != nil || ipa == "" {
			return true, err
		}
		var british, american bool
		err = visitStrings(sound.Tags, false, func(tag string) bool {
			switch pystr.Lower(tag) {
			case "received-pronunciation", "uk":
				british = true
			case "general-american", "us":
				american = true
			}
			return true
		})
		if err != nil {
			return false, err
		}
		if uk == nil && (british || !american) {
			uk = &ipa
		}
		if us == nil && !british {
			us = &ipa
		}
		return true, nil
	})
	return uk, us, err
}

func kaikkiGlosses(obj *kaikkiEntry) (zh, en []string, err error) {
	err = visitObjects(obj.Translations, func(tr kaikkiTranslation) (bool, error) {
		switch tr.Code.Kind() {
		case '[', '{':
			return false, errors.New("unhashable translation code")
		case '"':
			code, err := requiredString(tr.Code)
			if err != nil {
				return false, err
			}
			if code == "zh" || code == "cmn" {
				word, err := lexicalString(tr.Word)
				if err != nil {
					return false, err
				}
				if gloss := normalize.NormalizeText(word); gloss != "" && !slices.Contains(zh, gloss) {
					zh = append(zh, gloss)
				}
			}
		}
		return true, nil
	})
	if err != nil {
		return nil, nil, fmt.Errorf("translations: %w", err)
	}
	err = visitObjects(obj.Senses, func(sense kaikkiSense) (bool, error) {
		err := visitStrings(sense.Glosses, true, func(raw string) bool {
			if gloss := normalize.NormalizeText(raw); gloss != "" && !slices.Contains(en, gloss) {
				en = append(en, gloss)
				return false
			}
			return true
		})
		return len(en) < 3, err
	})
	if err != nil {
		return nil, nil, fmt.Errorf("senses: %w", err)
	}
	return zh, en, nil
}

func visitObjects[T any](raw jsontext.Value, visit func(T) (bool, error)) error {
	return visitArray(raw, func(value jsontext.Value) (bool, error) {
		if value.Kind() != '{' {
			return false, fmt.Errorf("expected an object, got JSON kind %s", value.Kind())
		}
		var item T
		if err := jsonv2.Unmarshal(value, &item, jsontext.AllowDuplicateNames(true)); err != nil {
			return false, err
		}
		return visit(item)
	})
}

func visitArray(raw jsontext.Value, visit func(jsontext.Value) (bool, error)) error {
	if !lexicalTruthy(raw) {
		return nil
	}
	if raw.Kind() != '[' {
		return fmt.Errorf("expected a list, got JSON kind %s", raw.Kind())
	}
	dec := jsontext.NewDecoder(bytes.NewBuffer(raw), jsontext.AllowDuplicateNames(true))
	if _, err := dec.ReadToken(); err != nil {
		return err
	}
	for dec.PeekKind() != ']' {
		value, err := dec.ReadValue()
		if err != nil {
			return err
		}
		if more, err := visit(value); err != nil || !more {
			return err
		}
	}
	return nil
}

func visitStrings(raw jsontext.Value, skipFalsy bool, visit func(string) bool) error {
	if raw.Kind() == '"' {
		// Python also iterates a string by code point.
		value, err := requiredString(raw)
		if err != nil {
			return err
		}
		for _, r := range value {
			if !visit(string(r)) {
				break
			}
		}
		return nil
	}
	return visitArray(raw, func(value jsontext.Value) (bool, error) {
		if skipFalsy && !lexicalTruthy(value) {
			return true, nil
		}
		s, err := requiredString(value)
		return err == nil && visit(s), err
	})
}

func jsonTruthy(v any) bool {
	switch v := v.(type) {
	case nil:
		return false
	case bool:
		return v
	case float64:
		return v != 0
	case string:
		return v != ""
	case []any:
		return len(v) != 0
	case map[string]any:
		return len(v) != 0
	default:
		return true
	}
}
