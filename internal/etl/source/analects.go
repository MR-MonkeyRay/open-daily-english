// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bytes"
	_ "embed"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"slices"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

var (
	analectsFileLimit    int64 = 16 << 20
	analectsSectionLimit       = 1 << 20
)

// Only one-to-one matches: Legge sometimes splits or combines paragraphs.
//
//go:embed analects_align.json
var analectsAlignment []byte

// AnalectsAlignment returns a copy of the embedded alignment for fingerprinting.
func AnalectsAlignment() []byte {
	return bytes.Clone(analectsAlignment)
}

var analectsSpeakers = map[string]string{
	"子": "Confucius", "孔子": "Confucius", "曾子": "Zengzi", "有子": "Youzi",
	"子夏": "Zixia", "子贡": "Zigong", "子游": "Ziyou", "子张": "Zizhang", "子路": "Zilu",
}

var leggeSpeakers = map[string]string{
	"The Master": "Confucius", "Confucius": "Confucius",
	"The philosopher Tsǎng": "Zengzi", "The philosopher Yû": "Youzi",
	"Tsze-hsiâ": "Zixia", "Tsze-hsîâ": "Zixia", "Tsze-kung": "Zigong",
	"Tsze-yû": "Ziyou", "Tsze-chang": "Zizhang", "Tsze-lû": "Zilu",
}

// ParseAnalects pairs chinese-poetry's lunyu.json with James Legge's translation.
// chapterPaths must contain all 20 Standard Ebooks XHTML files in book order.
func ParseAnalects(lunyuPath string, chapterPaths []string) corpus.Quotes {
	return ParseAnalectsWithAlignment(lunyuPath, chapterPaths, analectsAlignment)
}

// ParseAnalectsWithAlignment pairs exactly the books in the supplied JSON table.
// Use ParseAnalects for the complete upstream edition.
func ParseAnalectsWithAlignment(lunyuPath string, chapterPaths []string, alignment []byte) corpus.Quotes {
	return func(yield func(corpus.Quote, error) bool) {
		if err := readAnalects(lunyuPath, chapterPaths, alignment, yield); err != nil {
			yield(corpus.Quote{}, fmt.Errorf("parse Analects: %w", err))
		}
	}
}

func readAnalects(lunyuPath string, chapterPaths []string, alignment []byte, yield func(corpus.Quote, error) bool) error {
	var table map[int][][2]int
	if err := decodeAnalectsJSON("analects_align.json", alignment, &table); err != nil {
		return err
	}
	if len(chapterPaths) != len(table) {
		return fmt.Errorf("chapter-%d.xhtml: got %d book paths, want %d per analects_align.json",
			min(len(chapterPaths), len(table))+1, len(chapterPaths), len(table))
	}
	raw, err := readAnalectsFile(lunyuPath)
	if err != nil {
		return err
	}
	var books []struct {
		Paragraphs []string `json:"paragraphs"`
	}
	if err := decodeAnalectsJSON(lunyuPath, raw, &books); err != nil {
		return err
	}
	if len(books) != len(table) {
		return fmt.Errorf("%s: book %d: got %d books, want %d", lunyuPath, min(len(books), len(table))+1, len(books), len(table))
	}

	var counts analectsCounts
	for i, path := range chapterPaths {
		book := i + 1
		pairs := table[book]
		if pairs == nil {
			return fmt.Errorf("analects_align.json: missing book %d", book)
		}
		paragraphs := books[i].Paragraphs
		if paragraphs == nil {
			return fmt.Errorf("%s: book %d: missing paragraphs", lunyuPath, book)
		}
		chapters, err := readLeggeBook(path, book)
		if err != nil {
			return fmt.Errorf("book %d: %w", book, err)
		}
		for j, pair := range pairs {
			paragraph, chapter := pair[0], pair[1]
			if paragraph < 1 || paragraph > len(paragraphs) {
				return fmt.Errorf("analects_align.json: book %d pair %d: %s: no paragraph %d", book, j+1, lunyuPath, paragraph)
			}
			id := fmt.Sprintf("chapter-%d-%d", book, chapter)
			en, ok := chapters[id]
			if chapter < 1 || !ok {
				return fmt.Errorf("analects_align.json: book %d pair %d: %s: no section %s", book, j+1, path, id)
			}
			q, keep := counts.quote(paragraphs[paragraph-1], en)
			if !keep {
				continue
			}
			q.Attribution = fmt.Sprintf("Analects %d.%d · tr. James Legge via Standard Ebooks · zh: chinese-poetry (MIT)", book, chapter)
			if !yield(q, nil) {
				return nil
			}
		}
	}
	slog.Info("Analects", "kept", counts.kept, "not_zh_saying", counts.notZH, "not_en_saying", counts.notEN,
		"speaker_mismatch", counts.mismatch, "zh_too_long", counts.longZH, "en_too_long", counts.longEN)
	return nil
}

func readAnalectsFile(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, analectsFileLimit+1))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if int64(len(data)) > analectsFileLimit {
		return nil, fmt.Errorf("%s: exceeds %d bytes", path, analectsFileLimit)
	}
	return data, nil
}

func decodeAnalectsJSON(path string, data []byte, dst any) error {
	err := jsonv2.Unmarshal(data, dst)
	if err == nil {
		return nil
	}
	var offset int64
	if syntax, ok := errors.AsType[*jsontext.SyntacticError](err); ok {
		offset = syntax.ByteOffset
	} else if semantic, ok := errors.AsType[*jsonv2.SemanticError](err); ok {
		offset = semantic.ByteOffset
	}
	return fmt.Errorf("%s: byte %d: %w", path, offset+1, err)
}

type analectsCounts struct {
	kept, notZH, notEN, mismatch, longZH, longEN int
}

func (c *analectsCounts) quote(chinese, english string) (corpus.Quote, bool) {
	chinese = normalize.StripControls(chinese)
	english = normalize.StripControls(english)
	speaker, body, _ := strings.Cut(chinese, "曰：“")
	zh, closed := strings.CutSuffix(body, "”")
	author := analectsSpeakers[speaker]
	if author == "" || !closed || zh == "" || strings.ContainsAny(zh, "“”曰") {
		c.notZH++
		return corpus.Quote{}, false
	}
	intro, body, found := strings.Cut(english, " said, “")
	if !found { // Legge once writes "The Master said: “…” (4.12).
		intro, body, _ = strings.Cut(english, " said: “")
	}
	body, closed = strings.CutSuffix(body, "”")
	en := strings.TrimSpace(body)
	translated := leggeSpeakers[intro]
	switch {
	case translated == "" || !closed || en == "" || strings.ContainsAny(en, "“”"):
		// Remaining double quotes mean a reply follows: a dialogue, not a saying.
		c.notEN++
	case translated != author:
		c.mismatch++
	case pystr.Len(zh) > 60:
		c.longZH++
	case pystr.Len(en) > 300:
		c.longEN++
	default:
		c.kept++
		return corpus.Quote{
			EN: en, ZH: zh, KeyZH: true, Author: author, Category: corpus.CategoryQuote,
			Source: "classics", License: corpus.LicenseMIT,
		}, true
	}
	return corpus.Quote{}, false
}

// Collect character data inside paragraphs, including nested inline markup.
// The book title is also a paragraph, but outside any chapter-B-C section.
func readLeggeBook(path string, book int) (map[string]string, error) {
	raw, err := readAnalectsFile(path)
	if err != nil {
		return nil, err
	}
	d := xml.NewDecoder(bytes.NewReader(raw))
	prefix := fmt.Sprintf("chapter-%d-", book)
	chapters := make(map[string]string)
	var id string
	var paragraph strings.Builder
	var words []string
	inParagraph := false
	var sectionDepth, sectionSize int
	for {
		token, err := d.Token()
		if errors.Is(err, io.EOF) {
			return chapters, nil
		}
		if err != nil {
			line, col := d.InputPos()
			return nil, fmt.Errorf("%s: line %d column %d: %w", path, line, col, err)
		}
		switch t := token.(type) {
		case xml.StartElement:
			if t.Name.Local == "sup" || hasNoteref(t.Attr) {
				if err := d.Skip(); err != nil {
					line, col := d.InputPos()
					return nil, fmt.Errorf("%s: line %d column %d: %w", path, line, col, err)
				}
				continue
			}
			switch t.Name.Local {
			case "section":
				if id != "" {
					sectionDepth++
				} else {
					for _, a := range t.Attr {
						if a.Name.Local == "id" && strings.HasPrefix(a.Value, prefix) {
							id, sectionDepth, sectionSize = a.Value, 1, 0
						}
					}
				}
			case "p":
				inParagraph = id != ""
			case "br":
				if inParagraph {
					paragraph.WriteByte(' ')
					sectionSize++
				}
			}
		case xml.CharData:
			if inParagraph {
				if len(t) > analectsSectionLimit-sectionSize {
					return nil, fmt.Errorf("%s: section %s exceeds %d bytes", path, id, analectsSectionLimit)
				}
				sectionSize += len(t)
				paragraph.Write(t)
			}
		case xml.EndElement:
			switch {
			case t.Name.Local == "p" && inParagraph:
				text := strings.TrimSpace(strings.ReplaceAll(paragraph.String(), "\u2060", ""))
				if len(words) > 0 {
					text = strings.TrimPrefix(text, "“")
				}
				if len(words) > 0 && text != "" {
					sectionSize++ // strings.Join inserts one space between paragraphs.
				}
				words = append(words, strings.Fields(text)...)
				paragraph.Reset()
				inParagraph = false
			case t.Name.Local == "section" && id != "":
				sectionDepth--
				if sectionDepth == 0 {
					chapters[id] = strings.Join(words, " ")
					words = words[:0]
					id = ""
				}
			}
		}
		if sectionSize > analectsSectionLimit {
			return nil, fmt.Errorf("%s: section %s exceeds %d bytes", path, id, analectsSectionLimit)
		}
	}
}

func hasNoteref(attrs []xml.Attr) bool {
	for _, attr := range attrs {
		if attr.Name.Space == "http://www.idpf.org/2007/ops" && attr.Name.Local == "type" &&
			slices.Contains(strings.Fields(attr.Value), "noteref") {
			return true
		}
	}
	return false
}
