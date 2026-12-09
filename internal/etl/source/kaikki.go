// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

var kaikkiLineLimit = 256 << 20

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

func decodeKaikkiObject(raw []byte) (map[string]any, error) {
	if !utf8.Valid(raw) {
		return nil, errors.New("invalid UTF-8 in JSON")
	}
	// v1 replaces unpaired surrogate escapes with U+FFFD. Keep the
	// parser's strict Unicode check on lines that may contain escapes.
	if bytes.Contains(raw, []byte(`\u`)) && !jsontext.Value(raw).IsValid(jsontext.AllowDuplicateNames(true)) {
		return nil, errors.New("invalid JSON or Unicode escape")
	}
	// v1 replaces each map value wholesale, including nested duplicate
	// objects and keys whose type changes. Unmarshal also rejects trailing data.
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, err
	}
	if obj == nil {
		return nil, errors.New("expected a JSON object")
	}
	return obj, nil
}

func kaikkiWord(raw []byte) (corpus.Word, error) {
	// Validate the entire object before filtering; lexical fields are read
	// only for English entries.
	obj, err := decodeKaikkiObject(raw)
	if err != nil {
		return corpus.Word{}, err
	}
	if obj["lang_code"] != "en" {
		return corpus.Word{}, nil
	}
	word, err := optionalString(obj["word"])
	if err != nil {
		return corpus.Word{}, fmt.Errorf("word: %w", err)
	}
	word = pystr.Strip(word)
	sw := normalize.StripWord(word)
	if sw == "" || pystr.Len(word) > 96 {
		return corpus.Word{}, nil
	}
	rawPOS, err := optionalString(obj["pos"])
	if err != nil {
		return corpus.Word{}, fmt.Errorf("pos: %w", err)
	}
	pos := normalize.CanonicalizePOS(rawPOS)
	uk, us, err := kaikkiPronunciations(obj["sounds"])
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

func kaikkiPronunciations(raw any) (uk, us *string, err error) {
	err = visitObjects(raw, func(sound map[string]any) (bool, error) {
		ipa, err := optionalString(sound["ipa"])
		if err != nil || ipa == "" {
			return true, err
		}
		var british, american bool
		err = visitStrings(sound["tags"], false, func(tag string) bool {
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

func kaikkiGlosses(obj map[string]any) (zh, en []string, err error) {
	err = visitObjects(obj["translations"], func(tr map[string]any) (bool, error) {
		switch code := tr["code"].(type) {
		case []any, map[string]any:
			return false, errors.New("unhashable translation code")
		case string:
			if code == "zh" || code == "cmn" {
				word, err := optionalString(tr["word"])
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
	err = visitObjects(obj["senses"], func(sense map[string]any) (bool, error) {
		err := visitStrings(sense["glosses"], true, func(raw string) bool {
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

func visitObjects(raw any, visit func(map[string]any) (bool, error)) error {
	if !jsonTruthy(raw) {
		return nil
	}
	list, ok := raw.([]any)
	if !ok {
		return fmt.Errorf("expected a list of objects, got %T", raw)
	}
	for _, item := range list {
		obj, ok := item.(map[string]any)
		if !ok {
			return fmt.Errorf("expected an object, got %T", item)
		}
		if more, err := visit(obj); err != nil || !more {
			return err
		}
	}
	return nil
}

func visitStrings(raw any, skipFalsy bool, visit func(string) bool) error {
	if !jsonTruthy(raw) {
		return nil
	}
	switch values := raw.(type) {
	case []any:
		for _, v := range values {
			if skipFalsy && !jsonTruthy(v) { // normalize_text ignores false values.
				continue
			}
			s, ok := v.(string)
			if !ok {
				return fmt.Errorf("expected a string, got %T", v)
			}
			if !visit(s) {
				break
			}
		}
	case string:
		// Python also iterates a string by code point.
		for _, r := range values {
			if !visit(string(r)) {
				break
			}
		}
	default:
		return fmt.Errorf("expected strings, got %T", raw)
	}
	return nil
}

func optionalString(v any) (string, error) {
	if !jsonTruthy(v) {
		return "", nil
	}
	if s, ok := v.(string); ok {
		return s, nil
	}
	return "", fmt.Errorf("expected a string, got %T", v)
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
