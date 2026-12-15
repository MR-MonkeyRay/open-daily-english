// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package quotemerge combines quote streams in priority order, keeping the
// first occurrence of each quote with its original text and attribution.
package quotemerge

import (
	"fmt"
	"log/slog"
	"strings"
	"unicode"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

// Revision identifies the merge rules in the import fingerprint.
// Bump it whenever the rules change, including spelling and stopword lists.
const Revision = "3"

// Source names a quote stream for diagnostics.
type Source struct {
	Name   string
	Quotes corpus.Quotes
}

// Merge yields quotes in source order, breaking ties in favor of earlier
// records. It drops records with an empty side after trimming or an empty
// comparison key in their key language before they can claim a key.
// A nil source is empty. Merge stops at the first source error or when the
// consumer stops.
func Merge(sources ...Source) corpus.Quotes {
	return func(yield func(corpus.Quote, error) bool) {
		seenZH := make(map[string]bool)
		seenEN := make(map[string]bool)
		seenPublisherEN := make(map[string]bool)
		near := nearIndex{postings: make(map[string][]int)}
		variants := make(map[string][]keptVariant)
		summary := make([]string, 0, len(sources))
		for _, source := range sources {
			var kept, dropEmpty, dropZH, dropVariant, dropEN, dropNear int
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
				en := ENKey(q.EN)
				if pystr.Strip(q.EN) == "" || pystr.Strip(q.ZH) == "" || (q.KeyZH && zh == "") || (!q.KeyZH && en == "") {
					dropEmpty++
					continue
				}
				if zh != "" && seenZH[zh] {
					dropZH++
					continue
				}
				// Variant spellings of one idiom or proverb (温故知新 and
				// 温故而知新) share a gloss and most of their characters.
				han := hanSet(q.ZH)
				if keptZH := variantMatch(variants[en], han); keptZH != "" {
					slog.Debug("Dropped quote variant", "dropped_zh", q.ZH, "kept_zh", keptZH, "en_key", en)
					dropVariant++
					continue
				}
				// Chinese-origin quotes can legitimately share an English gloss.
				if !q.KeyZH {
					publisherKey := normalize.QuoteENKey(q.EN)
					if seenEN[en] || seenPublisherEN[publisherKey] {
						dropEN++
						continue
					}
					if near.duplicateOrAdd(en) {
						dropNear++
						continue
					}
					seenEN[en] = true
					seenPublisherEN[publisherKey] = true
				}
				if zh != "" {
					seenZH[zh] = true
				}
				if en != "" && len(han) > 0 {
					variants[en] = append(variants[en], keptVariant{zh: q.ZH, han: han})
				}
				kept++
				if !yield(q, nil) {
					return
				}
			}
			summary = append(summary, fmt.Sprintf("%s: kept=%d dropped(empty=%d zh=%d variant=%d en=%d near=%d)",
				source.Name, kept, dropEmpty, dropZH, dropVariant, dropEN, dropNear))
		}
		slog.Info("Quote merge: " + strings.Join(summary, "; "))
	}
}

func hanSet(s string) map[rune]bool {
	set := make(map[rune]bool)
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			set[r] = true
		}
	}
	return set
}

type keptVariant struct {
	zh  string
	han map[rune]bool
}

// variantMatch returns the first kept text sharing at least half of the
// combined Han characters with this quote, or "" if none matches.
func variantMatch(kept []keptVariant, han map[rune]bool) string {
	for _, other := range kept {
		shared := 0
		for r := range han {
			if other.han[r] {
				shared++
			}
		}
		if 2*shared >= len(han)+len(other.han)-shared {
			return other.zh
		}
	}
	return ""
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
