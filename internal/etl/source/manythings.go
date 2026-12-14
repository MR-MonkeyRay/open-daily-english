// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"archive/zip"
	"compress/bzip2"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

var (
	manyThingsZIPEntries       = 10_000
	manyThingsZIPBytes   int64 = 128 << 20
)

// ParseManyThings streams bilingual examples from a TSV file or the first
// corpus member of a ZIP. maxRows limits raw lines; nil means unlimited.
func ParseManyThings(path string, maxRows *int) corpus.Examples {
	return func(yield func(corpus.Example, error) bool) {
		if err := readManyThings(path, maxRows, yield); err != nil {
			yield(corpus.Example{}, fmt.Errorf("parse ManyThings %s: %w", path, err))
		}
	}
}

func readManyThings(path string, maxRows *int, yield func(corpus.Example, error) bool) error {
	var input io.ReadCloser
	var err error
	if corpusSuffix(path) == ".zip" {
		z, err := zip.OpenReader(path)
		if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
			return err
		}
		// We stream the member without extracting it, so its path is immaterial.
		defer func() { _ = z.Close() }()
		if len(z.File) > manyThingsZIPEntries {
			return fmt.Errorf("zip contains more than %d entries", manyThingsZIPEntries)
		}
		const zipBzip2 = 12
		z.RegisterDecompressor(zipBzip2, func(r io.Reader) io.ReadCloser {
			return io.NopCloser(bzip2.NewReader(r))
		})
		var member *zip.File
		for _, f := range z.File {
			if member == nil {
				if strings.HasSuffix(f.Name, ".txt") && !strings.Contains(pystr.Lower(f.Name), "about") {
					member = f
				}
			} else if f.Name == member.Name {
				// Python chooses a name in archive order, then opens the last
				// entry with that name if the central directory repeats it.
				member = f
			}
		}
		if member == nil {
			return errors.New("contains no corpus .txt member")
		}
		input, err = member.Open()
		if err != nil {
			return err
		}
	} else {
		input, err = os.Open(path)
		if err != nil {
			return err
		}
	}
	defer func() { _ = input.Close() }()
	var reader io.Reader = input
	if corpusSuffix(path) == ".zip" {
		reader = &zipMemberReader{limited: io.LimitedReader{R: input, N: manyThingsZIPBytes}}
	}
	return streamManyThings(reader, maxRows, yield)
}

type zipMemberReader struct {
	limited io.LimitedReader
}

func (r *zipMemberReader) Read(p []byte) (int, error) {
	if r.limited.N > 0 || len(p) == 0 {
		return r.limited.Read(p)
	}
	// Do not accept a file as complete simply because it reached the limit.
	var extra [1]byte
	n, err := io.ReadFull(r.limited.R, extra[:])
	if n != 0 {
		return 0, fmt.Errorf("zip member exceeds %d decompressed bytes", manyThingsZIPBytes)
	}
	return 0, err
}

// A leading dot alone does not denote an extension in pathlib.Path.suffix.
func corpusSuffix(path string) string {
	name := filepath.Base(path)
	suffix := filepath.Ext(name)
	if suffix == name {
		return ""
	}
	return suffix
}

func streamManyThings(input io.Reader, maxRows *int, yield func(corpus.Example, error) bool) error {
	const defaultAttribution = "Tatoeba / ManyThings.org Bilingual Corpus · CC BY 2.0 FR"
	r := newTextReader(input)
	seen := make(map[[20]byte]struct{})
	for i := 0; ; i++ {
		line, err := r.readLine()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if maxRows != nil && i >= *maxRows {
			return nil
		}
		en, rest, ok := strings.Cut(strings.TrimSuffix(line, "\n"), "\t")
		if !ok {
			continue
		}
		zh, rest, _ := strings.Cut(rest, "\t")
		attr, _, _ := strings.Cut(rest, "\t")
		en, zh = normalize.NormalizeText(en), normalize.NormalizeText(zh)
		attr = normalize.NormalizeSingleLine(attr)
		if _, score := normalize.ScoreExampleSentence(en, zh); score == 0 {
			continue
		}
		key := normalize.SHA1Digest(en)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		digest := hex.EncodeToString(key[:12])
		if attr == "" {
			attr = defaultAttribution
		}
		if !yield(corpus.Example{
			SourceKey: "manythings:" + digest, EN: en, ZH: zh, Source: "manythings",
			RefID: new(digest[:12]), Attribution: pystr.Truncate(attr, 255), License: "CC-BY-2.0-FR",
		}, nil) {
			return nil
		}
	}
}
