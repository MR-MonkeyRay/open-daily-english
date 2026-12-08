// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package normalize_test

import (
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

func BenchmarkNormalizeText(b *testing.B) {
	for name, text := range map[string]string{
		"Clean":            "A small fish that lives in the deep ocean.",
		"MarkupAndUnicode": "<b>ｎ．</b> 深海鱼；发光的鱼\n  v.  发光\r",
	} {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				normalize.NormalizeText(text)
			}
		})
	}
}

func BenchmarkSplitBilingualSenses(b *testing.B) {
	for name, text := range map[string][2]string{
		"OnePOS":   {"n. a long trip", "n. 旅程"},
		"Compound": {"n. a long trip\nvt. & vi. travel somewhere\nn. a long trip\nadj. travelling", "v. 旅行\r\nn. 旅程\n[网络] 长途"},
	} {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				normalize.SplitBilingualSenses(text[0], text[1])
			}
		})
	}
}

func BenchmarkTokenizeAndLemmatize(b *testing.B) {
	for name, text := range map[string]string{
		"Plain":     "The lanternfish glows quietly under dark ocean waves.",
		"Inflected": "Case markers label cities while we ran running races and re-ran.",
	} {
		b.Run(name, func(b *testing.B) {
			lookup := map[string]string{"cities": "city", "ran": "run", "running": "run"}
			known := map[string]struct{}{"glows": {}, "markers": {}}
			b.ReportAllocs()
			for b.Loop() {
				normalize.TokenizeAndLemmatize(text, lookup, known)
			}
		})
	}
}
