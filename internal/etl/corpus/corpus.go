// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package corpus defines the records that flow from the ETL sources to the
// snapshot publisher.
//
// Sources yield records as iter.Seq2[T, error] in source order; the publisher
// consumes them in that order, so a fresh import assigns the same IDs as the
// Python ETL. A source reports a fatal parse or I/O error by yielding a zero
// record with a non-nil error and stopping.
package corpus

import (
	"iter"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

// Word is one headword with its senses. Zero values of SW and POSMask ask the
// publisher to derive them, as the Python publisher does with `or`:
// SW == "" uses normalize.StripWord(Word) and POSMask == 0 uses
// normalize.ComputePOSMask over the senses' POS values. The publisher trims
// Word and rejects an empty headword.
type Word struct {
	Word       string
	SW         string
	IPAUK      *string
	IPAUS      *string
	CEFR       *string
	CEFRSource *string // Stored only when CEFR is not nil.
	NGSLTier   *string
	Collins    int
	Oxford3000 int
	POSMask    int
	Tags       *string            // Comma-separated tags (Python tag_csv or tags).
	Exchange   normalize.Exchange // Insertion-ordered; empty is stored as NULL.
	Senses     []normalize.Sense  // Stored with order_idx = slice index.
}

// Example is one bilingual example sentence keyed by SourceKey.
type Example struct {
	SourceKey   string
	EN          string
	ZH          string
	Source      string
	RefID       *string
	Attribution string
	License     string
	AudioURL    *string
}

// Quote is one daily quote. The publisher trims EN and ZH and skips the quote
// if either is empty. The default key is normalize.SHA1Hex(EN). With KeyZH,
// the publisher skips empty QuoteZHKey results and uses
// normalize.SHA1Hex("zh\x00" + normalize.QuoteZHKey(ZH)) instead. Author defaults
// to "Anonymous" and Category to CategoryQuote. Updates preserve the quote's ID.
type Quote struct {
	EN          string
	ZH          string
	KeyZH       bool
	Author      string
	Category    string
	Source      string
	Attribution string
	License     string
}

// Quote categories describe the kind of text, not its theme, so every source
// can assign one without classifying content.
const (
	CategoryQuote   = "quote"   // An attributed saying or a passage from a classic.
	CategoryProverb = "proverb" // A traditional proverb or saying.
	CategoryIdiom   = "idiom"   // A Chinese idiom (chengyu).
)

// Quote licenses as stored in daily_quotes.license.
const (
	LicenseCCBYSA40     = "CC-BY-SA-4.0"
	LicenseCCBY20FR     = "CC-BY-2.0-FR"
	LicenseCC0          = "CC0-1.0"
	LicenseMIT          = "MIT"
	LicensePublicDomain = "Public-Domain"
)

// QuoteSourceLicenses lists each quote source and the licenses its records may
// carry. Curated and public-domain records use CC0 when the project supplied a
// translation.
var QuoteSourceLicenses = map[string][]string{
	"curated":         {LicenseCC0},
	"public_domain":   {LicenseCC0, LicensePublicDomain},
	"wikiquote":       {LicenseCCBYSA40},
	"classics":        {LicensePublicDomain, LicenseMIT},
	"tatoeba_proverb": {LicenseCCBY20FR},
	"cc_cedict":       {LicenseCCBYSA40},
	"wiktionary":      {LicenseCCBYSA40},
}

// Words is a stream of headword records.
type Words = iter.Seq2[Word, error]

// Examples is a stream of example records.
type Examples = iter.Seq2[Example, error]

// Quotes is a stream of quote records.
type Quotes = iter.Seq2[Quote, error]

// Concat yields every record of each stream in turn, like itertools.chain. It
// stops at the first error.
func Concat[T any](streams ...iter.Seq2[T, error]) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		for _, stream := range streams {
			for record, err := range stream {
				if !yield(record, err) || err != nil {
					return
				}
			}
		}
	}
}

// Slice yields the records of s in order without error.
func Slice[T any](s []T) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		for _, record := range s {
			if !yield(record, nil) {
				return
			}
		}
	}
}
