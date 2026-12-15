// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package quotemerge combines quote streams in priority order, keeping the
// first occurrence of each quote with its original text and attribution.
package quotemerge

import (
	"fmt"
	"log/slog"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

// Revision identifies the merge rules in the import fingerprint.
// Bump it whenever the rules change, including spelling and stopword lists.
const Revision = "1"

// Source names a quote stream for diagnostics.
type Source struct {
	Name   string
	Quotes corpus.Quotes
}

// Merge yields quotes in source order, breaking ties in favor of earlier
// records. It drops records the publisher would skip (an empty side after
// trimming, or an empty Chinese key under KeyZH) before they can claim a key.
// A nil source is empty. Merge stops at the first source error or when the
// consumer stops.
func Merge(sources ...Source) corpus.Quotes {
	return func(yield func(corpus.Quote, error) bool) {
		seenZH := make(map[string]bool)
		seenEN := make(map[string]bool)
		near := nearIndex{postings: make(map[string][]int)}
		summary := make([]string, 0, len(sources))
		for _, source := range sources {
			var kept, dropEmpty, dropZH, dropEN, dropNear int
			quotes := source.Quotes
			if quotes == nil {
				quotes = corpus.Slice[corpus.Quote](nil)
			}
			for q, err := range quotes {
				if err != nil {
					yield(corpus.Quote{}, fmt.Errorf("%s: %w", source.Name, err))
					return
				}
				zh := normalize.QuoteZHKey(q.ZH)
				if pystr.Strip(q.EN) == "" || pystr.Strip(q.ZH) == "" || (q.KeyZH && zh == "") {
					dropEmpty++
					continue
				}
				if zh != "" && seenZH[zh] {
					dropZH++
					continue
				}
				// Chinese-origin quotes can legitimately share an English gloss.
				if !q.KeyZH {
					en := ENKey(q.EN)
					if en != "" && seenEN[en] {
						dropEN++
						continue
					}
					if near.duplicateOrAdd(en) {
						dropNear++
						continue
					}
					if en != "" {
						seenEN[en] = true
					}
				}
				if zh != "" {
					seenZH[zh] = true
				}
				kept++
				if !yield(q, nil) {
					return
				}
			}
			summary = append(summary, fmt.Sprintf("%s: kept=%d dropped(empty=%d zh=%d en=%d near=%d)",
				source.Name, kept, dropEmpty, dropZH, dropEN, dropNear))
		}
		slog.Info("Quote merge: " + strings.Join(summary, "; "))
	}
}

// Each indexed quote contributes one posting per distinct content word.
// The posting lists and set sizes suffice to compute Jaccard similarity.
// A quote and its negation can share most content words, so near matches
// also require the same polarity.
type nearIndex struct {
	postings map[string][]int
	sizes    []int
	negated  []bool
}

func (idx *nearIndex) duplicateOrAdd(en string) bool {
	words := make(map[string]bool)
	negated := false
	for word := range strings.FieldsSeq(en) {
		if negation(word) {
			negated = !negated
		}
		if !stopword(word) {
			words[word] = true
		}
	}
	if len(words) < 3 {
		return false
	}

	shared := make(map[int]int)
	for word := range words {
		for _, id := range idx.postings[word] {
			if idx.negated[id] != negated {
				continue
			}
			shared[id]++
			intersection := shared[id]
			union := len(words) + idx.sizes[id] - intersection
			// The intersection can only grow. Compare against 4/5 exactly.
			if 5*intersection >= 4*union {
				return true
			}
		}
	}
	id := len(idx.sizes)
	idx.sizes = append(idx.sizes, len(words))
	idx.negated = append(idx.negated, negated)
	for word := range words {
		idx.postings[word] = append(idx.postings[word], id)
	}
	return false
}
