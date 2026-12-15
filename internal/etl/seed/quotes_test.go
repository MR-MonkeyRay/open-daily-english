// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package seed

import (
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

// TestSeedQuotesValid checks the embedded quotes against the publisher's
// column widths and the shared category, source and license vocabularies.
func TestSeedQuotesValid(t *testing.T) {
	categories := []string{corpus.CategoryQuote, corpus.CategoryProverb, corpus.CategoryIdiom}
	enKeys := map[string]int{}
	zhKeys := map[string]int{}
	for i, quote := range collect(t, Quotes()) {
		for field, value := range map[string]string{
			"en": quote.EN, "zh": quote.ZH, "author": quote.Author, "category": quote.Category,
			"source": quote.Source, "attribution": quote.Attribution, "license": quote.License,
		} {
			if strings.TrimSpace(value) != value || value == "" {
				t.Errorf("quote %d: %s %q is empty or has surrounding whitespace", i, field, value)
			}
		}
		for field, limit := range map[string]struct {
			value string
			max   int
		}{
			"author": {quote.Author, 128}, "category": {quote.Category, 32}, "source": {quote.Source, 32},
			"attribution": {quote.Attribution, 255}, "license": {quote.License, 32},
		} {
			if n := utf8.RuneCountInString(limit.value); n > limit.max {
				t.Errorf("quote %d: %s has %d characters, column allows %d", i, field, n, limit.max)
			}
		}
		if !slices.Contains(categories, quote.Category) {
			t.Errorf("quote %d: category %q is not one of %v", i, quote.Category, categories)
		}
		if licenses, ok := corpus.QuoteSourceLicenses[quote.Source]; !ok || !slices.Contains(licenses, quote.License) {
			t.Errorf("quote %d: source %q does not allow license %q", i, quote.Source, quote.License)
		}
		// QuoteBox strips leading and trailing quotation marks before display.
		if strings.ContainsAny(quote.EN[:1]+quote.EN[len(quote.EN)-1:], "\"'“”‘’") {
			t.Errorf("quote %d: English %q starts or ends with a quotation mark", i, quote.EN)
		}
		if quote.KeyZH {
			t.Errorf("quote %d: seed quotes must keep their English key", i)
		}
		if prior, ok := enKeys[normalize.SHA1Hex(quote.EN)]; ok {
			t.Errorf("quotes %d and %d share an English key", prior, i)
		}
		enKeys[normalize.SHA1Hex(quote.EN)] = i
		if prior, ok := zhKeys[normalize.QuoteZHKey(quote.ZH)]; ok {
			t.Errorf("quotes %d and %d share a Chinese key", prior, i)
		}
		zhKeys[normalize.QuoteZHKey(quote.ZH)] = i
	}
}
