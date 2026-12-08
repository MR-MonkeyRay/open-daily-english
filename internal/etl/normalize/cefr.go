// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package normalize

import (
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

// InferCEFRLevel gives a valid explicit level priority over rank, tag and
// Collins tiers. Among inferred tiers the first one wins; nil is unclassified.
func InferCEFRLevel(explicit string, bncRank, frqRank, collins int, tagsCSV string) *string {
	switch level := pystr.Upper(explicit); level {
	case "A1", "A2", "B1", "B2", "C1", "C2":
		return &level
	}

	best := max(0, bncRank, frqRank)
	if bncRank > 0 && frqRank > 0 {
		best = min(bncRank, frqRank)
	}
	const noTier = 6
	tagTier := noTier
	for tag := range strings.SplitSeq(tagsCSV, ",") {
		switch tag {
		case "zk":
			tagTier = 1
		case "gk", "cet4":
			tagTier = min(tagTier, 2)
		case "cet6", "ky", "kaoyan":
			tagTier = min(tagTier, 3)
		case "ielts", "toefl":
			tagTier = min(tagTier, 4)
		case "gre":
			tagTier = min(tagTier, 5)
		}
	}
	rankTier := noTier
	switch {
	case best == 0:
	case best <= 1000:
		rankTier = 1
	case best <= 3500:
		rankTier = 2
	case best <= 8000:
		rankTier = 3
	case best <= 16000:
		rankTier = 4
	case best <= 35000:
		rankTier = 5
	}
	collinsTier := noTier
	if 1 <= collins && collins <= 5 {
		collinsTier = 6 - collins
	}
	tier := min(tagTier, rankTier, collinsTier)
	if tier == noTier {
		return nil
	}
	if tier == 1 && 0 < best && best <= 500 {
		return nullable("A1")
	}
	return nullable([6]string{"", "A2", "B1", "B2", "C1", "C2"}[tier])
}
