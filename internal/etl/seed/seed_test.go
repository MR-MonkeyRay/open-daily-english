// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package seed

import (
	"bytes"
	"encoding/json"
	"reflect"
	"slices"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

func collect[T any](t *testing.T, stream func(func(T, error) bool)) []T {
	t.Helper()
	var records []T
	for record, err := range stream {
		if err != nil {
			t.Fatal(err)
		}
		records = append(records, record)
	}
	return records
}

func TestEmbeddedCorpusCountsAndOrder(t *testing.T) {
	words := collect(t, Words())
	examples := collect(t, Examples())
	quotes := collect(t, Quotes())
	if len(words) != 36 || len(examples) != 23 || len(quotes) != 12 {
		t.Fatalf("counts = %d/%d/%d; want 36/23/12", len(words), len(examples), len(quotes))
	}
	if words[0].Word != "serendipity" || words[len(words)-1].Word != "collaborate" {
		t.Fatalf("word order starts/ends %q/%q", words[0].Word, words[len(words)-1].Word)
	}
	if examples[0].SourceKey != "tatoeba_cc0:001" || examples[len(examples)-1].SourceKey != "tatoeba_cc0:023" {
		t.Fatalf("example order starts/ends %q/%q", examples[0].SourceKey, examples[len(examples)-1].SourceKey)
	}
	if quotes[0].Author != "Louis Pasteur" || quotes[len(quotes)-1].Author != "Will Durant" {
		t.Fatalf("quote order starts/ends %q/%q", quotes[0].Author, quotes[len(quotes)-1].Author)
	}
	// exchange_json is stored in insertion order, so the seed keeps the
	// Python dict order rather than sorted keys.
	var keys []string
	for _, pair := range words[len(words)-1].Exchange {
		keys = append(keys, pair.Key)
	}
	if want := []string{"p", "d", "i", "3"}; !slices.Equal(keys, want) {
		t.Fatalf("collaborate exchange keys = %q; want %q", keys, want)
	}
}

func TestEmbeddedCorpusMapsPublisherFieldsAndRoundTrips(t *testing.T) {
	var source sourceDataset
	decoder := json.NewDecoder(bytes.NewReader(JSON()))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&source)
	if err != nil {
		t.Fatal(err)
	}
	words := collect(t, Words())
	examples := collect(t, Examples())
	quotes := collect(t, Quotes())
	if len(words) != len(source.Words) || len(examples) != len(source.Examples) || len(quotes) != len(source.Quotes) {
		t.Fatal("stream counts differ from embedded JSON")
	}
	for i, raw := range source.Words {
		if got, want := words[i], raw.corpusRecord(); !corpusWordEqual(got, want) {
			t.Fatalf("word %d (%q) does not round-trip: got %#v, want %#v", i, raw.Word, got, want)
		}
	}
	for i, raw := range source.Examples {
		if got, want := examples[i], raw.corpusRecord(); !corpusExampleEqual(got, want) {
			t.Fatalf("example %d (%q) does not round-trip: got %#v, want %#v", i, raw.SourceKey, got, want)
		}
	}
	for i, raw := range source.Quotes {
		if got, want := quotes[i], raw.corpusRecord(); !reflect.DeepEqual(got, want) {
			t.Fatalf("quote %d does not round-trip: got %#v, want %#v", i, got, want)
		}
	}

	for _, word := range words {
		if word.SW != normalize.StripWord(word.Word) {
			t.Fatalf("%q SW = %q, want StripWord result", word.Word, word.SW)
		}
		positions := make([]string, len(word.Senses))
		for i, sense := range word.Senses {
			positions[i] = sense.POS
		}
		if want := normalize.ComputePOSMask(positions); word.POSMask != want {
			t.Fatalf("%q POSMask = %d, want %d", word.Word, word.POSMask, want)
		}
		if word.Tags == nil {
			t.Fatalf("%q lost tags fallback", word.Word)
		}
	}

}

func TestStreamsDoNotShareMutableDecodedRecords(t *testing.T) {
	first := collect(t, Words())
	first[0].Word = "changed"
	*first[0].IPAUK = "changed"
	first[0].Exchange[0].Value = "changed"
	first[0].Senses[0].POS = "changed"

	second := collect(t, Words())
	if second[0].Word != "serendipity" || *second[0].IPAUK == "changed" ||
		second[0].Exchange[0].Value == "changed" || second[0].Senses[0].POS == "changed" {
		t.Fatalf("fresh Words stream shares mutable data: %#v", second[0])
	}
}

func TestDecodeRejectsUnknownFieldsAtEveryLevel(t *testing.T) {
	cases := [][]byte{
		[]byte(`{"words":[],"examples":[],"quotes":[],"extra":true}`),
		[]byte(`{"Words":[],"examples":[],"quotes":[]}`),
		[]byte(`{"words":[{"word":"x","ipa_uk":null,"ipa_us":null,"cefr":null,"cefr_source":null,"ngsl_tier":null,"collins":0,"oxford_3000":0,"tags":null,"exchange":{},"senses":[],"extra":true}],"examples":[],"quotes":[]}`),
		[]byte(`{"words":[],"examples":[{"source_key":"x","en":"e","zh":"z","source":"s","ref_id":null,"attribution":"a","license":"l","extra":true}],"quotes":[]}`),
		[]byte(`{"words":[],"examples":[],"quotes":[{"en":"e","zh":"z","author":"a","category":"c","source":"s","attribution":"a","license":"l","extra":true}]}`),
	}
	for _, input := range cases {
		if _, err := decode(input); err == nil {
			t.Fatalf("decode(%s) accepted an unknown field", input)
		}
	}
}

func TestJSONReturnsRawEmbeddedBytesWithoutMutableAliasing(t *testing.T) {
	first := JSON()
	if !bytes.Equal(first, embeddedJSON) {
		t.Fatal("JSON does not return the embedded document")
	}
	first[0] ^= 0xff
	if bytes.Equal(first, JSON()) {
		t.Fatal("caller mutation changed subsequent JSON result")
	}
}

func corpusWordEqual(a, b corpus.Word) bool {
	return a.Word == b.Word && a.SW == b.SW && ptrEqual(a.IPAUK, b.IPAUK) && ptrEqual(a.IPAUS, b.IPAUS) &&
		ptrEqual(a.CEFR, b.CEFR) && ptrEqual(a.CEFRSource, b.CEFRSource) && ptrEqual(a.NGSLTier, b.NGSLTier) &&
		a.Collins == b.Collins && a.Oxford3000 == b.Oxford3000 && a.POSMask == b.POSMask && ptrEqual(a.Tags, b.Tags) &&
		slices.Equal(a.Exchange, b.Exchange) && slices.EqualFunc(a.Senses, b.Senses, func(x, y normalize.Sense) bool {
		return x.POS == y.POS && ptrEqual(x.ZH, y.ZH) && ptrEqual(x.EN, y.EN) && x.Source == y.Source
	})
}

func corpusExampleEqual(a, b corpus.Example) bool {
	return a.SourceKey == b.SourceKey && a.EN == b.EN && a.ZH == b.ZH && a.Source == b.Source &&
		ptrEqual(a.RefID, b.RefID) && a.Attribution == b.Attribution && a.License == b.License &&
		ptrEqual(a.AudioURL, b.AudioURL)
}

type sourceDataset struct {
	Words    []rawWord    `json:"words"`
	Examples []rawExample `json:"examples"`
	Quotes   []rawQuote   `json:"quotes"`
}

func ptrEqual[T comparable](a, b *T) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

func TestSeedNormalizesControls(t *testing.T) {
	got := (rawWord{
		Word: "or\x00bit", IPAUK: new("\x1b"), CEFR: new("\u009f"), CEFRSource: new("curated"),
		TagCSV: new("\x7f"), Tags: new("c\x00et4"),
		Senses: []rawSense{{POS: "n", ZH: new("\x00"), EN: new("go\t\r\na\x1bround"), Source: "seed"}},
	}).corpusRecord()
	if got.Word != "orbit" || got.IPAUK != nil || got.CEFR != nil || got.CEFRSource != nil ||
		got.Tags == nil || *got.Tags != "cet4" || got.Senses[0].ZH != nil || *got.Senses[0].EN != "go\t\naround" {
		t.Fatalf("unexpected seed word: %+v", got)
	}
	example := (rawExample{EN: "go\x1b around", Attribution: "Au\u009fthor"}).corpusRecord()
	quote := (rawQuote{EN: "go\r\naround", Author: "A\x00uthor"}).corpusRecord()
	if example.EN != "go around" || example.Attribution != "Author" || quote.EN != "go\naround" || quote.Author != "Author" {
		t.Fatalf("unexpected example or quote: %+v, %+v", example, quote)
	}
}
