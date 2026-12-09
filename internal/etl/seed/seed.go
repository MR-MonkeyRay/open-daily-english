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
	"slices"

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

func cleanOptional(value *string, clean func(string) string) *string {
	if value == nil {
		return nil
	}
	if cleaned := clean(*value); cleaned != "" {
		return new(cleaned)
	}
	return nil
}

func (r rawWord) corpusRecord() corpus.Word {
	r.Word = normalize.StripControls(r.Word)
	sw := normalize.StripControls(r.SW)
	if sw == "" {
		sw = normalize.StripWord(r.Word)
	}
	tags := cleanOptional(r.TagCSV, normalize.StripControls)
	if tags == nil {
		tags = cleanOptional(r.Tags, normalize.StripControls)
	}
	cefr := cleanOptional(r.CEFR, normalize.StripControls)
	cefrSource := cleanOptional(r.CEFRSource, normalize.StripControls)
	if cefr == nil {
		cefrSource = nil
	}
	senses := make([]normalize.Sense, len(r.Senses))
	for i, sense := range r.Senses {
		senses[i] = normalize.Sense{
			POS: normalize.StripControls(sense.POS), Source: normalize.StripControls(sense.Source),
			ZH: cleanOptional(sense.ZH, normalize.StripMultilineControls),
			EN: cleanOptional(sense.EN, normalize.StripMultilineControls),
		}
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
		Word: r.Word, SW: sw, IPAUK: cleanOptional(r.IPAUK, normalize.StripControls), IPAUS: cleanOptional(r.IPAUS, normalize.StripControls),
		CEFR: cefr, CEFRSource: cefrSource, NGSLTier: cleanOptional(r.NGSLTier, normalize.StripControls),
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
		cleanKey := normalize.StripControls(key.(string))
		value = normalize.StripControls(value)
		if cleanKey != "" && value != "" {
			if i := slices.IndexFunc(*e, func(pair normalize.ExchangePair) bool { return pair.Key == cleanKey }); i >= 0 {
				(*e)[i].Value = value
			} else {
				*e = append(*e, normalize.ExchangePair{Key: cleanKey, Value: value})
			}
		}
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
		SourceKey: normalize.StripControls(r.SourceKey), Source: normalize.StripControls(r.Source),
		EN: normalize.StripMultilineControls(r.EN), ZH: normalize.StripMultilineControls(r.ZH),
		RefID: cleanOptional(r.RefID, normalize.StripControls), AudioURL: cleanOptional(r.AudioURL, normalize.StripControls),
		Attribution: normalize.StripControls(r.Attribution), License: normalize.StripControls(r.License),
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
	return corpus.Quote{
		EN: normalize.StripMultilineControls(r.EN), ZH: normalize.StripMultilineControls(r.ZH),
		Author: normalize.StripControls(r.Author), Category: normalize.StripControls(r.Category),
		Source: normalize.StripControls(r.Source), Attribution: normalize.StripControls(r.Attribution),
		License: normalize.StripControls(r.License),
	}
}
