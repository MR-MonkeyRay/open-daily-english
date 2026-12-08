// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package seed exposes the ordered corpus embedded in the ETL binary.
package seed

import (
	"bytes"
	_ "embed"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"fmt"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

//go:embed seed_corpus.json
var embeddedJSON []byte

type dataset struct {
	Words    []corpus.Word
	Examples []corpus.Example
	Quotes   []corpus.Quote
}

// JSON returns a copy of the raw embedded seed document.
func JSON() []byte {
	return bytes.Clone(embeddedJSON)
}

// Words returns the seed headwords in source-file order.
func Words() corpus.Words {
	data, err := decode(embeddedJSON)
	return stream(data.Words, err)
}

// Examples returns the seed examples in source-file order.
func Examples() corpus.Examples {
	data, err := decode(embeddedJSON)
	return stream(data.Examples, err)
}

// Quotes returns the seed quotes in source-file order.
func Quotes() corpus.Quotes {
	data, err := decode(embeddedJSON)
	return stream(data.Quotes, err)
}

func stream[T any](records []T, err error) func(func(T, error) bool) {
	return func(yield func(T, error) bool) {
		if err != nil {
			var zero T
			yield(zero, err)
			return
		}
		for _, record := range records {
			if !yield(record, nil) {
				return
			}
		}
	}
}

func decode(input []byte) (dataset, error) {
	var raw rawDataset
	if err := jsonv2.Unmarshal(input, &raw, jsonv2.RejectUnknownMembers(true)); err != nil {
		return dataset{}, fmt.Errorf("decode embedded seed corpus: %w", err)
	}

	result := dataset{
		Words:    make([]corpus.Word, len(raw.Words)),
		Examples: make([]corpus.Example, len(raw.Examples)),
		Quotes:   make([]corpus.Quote, len(raw.Quotes)),
	}
	for i, record := range raw.Words {
		result.Words[i] = record.corpusRecord()
	}
	for i, record := range raw.Examples {
		result.Examples[i] = record.corpusRecord()
	}
	for i, record := range raw.Quotes {
		result.Quotes[i] = record.corpusRecord()
	}
	return result, nil
}

type rawDataset struct {
	Words    []rawWord    `json:"words"`
	Examples []rawExample `json:"examples"`
	Quotes   []rawQuote   `json:"quotes"`
}

type rawWord struct {
	Word       string          `json:"word"`
	SW         string          `json:"sw,omitempty"`
	IPAUK      *string         `json:"ipa_uk"`
	IPAUS      *string         `json:"ipa_us"`
	CEFR       *string         `json:"cefr"`
	CEFRSource *string         `json:"cefr_source"`
	NGSLTier   *string         `json:"ngsl_tier"`
	Collins    int             `json:"collins"`
	Oxford3000 int             `json:"oxford_3000"`
	POSMask    int             `json:"pos_mask,omitempty"`
	TagCSV     *string         `json:"tag_csv,omitempty"`
	Tags       *string         `json:"tags,omitempty"`
	Exchange   orderedExchange `json:"exchange"`
	Senses     []rawSense      `json:"senses"`
}

func (r rawWord) corpusRecord() corpus.Word {
	sw := r.SW
	if sw == "" {
		sw = normalize.StripWord(r.Word)
	}
	tags := r.TagCSV
	if tags == nil || *tags == "" {
		tags = r.Tags
	}
	cefrSource := r.CEFRSource
	if r.CEFR == nil {
		cefrSource = nil
	}
	senses := make([]normalize.Sense, len(r.Senses))
	for i, sense := range r.Senses {
		senses[i] = normalize.Sense(sense)
	}
	posMask := r.POSMask
	if posMask == 0 {
		positions := make([]string, len(senses))
		for i, sense := range senses {
			positions[i] = sense.POS
		}
		posMask = normalize.ComputePOSMask(positions)
	}
	return corpus.Word{
		Word: r.Word, SW: sw, IPAUK: r.IPAUK, IPAUS: r.IPAUS,
		CEFR: r.CEFR, CEFRSource: cefrSource, NGSLTier: r.NGSLTier,
		Collins: r.Collins, Oxford3000: r.Oxford3000, POSMask: posMask,
		Tags: tags, Exchange: normalize.Exchange(r.Exchange), Senses: senses,
	}
}

type rawSense normalize.Sense

func (s *rawSense) UnmarshalJSON(input []byte) error {
	var fields []json.RawMessage
	if err := json.Unmarshal(input, &fields); err != nil {
		return err
	}
	if len(fields) != 4 {
		return fmt.Errorf("seed sense has %d fields, want 4", len(fields))
	}
	if err := json.Unmarshal(fields[0], &s.POS); err != nil {
		return err
	}
	if err := json.Unmarshal(fields[1], &s.ZH); err != nil {
		return err
	}
	if err := json.Unmarshal(fields[2], &s.EN); err != nil {
		return err
	}
	return json.Unmarshal(fields[3], &s.Source)
}

type orderedExchange normalize.Exchange

func (e *orderedExchange) UnmarshalJSON(input []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(input))
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	if delimiter, ok := token.(json.Delim); !ok || delimiter != '{' {
		return fmt.Errorf("seed exchange must be an object")
	}
	for decoder.More() {
		key, err := decoder.Token()
		if err != nil {
			return err
		}
		var value string
		if err := decoder.Decode(&value); err != nil {
			return err
		}
		*e = append(*e, normalize.ExchangePair{Key: key.(string), Value: value})
	}
	_, err = decoder.Token()
	return err
}

type rawExample struct {
	SourceKey   string  `json:"source_key"`
	EN          string  `json:"en"`
	ZH          string  `json:"zh"`
	Source      string  `json:"source"`
	RefID       *string `json:"ref_id"`
	Attribution string  `json:"attribution"`
	License     string  `json:"license"`
	AudioURL    *string `json:"audio_url,omitempty"`
}

func (r rawExample) corpusRecord() corpus.Example {
	return corpus.Example{
		SourceKey: r.SourceKey, EN: r.EN, ZH: r.ZH, Source: r.Source, RefID: r.RefID,
		Attribution: r.Attribution, License: r.License, AudioURL: r.AudioURL,
	}
}

type rawQuote struct {
	EN          string `json:"en"`
	ZH          string `json:"zh"`
	Author      string `json:"author"`
	Category    string `json:"category"`
	Source      string `json:"source"`
	Attribution string `json:"attribution"`
	License     string `json:"license"`
}

func (r rawQuote) corpusRecord() corpus.Quote {
	return corpus.Quote(r)
}
