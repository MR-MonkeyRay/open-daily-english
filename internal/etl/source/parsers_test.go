// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"iter"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

func TestParserGoldens(t *testing.T) {
	fixture := func(name string) string { return filepath.Join("..", "testdata", "upstream", name) }
	golden, err := os.ReadFile("../testdata/golden/parsers.json")
	if err != nil {
		t.Fatal(err)
	}
	cases := unmarshalGolden[map[string]json.RawMessage](t, golden)
	cefr, err := LoadCEFRMap(fixture("cefrj.csv"), fixture("octanove_c1c2.csv"))
	if err != nil {
		t.Fatal(err)
	}
	type limited struct {
		MaxRows int               `json:"max_rows"`
		NGSL    map[string]string `json:"ngsl_map"`
		Records json.RawMessage   `json:"records"`
	}
	for key, expected := range cases {
		t.Run(key, func(t *testing.T) {
			switch key {
			case "analects":
				compareGolden(t, expected, quoteRows(t, analectsFixture(t)))
			case "cedict_txt":
				compareGolden(t, expected, quoteRows(t, ParseCEDICTQuotes(fixture("cedict.txt"), nil)))
			case "cedict_gz":
				compareGolden(t, expected, quoteRows(t, ParseCEDICTQuotes(fixture("cedict.txt.gz"), nil)))
			case "cedict_limited":
				params := unmarshalGolden[limited](t, expected)
				compareGolden(t, params.Records, quoteRows(t, ParseCEDICTQuotes(fixture("cedict.txt.gz"), &params.MaxRows)))
			case "tatoeba_proverbs":
				simp := tatoebaSimplifier(t)
				for _, suffix := range []string{".tsv", ".tsv.bz2"} {
					paths := tatoebaFixtures(suffix)
					compareGolden(t, expected, quoteRows(t, ParseTatoebaProverbs(paths, simp)))
				}
			case "wiktionary_proverbs":
				simp := tatoebaSimplifier(t)
				for _, suffix := range []string{".jsonl", ".jsonl.gz"} {
					path := fixture("kaikki-zh-proverb" + suffix)
					compareGolden(t, expected, quoteRows(t, ParseWiktionaryProverbs(path, simp, nil)))
				}
			case "cefr_map", "cefrj_only", "octanove_only":
				cefrj, octanove := fixture("cefrj.csv"), fixture("octanove_c1c2.csv")
				switch key {
				case "cefrj_only":
					octanove = ""
				case "octanove_only":
					cefrj = fixture("missing.csv")
				}
				levels, err := LoadCEFRMap(cefrj, octanove)
				if err != nil {
					t.Fatal(err)
				}
				got := make(map[string][2]string, len(levels))
				for word, level := range levels {
					got[word] = [2]string{level.Level, level.Source}
				}
				compareGolden(t, expected, got)
			case "lemma_lookup", "missing_lemma":
				path := fixture("lemma.en.txt")
				if key == "missing_lemma" {
					path = fixture("missing.txt")
				}
				got, err := LoadLemmaLookup(path)
				if err != nil {
					t.Fatal(err)
				}
				compareGolden(t, expected, got)
			case "ecdict":
				compareGolden(t, expected, wordRows(t, ParseECDICT(fixture("ecdict.csv"), cefr, nil, nil)))
			case "ecdict_bom":
				compareGolden(t, expected, wordRows(t, ParseECDICT(fixture("ecdict-bom.csv"), nil, nil, nil)))
			case "ecdict_header_edges":
				compareGolden(t, expected, wordRows(t, ParseECDICT(fixture("ecdict-header-edges.csv"), nil, nil, nil)))
			case "ecdict_limited":
				params := unmarshalGolden[limited](t, expected)
				compareGolden(t, params.Records, wordRows(t, ParseECDICT(fixture("ecdict.csv"), cefr, params.NGSL, &params.MaxRows)))
			case "kaikki_jsonl":
				compareGolden(t, expected, wordRows(t, ParseKaikki(fixture("kaikki.jsonl"), nil)))
			case "kaikki_jsonl_gz":
				compareGolden(t, expected, wordRows(t, ParseKaikki(fixture("kaikki.jsonl.gz"), nil)))
			case "kaikki_limited":
				params := unmarshalGolden[limited](t, expected)
				compareGolden(t, params.Records, wordRows(t, ParseKaikki(fixture("kaikki.jsonl.gz"), &params.MaxRows)))
			case "kaikki_invalid":
				word, err := firstResult(t, ParseKaikki(fixture("kaikki-invalid.jsonl"), nil))
				if err == nil || !strings.Contains(err.Error(), "UTF-8") || !reflect.DeepEqual(word, corpus.Word{}) {
					t.Fatalf("got %+v, %v; want a fatal UTF-8 JSON decoding error", word, err)
				}
				compareGolden(t, expected, map[string]string{"error": "JSONDecodeError"})
			case "manythings_no_corpus":
				_, err := firstResult(t, ParseManyThings(fixture("cmn-eng-no-corpus.zip"), nil))
				if err == nil {
					t.Fatal("archive without a corpus returned no error")
				}
				_, reason, _ := strings.Cut(err.Error(), ": ")
				compareGolden(t, expected, map[string]string{"error": reason})
			case "manythings_zip":
				compareGolden(t, expected, exampleRows(t, ParseManyThings(fixture("cmn-eng.zip"), nil)))
			case "manythings_tsv":
				compareGolden(t, expected, exampleRows(t, ParseManyThings(fixture("cmn-eng.txt"), nil)))
			case "manythings_limited":
				params := unmarshalGolden[limited](t, expected)
				compareGolden(t, params.Records, exampleRows(t, ParseManyThings(fixture("cmn-eng.zip"), &params.MaxRows)))
			default:
				t.Fatalf("unhandled parser golden key %q", key)
			}
		})
	}
}

func unmarshalGolden[T any](t *testing.T, data []byte) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func compareGolden(t *testing.T, expected json.RawMessage, actual any) {
	t.Helper()
	data, err := json.Marshal(actual)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(unmarshalGolden[any](t, data), unmarshalGolden[any](t, expected)) {
		t.Fatalf("got %s\nwant %s", data, expected)
	}
}

func firstResult[T any](t *testing.T, stream iter.Seq2[T, error]) (T, error) {
	t.Helper()
	for record, err := range stream {
		return record, err
	}
	t.Fatal("stream produced no result")
	panic("unreachable")
}

func wordRows(t *testing.T, stream corpus.Words) []map[string]any {
	t.Helper()
	rows := make([]map[string]any, 0)
	for w, err := range stream {
		if err != nil {
			t.Fatal(err)
		}
		exchange := make(map[string]string, len(w.Exchange))
		for _, pair := range w.Exchange {
			exchange[pair.Key] = pair.Value
		}
		senses := make([][4]any, 0, len(w.Senses))
		for _, s := range w.Senses {
			senses = append(senses, [4]any{s.POS, s.ZH, s.EN, s.Source})
		}
		rows = append(rows, map[string]any{
			"word": w.Word, "sw": w.SW, "word_len": pystr.Len(w.Word), "ipa_uk": w.IPAUK, "ipa_us": w.IPAUS,
			"cefr": w.CEFR, "cefr_source": w.CEFRSource, "ngsl_tier": w.NGSLTier, "collins": w.Collins,
			"oxford_3000": w.Oxford3000, "pos_mask": w.POSMask, "tag_csv": w.Tags, "exchange": exchange, "senses": senses,
		})
	}
	return rows
}

func exampleRows(t *testing.T, stream corpus.Examples) []map[string]any {
	t.Helper()
	rows := make([]map[string]any, 0)
	for e, err := range stream {
		if err != nil {
			t.Fatal(err)
		}
		if e.AudioURL != nil {
			t.Fatalf("unexpected ManyThings audio URL %q", *e.AudioURL)
		}
		rows = append(rows, map[string]any{
			"source_key": e.SourceKey, "en": e.EN, "zh": e.ZH, "source": e.Source,
			"ref_id": e.RefID, "attribution": e.Attribution, "license": e.License,
		})
	}
	return rows
}

func quoteRows(t *testing.T, stream corpus.Quotes) []map[string]any {
	t.Helper()
	rows := make([]map[string]any, 0)
	for q, err := range stream {
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, map[string]any{
			"en": q.EN, "zh": q.ZH, "key_zh": q.KeyZH, "author": q.Author,
			"category": q.Category, "source": q.Source, "attribution": q.Attribution, "license": q.License,
		})
	}
	return rows
}

func writeInput(t testing.TB, name, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestECDICTDigits(t *testing.T) {
	for _, field := range []string{"collins", "bnc", "frq"} {
		t.Run(field, func(t *testing.T) {
			path := writeInput(t, "digits.csv", "word,definition,"+field+"\nterm,meaning,²\n")
			w, err := firstResult(t, ParseECDICT(path, nil, nil, nil))
			if err == nil || !strings.Contains(err.Error(), field) || w.Word != "" {
				t.Fatalf("got %+v, %v; superscript digit should fail int conversion", w, err)
			}
		})
	}
	path := writeInput(t, "ranks.csv", "word,definition,bnc,frq,collins\nterm,meaning,999999999999999999999,４００, 5 \n")
	w, err := firstResult(t, ParseECDICT(path, nil, nil, nil))
	if err != nil || w.CEFR == nil || *w.CEFR != "A1" || w.Collins != 0 {
		t.Fatalf("unexpected ranks: %+v, %v", w, err)
	}
}

func TestKaikkiErrorsAndLimits(t *testing.T) {
	const good = `{"lang_code":"en","word":"valid","senses":[{"glosses":["first"]}]}`
	for _, bad := range []string{`{"lang_code":"en",`, `{"lang_code":"en","word":"\uD800"}`, `null`, `{"lang_code":"en","word":true}`} {
		path := writeInput(t, "kaikki.jsonl", "\v\f\n"+good+"\n"+bad)
		count := 0
		for w, err := range ParseKaikki(path, nil) {
			count++
			if count == 1 && (err != nil || w.Word != "valid") || count == 2 && (err == nil || w.Word != "") || count > 2 {
				t.Fatalf("result %d: %+v, %v", count, w, err)
			}
		}
		if count != 2 {
			t.Fatalf("want one record then fatal error, got %d results", count)
		}
		if got := wordRows(t, ParseKaikki(path, new(1))); len(got) != 1 {
			t.Fatalf("limit 1 returned %d records", len(got))
		}
		if got := wordRows(t, ParseKaikki(path, new(0))); len(got) != 0 {
			t.Fatalf("limit 0 returned %d records", len(got))
		}
	}
	badGzip := writeInput(t, "bad.gz", "\x1f\x8b")
	if _, err := firstResult(t, ParseKaikki(badGzip, nil)); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated gzip: %v", err)
	}
	emptyGzip := writeInput(t, "empty.gz", "")
	if got := wordRows(t, ParseKaikki(emptyGzip, nil)); len(got) != 0 {
		t.Fatalf("empty gzip: %v", got)
	}
}

func TestKaikkiFalsyGlosses(t *testing.T) {
	path := writeInput(t, "kaikki.jsonl", `{"lang_code":"fr","word":true}
{"lang_code":"en","word":"term","senses":[{"glosses":[null,false,0,[],{},"a definition"]}]}`)
	w, err := firstResult(t, ParseKaikki(path, nil))
	if err != nil || len(w.Senses) != 1 || w.Senses[0].EN == nil || *w.Senses[0].EN != "a definition" {
		t.Fatalf("got %+v, %v", w, err)
	}
}

func TestKaikkiGzipPaddingBetweenMembers(t *testing.T) {
	var gzipData bytes.Buffer
	for _, word := range []string{"first", "second"} {
		gz := gzip.NewWriter(&gzipData)
		if _, err := fmt.Fprintf(gz, "{\"word\":%q,\"lang_code\":\"en\",\"senses\":[{\"glosses\":[\"meaning\"]}]}\n", word); err != nil {
			t.Fatal(err)
		}
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
		gzipData.Write(make([]byte, 12))
	}
	path := writeInput(t, "padded.gz", gzipData.String())
	got := wordRows(t, ParseKaikki(path, nil))
	if len(got) != 2 || got[0]["word"] != "first" || got[1]["word"] != "second" {
		t.Fatalf("got %v", got)
	}
}

func TestManyThingsBzip2Member(t *testing.T) {
	const content = "This sentence came from a bzip2 member.\t这句话来自一个压缩文件。\n"
	compressed, err := base64.StdEncoding.DecodeString("QlpoOTFBWSZTWbFtlx8AAAVb+QAwQAEQAAQAO2PcEFCJgSICMIFMj8AgAFRgA0NNDQAGjQHp6oRR6Rpo0Yj1NAAAAGoUhIIIiiSqEQmMYJ0MOxpNWw4gtotF5aedqvsL/A9JzzlZLmlJjYeApjdIHYGh+LuSKcKEhYtsuPg=")
	if err != nil {
		t.Fatal(err)
	}
	var data bytes.Buffer
	z := zip.NewWriter(&data)
	w, err := z.CreateRaw(&zip.FileHeader{
		Name: "corpus.txt", Method: 12, CRC32: crc32.ChecksumIEEE([]byte(content)),
		CompressedSize64: uint64(len(compressed)), UncompressedSize64: uint64(len(content)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write(compressed); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	got := exampleRows(t, ParseManyThings(writeInput(t, "bzip2.zip", data.String()), nil))
	if len(got) != 1 || got[0]["en"] != "This sentence came from a bzip2 member." {
		t.Fatalf("got %v", got)
	}
}

func TestManyThingsDotfileIsTSV(t *testing.T) {
	path := writeInput(t, ".zip", "This sentence has a valid translation.\t这句话有一个有效的译文。")
	if got := exampleRows(t, ParseManyThings(path, nil)); len(got) != 1 {
		t.Fatalf("dotfile returned %d examples", len(got))
	}
}

func TestManyThingsZipDuplicateName(t *testing.T) {
	var data strings.Builder
	archive := zip.NewWriter(&data)
	for _, member := range [][2]string{
		{"../corpus.txt", "This sentence should not be used.\t这句不应该使用。"},
		{"other.txt", "A different corpus follows this one.\t这是另一个语料库。"},
		{"../corpus.txt", "The later file has the same name.\t后面的文件有相同的名字。"},
	} {
		f, err := archive.Create(member[0])
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(f, member[1]); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GODEBUG", "zipinsecurepath=0")
	got := exampleRows(t, ParseManyThings(writeInput(t, "duplicate.zip", data.String()), nil))
	if len(got) != 1 || got[0]["en"] != "The later file has the same name." {
		t.Fatalf("got %v", got)
	}
}

func BenchmarkParseECDICT50000(b *testing.B) {
	var data strings.Builder
	data.WriteString("word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange\r\n")
	for i := range 50000 {
		fmt.Fprintf(&data, "sample%d,sæmpəl,\"n. An example, instance\nv. To try a sample\",\"n. 示例\nv. 采样\",,3,1,cet6 ielts,4200,3800,s:samples/p:sampled\r\n", i)
	}
	path := writeInput(b, "ecdict.csv", data.String())
	b.SetBytes(int64(data.Len()))
	b.ReportAllocs()
	for b.Loop() {
		count := 0
		for _, err := range ParseECDICT(path, nil, nil, nil) {
			if err != nil {
				b.Fatal(err)
			}
			count++
		}
		if count != 50000 {
			b.Fatalf("parsed %d words; want 50000", count)
		}
	}
}

func TestTextParsersRejectOversizedPhysicalLines(t *testing.T) {
	t.Cleanup(func() { textLineLimit = 16 << 20 })
	textLineLimit = 16
	long := strings.Repeat("x", textLineLimit+1)
	for _, tc := range []struct {
		name, text string
		line       int
		parse      func(t *testing.T, path string) error
	}{
		{"ecdict.csv", "word,definition\r\nword,\"short\r\n" + long, 3, func(t *testing.T, path string) error {
			_, err := firstResult(t, ParseECDICT(path, nil, nil, nil))
			return err
		}},
		{"cefr.csv", "headword,CEFR\r" + long + "\r", 2, func(_ *testing.T, path string) error {
			_, err := LoadCEFRMap(path, "")
			return err
		}},
		{"lemma.txt", "example->sample\n" + long, 2, func(_ *testing.T, path string) error {
			_, err := LoadLemmaLookup(path)
			return err
		}},
		{"manythings.txt", "\n" + long, 2, func(t *testing.T, path string) error {
			_, err := firstResult(t, ParseManyThings(path, nil))
			return err
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.parse(t, writeInput(t, tc.name, tc.text))
			if err == nil || !strings.Contains(err.Error(), tc.name) ||
				!strings.Contains(err.Error(), fmt.Sprintf("line %d exceeds 16 bytes", tc.line)) {
				t.Fatalf("error = %v", err)
			}
		})
	}
}

func TestKaikkiPhysicalLineLimit(t *testing.T) {
	if kaikkiLineLimit != 64<<20 {
		t.Fatalf("default Kaikki line limit = %d, want 64 MiB", kaikkiLineLimit)
	}
	t.Cleanup(func() { kaikkiLineLimit = 64 << 20 })
	kaikkiLineLimit = 8192
	// A blank line at the limit must pass; a larger one must fail even
	// though it would otherwise be skipped without attempting to decode it.
	limit := strings.Repeat(" ", kaikkiLineLimit)
	for _, suffix := range []string{".jsonl", ".jsonl.gz"} {
		t.Run(suffix, func(t *testing.T) {
			data := limit + "\n" + limit + " "
			if strings.HasSuffix(suffix, ".gz") {
				var compressed bytes.Buffer
				w := gzip.NewWriter(&compressed)
				if _, err := io.WriteString(w, data); err != nil {
					t.Fatal(err)
				}
				if err := w.Close(); err != nil {
					t.Fatal(err)
				}
				data = compressed.String()
			}
			name := "kaikki" + suffix
			_, err := firstResult(t, ParseKaikki(writeInput(t, name, data), nil))
			if err == nil || !strings.Contains(err.Error(), name) || !strings.Contains(err.Error(), "line 2 exceeds 8192 bytes") {
				t.Fatalf("error = %v", err)
			}
		})
	}
}

func TestManyThingsZIPLimits(t *testing.T) {
	if manyThingsZIPBytes != 128<<20 {
		t.Fatalf("default ManyThings ZIP limit = %d, want 128 MiB", manyThingsZIPBytes)
	}
	t.Cleanup(func() {
		manyThingsZIPEntries = 10_000
		manyThingsZIPBytes = 128 << 20
	})
	const line = "This is a useful example.\t这是个有用的例子。\n"
	manyThingsZIPEntries = 1
	manyThingsZIPBytes = int64(len(line))
	makeArchive := func(t *testing.T, count int, data string) string {
		t.Helper()
		var buf bytes.Buffer
		z := zip.NewWriter(&buf)
		for i := range count {
			w, err := z.Create(fmt.Sprintf("corpus%d.txt", i))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := io.WriteString(w, data); err != nil {
				t.Fatal(err)
			}
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return writeInput(t, "limited.zip", buf.String())
	}

	if rows := exampleRows(t, ParseManyThings(makeArchive(t, 1, line), nil)); len(rows) != 1 {
		t.Fatalf("archive at both limits yielded %d rows, want 1", len(rows))
	}
	for _, tc := range []struct {
		name, data, want string
		entries          int
	}{
		{"entries", line, "zip contains more than 1 entries", 2},
		{"decompressed bytes", line + "x", "decompressed bytes", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := makeArchive(t, tc.entries, tc.data)
			for _, err := range ParseManyThings(path, nil) {
				if err != nil {
					if !strings.Contains(err.Error(), tc.want) {
						t.Fatalf("error = %v, want %q", err, tc.want)
					}
					return
				}
			}
			t.Fatal("oversized archive did not return an error")
		})
	}
}

func TestKaikkiDuplicateKeysReplacePreviousValues(t *testing.T) {
	got, err := kaikkiWord([]byte(`{"lang_code":"en","word":123,"word":"orbit","WORD":"other",
		"sounds":[{"ipa":"/old/"}],"sounds":[{"ipa":"/first/","ipa":null},{"ipa":"/last/"}],
		"senses":[{"glosses":["old"],"glosses":["new"]}]}`))
	if err != nil || got.Word != "orbit" || got.IPAUK == nil || *got.IPAUK != "/last/" ||
		len(got.Senses) != 1 || got.Senses[0].EN == nil || *got.Senses[0].EN != "new" {
		t.Fatalf("word = %+v, error = %v", got, err)
	}
}

func TestKaikkiJSONDecodingCompatibility(t *testing.T) {
	for _, tc := range []struct {
		name, input string
	}{
		{"invalid UTF-8", "{\"a\":\"\xff\"}"},
		{"unpaired surrogate in unused value", `{"lang_code":"fr","a":"\ud800"}`},
		{"unpaired surrogate in key", `{"\udc00":1}`},
		{"invalid overwritten string", `{"a":"\ud800","a":"valid"}`},
		{"trailing object", `{"a":1} {}`},
		{"trailing garbage", `{"a":1} garbage`},
		{"overflowing float", `{"a":1e400}`},
		{"nonstandard number", `{"a":NaN}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := decodeKaikkiObject([]byte(tc.input)); err == nil {
				t.Fatal("invalid JSON was accepted")
			}
		})
	}
	got, err := kaikkiWord([]byte(`{"lang_code":"en","word":"orbit","rounded":9007199254740993,
		"sounds":[{"ipa":1e-400}],"senses":[{"glosses":["\ud83d\ude00"]}]}   `))
	if err != nil || got.IPAUK != nil || len(got.Senses) != 1 || got.Senses[0].EN == nil || *got.Senses[0].EN != "😀" {
		t.Fatalf("word = %+v, error = %v", got, err)
	}
}

func TestKaikkiLexicalValueShapes(t *testing.T) {
	const prefix = `{"lang_code":"en","word":"orbit",`
	for _, body := range []string{
		`"sounds":{},"sounds": {"ipa":"/new/"},"senses":[{"glosses":["ok"]}]}`,
		`"sounds":[{"ipa":"/orb/","tags":[null]}],"senses":[{"glosses":["ok"]}]}`,
		`"sounds":[null],"senses":[{"glosses":["ok"]}]}`,
		`"translations":[{"code":{}}],"senses":[{"glosses":["ok"]}]}`,
	} {
		if _, err := kaikkiWord([]byte(prefix + body)); err == nil {
			t.Errorf("invalid lexical shape accepted: %s", body)
		}
	}
	got, err := kaikkiWord([]byte(prefix + `"senses":{"glosses":["old"]},"senses":[{"glosses":"🌍x"}]}`))
	if err != nil || len(got.Senses) != 1 || got.Senses[0].EN == nil || *got.Senses[0].EN != "🌍" {
		t.Fatalf("word = %+v, error = %v", got, err)
	}
}

func TestSourceTextStripsControlCharacters(t *testing.T) {
	path := writeInput(t, "controls.jsonl", `{"lang_code":"en","word":"or\u0000bit\t", "sounds":[{"ipa":"\u001b"},{"ipa":"/o\u009br\u001bb/\n"}], "senses":[{"glosses":["go\u007f around"]}]}`)
	word, err := firstResult(t, ParseKaikki(path, nil))
	if err != nil || word.Word != "orbit" || word.IPAUK == nil || *word.IPAUK != "/orb/" ||
		len(word.Senses) != 1 || word.Senses[0].EN == nil || *word.Senses[0].EN != "go around" {
		t.Fatalf("Kaikki word = %+v, %v", word, err)
	}
	fields := map[string]string{
		"word": "or\x00bit", "phonetic": "o\x1brb", "definition": "n. a pa\u009bth",
		"exchange": "s:or\x7fbits", "tag": "i\u009belts",
	}
	word, err = ecdictWord(func(key string) string { return fields[key] }, nil, nil)
	if err != nil || word.Word != "orbit" || word.IPAUK == nil || *word.IPAUK != "/orb/" ||
		len(word.Exchange) != 1 || word.Exchange[0].Value != "orbits" ||
		word.Tags == nil || *word.Tags != "ielts" || len(word.Senses) != 1 || *word.Senses[0].EN != "a path" {
		t.Fatalf("ECDICT word = %+v, %v", word, err)
	}
}

func TestManyThingsControlStripping(t *testing.T) {
	path := writeInput(t, "controls.txt", "This is a \x1bvalid sentence.\t一\u009b句话。\tAuthor A\\nCC BY\nAnother good sample lives here.\t例句。\t\x00\n")
	var rows []corpus.Example
	for row, err := range ParseManyThings(path, nil) {
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, row)
	}
	if len(rows) != 2 {
		t.Fatalf("want two records, got %v", rows)
	}
	if rows[0].Attribution != "Author A CC BY" || rows[0].EN != "This is a valid sentence." ||
		rows[0].ZH != "一句话。" || !strings.Contains(rows[1].Attribution, "ManyThings.org") {
		t.Fatalf("unexpected records: %+v", rows)
	}
	lemmas, err := LoadLemmaLookup(writeInput(t, "lemma.txt", "or\x00bit->orb\u009bits\n"))
	if err != nil || lemmas["orbits"] != "orbit" {
		t.Fatalf("lemma lookup = %v, %v", lemmas, err)
	}
}
