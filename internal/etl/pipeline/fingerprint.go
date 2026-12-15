// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package pipeline

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/publish"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/quotemerge"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/seed"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/source"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

var pipelineRevision = sync.OnceValues(func() (string, error) {
	return revision(publish.SQLFiles(), seed.JSON(), source.AnalectsAlignment(),
		normalize.RulesRevision, quotemerge.Revision, source.QuoteRulesRevision, version.Current())
})

func revision(files fs.FS, seedJSON, alignment []byte, rules, mergeRules, quoteRules string, info version.Info) (string, error) {
	digest := sha256.New()
	add := func(path string, data []byte) {
		// Same framing as Python: big-endian path byte length, path, content.
		_, _ = digest.Write(binary.BigEndian.AppendUint32(nil, uint32(len(path))))
		_, _ = digest.Write([]byte(path))
		_, _ = digest.Write(data)
	}
	if err := fs.WalkDir(files, "sql", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		data, err := fs.ReadFile(files, path)
		if err != nil {
			return err
		}
		add(path, data)
		return nil
	}); err != nil {
		return "", fmt.Errorf("hash embedded SQL: %w", err)
	}
	add("seed/seed_corpus.json", seedJSON)
	add("source/analects_align.json", alignment)
	add("normalize.RulesRevision", []byte(rules))
	add("quotemerge.Revision", []byte(mergeRules))
	add("source.QuoteRulesRevision", []byte(quoteRules))
	add("version.Version", []byte(info.Version))
	add("version.GitCommit", []byte(info.GitCommit))
	return hex.EncodeToString(digest.Sum(nil)), nil
}

// Keep object fields in lexicographic JSON key order, including nested structs.
type fingerprintDocument struct {
	Kaikki              *kaikkiFingerprint `json:"kaikki"`
	MaxUpstreamExamples *int               `json:"max_upstream_examples"`
	MaxUpstreamWords    *int               `json:"max_upstream_words"`
	Mode                string             `json:"mode"`
	PipelineRevision    string             `json:"pipeline_revision"`
	SourceTag           string             `json:"source_tag"`
	UpstreamSHA256      map[string]string  `json:"upstream_sha256"`
}

type kaikkiFingerprint struct {
	MtimeNS int64  `json:"mtime_ns"`
	Path    string `json:"path"`
	Size    int64  `json:"size"`
}

func newFingerprintDocument(cfg config.JobSettings, mode, tag, rev string, digests map[string]string) (fingerprintDocument, error) {
	doc := fingerprintDocument{
		Mode: mode, SourceTag: tag, PipelineRevision: rev,
		MaxUpstreamWords: cfg.MaxUpstreamWords, MaxUpstreamExamples: cfg.MaxUpstreamExamples,
		UpstreamSHA256: make(map[string]string, len(digests)),
	}
	maps.Copy(doc.UpstreamSHA256, digests)
	if mode == config.ModeFull && cfg.KaikkiJSONLPath != nil {
		path := *cfg.KaikkiJSONLPath
		if !filepath.IsAbs(path) {
			cwd, err := os.Getwd()
			if err != nil {
				return doc, err
			}
			// Join/Abs would clean '..' before resolving symlinks.
			path = cwd + string(os.PathSeparator) + path
		}
		resolved, err := filepath.EvalSymlinks(path)
		if err != nil {
			return doc, err
		}
		st, err := os.Stat(resolved)
		if err != nil {
			return doc, err
		}
		doc.Kaikki = &kaikkiFingerprint{Path: resolved, Size: st.Size(), MtimeNS: st.ModTime().UnixNano()}
	}
	return doc, nil
}

func fingerprint(doc fingerprintDocument) (string, error) {
	data, err := encodeFingerprint(doc)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:]), nil
}

// encodeFingerprint matches json.dumps(sort_keys=True, separators=(',', ':'),
// ensure_ascii=True) for the fingerprint's string, integer and object fields.
func encodeFingerprint(doc fingerprintDocument) ([]byte, error) {
	var raw bytes.Buffer
	enc := json.NewEncoder(&raw)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(doc); err != nil {
		return nil, err
	}

	var ascii strings.Builder
	ascii.Grow(raw.Len())
	// Compact encoding has no raw whitespace outside strings except the
	// encoder's final newline. ASCII controls within strings already match.
	for _, r := range strings.TrimSuffix(raw.String(), "\n") {
		switch {
		case r < 0x7f:
			ascii.WriteByte(byte(r))
		case r <= 0xffff:
			appendEscape(&ascii, uint16(r))
		default:
			hi, lo := utf16.EncodeRune(r)
			appendEscape(&ascii, uint16(hi))
			appendEscape(&ascii, uint16(lo))
		}
	}
	return []byte(ascii.String()), nil
}

func appendEscape(b *strings.Builder, r uint16) {
	const digits = "0123456789abcdef"
	b.WriteString(`\u`)
	for _, shift := range []uint{12, 8, 4, 0} {
		b.WriteByte(digits[r>>shift&15])
	}
}
