package sampler_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

func buildTestSnapshot() *sampler.Snapshot {
	words := []sampler.WordEntry{
		{ID: 1, WordLen: 5, Collins: 5, CEFR: "A1", POSMask: 1, Tags: []string{"core", "cet4"}, DailyEligible: true},
		{ID: 2, WordLen: 7, Collins: 4, CEFR: "A2", POSMask: 2, Tags: []string{"core", "cet4"}, DailyEligible: true},
		{ID: 3, WordLen: 8, Collins: 3, CEFR: "B1", POSMask: 4, Tags: []string{"cet6"}, DailyEligible: true},
		{ID: 4, WordLen: 9, Collins: 3, CEFR: "B2", POSMask: 2 | 4, Tags: []string{"ielts"}, DailyEligible: true},
		{ID: 5, WordLen: 11, Collins: 2, CEFR: "C1", POSMask: 1, Tags: []string{"toefl", "gre"}, DailyEligible: false},
		{ID: 6, WordLen: 12, Collins: 1, CEFR: "C2", POSMask: 4, Tags: []string{"gre"}, DailyEligible: false},
	}
	quotes := []sampler.QuoteEntry{
		{ID: 10, Category: "wisdom", CharLen: 34},
		{ID: 11, Category: "proverb", CharLen: 48},
		{ID: 12, Category: "perseverance", CharLen: 72},
	}
	return sampler.NewSnapshot(1, len(words), 10, len(quotes), "2026-11-29T00:00:00Z", words, quotes)
}

func TestWordIndexBuilderWordCount(t *testing.T) {
	builder := sampler.NewWordIndexBuilder(10)
	if got := builder.WordCount(); got != 0 {
		t.Errorf("WordCount() with reserved capacity and no words = %d, want 0", got)
	}
	for i, w := range []sampler.WordEntry{{ID: 42, DailyEligible: true}, {ID: 85}} {
		builder.Add(w)
		if got, want := builder.WordCount(), i+1; got != want {
			t.Errorf("WordCount() after Add(%+v) = %d, want %d", w, got, want)
		}
	}
}

func TestSampleWords(t *testing.T) {
	snap := buildTestSnapshot()

	t.Run("seeded_draw_is_reproducible", func(t *testing.T) {
		gotA := snap.SampleWords(sampler.WordFilter{Count: 3, Seed: "fixed-2026"})
		gotB := snap.SampleWords(sampler.WordFilter{Count: 3, Seed: "fixed-2026"})
		if diff := cmp.Diff(gotA, gotB); diff != "" {
			t.Errorf("SampleWords(seed=fixed-2026) mismatch (-first +second):\n%s", diff)
		}
	})

	t.Run("unfiltered_draw_caps_at_pool_length", func(t *testing.T) {
		got := snap.SampleWords(sampler.WordFilter{Count: 50})
		if len(got) != 6 {
			t.Errorf("len(SampleWords(count=50)) = %d, want 6", len(got))
		}
	})

	t.Run("exact_cefr_pos_tag_and_length_match", func(t *testing.T) {
		got := snap.SampleWords(sampler.WordFilter{
			Count:   5,
			CEFRs:   map[string]bool{"B2": true},
			Tags:    map[string]bool{"ielts": true},
			POSMask: 2,
			MinLen:  8,
			MaxLen:  10,
		})
		if diff := cmp.Diff([]uint32{4}, got); diff != "" {
			t.Errorf("SampleWords(B2+ielts+v) mismatch (-want +got):\n%s", diff)
		}
	})

	t.Run("difficulty_tiers_1_through_5", func(t *testing.T) {
		for diffTier := 1; diffTier <= 5; diffTier++ {
			got := snap.SampleWords(sampler.WordFilter{Count: 2, Diff: diffTier, Seed: "tier"})
			if len(got) == 0 {
				t.Errorf("SampleWords(Diff=%d) returned empty slice", diffTier)
			}
		}
	})

	t.Run("impossible_filter_and_nil_snapshot_return_nil", func(t *testing.T) {
		if got := snap.SampleWords(sampler.WordFilter{Count: 2, MinLen: 50}); got != nil {
			t.Errorf("SampleWords(MinLen=50) = %v, want nil", got)
		}
		var nilSnap *sampler.Snapshot
		if got := nilSnap.SampleWords(sampler.WordFilter{Count: 1}); got != nil {
			t.Errorf("nilSnap.SampleWords() = %v, want nil", got)
		}
	})
}

func TestSampleWordsSparseDraw(t *testing.T) {
	ids := []uint32{10, 20, 30, 40, 50, 60, 70, 80, 90}
	words := make([]sampler.WordEntry, len(ids))
	for i, id := range ids {
		words[i] = sampler.WordEntry{ID: id}
	}
	snap := sampler.NewSnapshot(1, len(words), 0, 0, "", words, nil)
	for _, tc := range []struct {
		name string
		seed string
	}{
		{name: "seeded", seed: "sparse"}, // The first two draws hit the same index.
		{name: "unseeded"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			filter := sampler.WordFilter{Count: 2, Seed: tc.seed}
			got := snap.SampleWords(filter)
			if len(got) != filter.Count {
				t.Fatalf("SampleWords(%+v) = %v, want two IDs", filter, got)
			}
			if got[0] == got[1] || !slices.Contains(ids, got[0]) || !slices.Contains(ids, got[1]) {
				t.Errorf("SampleWords(%+v) = %v, want two distinct IDs from %v", filter, got, ids)
			}
			if tc.seed != "" {
				if again := snap.SampleWords(filter); !slices.Equal(got, again) {
					t.Errorf("repeated SampleWords(%+v) = %v, want %v", filter, again, got)
				}
			}
			if !slices.Equal(snap.AllWordIDs, ids) {
				t.Errorf("AllWordIDs after SampleWords(%+v) = %v, want %v", filter, snap.AllWordIDs, ids)
			}
		})
	}
}

func TestSampleWordsCorePool(t *testing.T) {
	snap := buildTestSnapshot()
	f := sampler.WordFilter{CoreOnly: true, Count: 50, Seed: "core"}
	got := snap.SampleWords(f)
	if len(got) != 4 {
		t.Fatalf("SampleWords(core) = %v, want four eligible words", got)
	}
	for _, id := range got {
		if id > 4 {
			t.Errorf("SampleWords(core) returned ineligible ID %d", id)
		}
	}
	if diff := cmp.Diff(got, snap.SampleWords(f)); diff != "" {
		t.Errorf("Seeded core results changed (-first +second):\n%s", diff)
	}

	noCore := sampler.NewSnapshot(1, 2, 0, 0, "", []sampler.WordEntry{
		{ID: 10, CEFR: "A1"}, {ID: 11, CEFR: "B2"},
	}, nil)
	if got := noCore.SampleWords(f); len(got) != 2 {
		t.Errorf("SampleWords(core) with no eligible words = %v, want both words", got)
	}
	f.CEFRs = map[string]bool{"B2": true}
	if diff := cmp.Diff([]uint32{11}, noCore.SampleWords(f)); diff != "" {
		t.Errorf("Filtered fallback mismatch (-want +got):\n%s", diff)
	}
}

func TestSnapshotCoreMembershipAndFallback(t *testing.T) {
	snap := sampler.NewSnapshot(1, 3, 0, 0, "", []sampler.WordEntry{
		{ID: 42, Headword: "zebra", DailyEligible: true}, {ID: 7, Headword: "tail"},
		{ID: 11, Headword: "apple", DailyEligible: true},
	}, nil)
	if snap.DailyPoolFallback {
		t.Fatal("DailyPoolFallback = true, want false for a proper subset")
	}
	for _, tc := range []struct {
		headword string
		want     bool
	}{{"apple", true}, {"zebra", true}, {"tail", false}, {"Apple", false}, {"", false}} {
		if got := snap.IsCoreHeadword(tc.headword); got != tc.want {
			t.Errorf("IsCoreHeadword(%q) = %t, want %t", tc.headword, got, tc.want)
		}
	}
	for _, tc := range []struct {
		id   uint32
		want bool
	}{{11, true}, {42, true}, {7, false}, {99, false}} {
		if got := snap.IsCoreWordID(tc.id); got != tc.want {
			t.Errorf("IsCoreWordID(%d) = %t, want %t", tc.id, got, tc.want)
		}
	}

	fallback := sampler.NewSnapshot(1, 2, 0, 0, "", []sampler.WordEntry{{ID: 1}, {ID: 2}}, nil)
	if !fallback.DailyPoolFallback {
		t.Error("DailyPoolFallback = false, want true when no word is eligible")
	}
	if fallback.IsCoreWordID(1) {
		t.Error("IsCoreWordID(1) = true for fallback pool, want false")
	}
	if fallback.IsCoreHeadword("anything") {
		t.Error("IsCoreHeadword(anything) = true for fallback pool, want false")
	}
	var nilSnapshot *sampler.Snapshot
	if nilSnapshot.IsCoreHeadword("anything") {
		t.Error("nil Snapshot.IsCoreHeadword(anything) = true, want false")
	}

	// Every word eligible: the core pool is the whole corpus, not a fallback.
	allCore := sampler.NewSnapshot(1, 2, 0, 0, "", []sampler.WordEntry{
		{ID: 2, DailyEligible: true}, {ID: 1, DailyEligible: true},
	}, nil)
	if allCore.DailyPoolFallback {
		t.Error("DailyPoolFallback = true when every word is eligible, want false")
	}
	for _, tc := range []struct {
		id   uint32
		want bool
	}{{1, true}, {2, true}, {3, false}} {
		if got := allCore.IsCoreWordID(tc.id); got != tc.want {
			t.Errorf("all-eligible IsCoreWordID(%d) = %t, want %t", tc.id, got, tc.want)
		}
	}

	empty := sampler.NewSnapshot(1, 0, 0, 0, "", nil, nil)
	if empty.DailyPoolFallback {
		t.Error("empty snapshot DailyPoolFallback = true, want false")
	}
}

func TestWordIndexPreservesFiltersAndStatistics(t *testing.T) {
	snap := sampler.NewSnapshot(1, 4, 0, 0, "", []sampler.WordEntry{
		{ID: 11, WordLen: 7, CEFR: "B2", POSMask: 1 | 2, Tags: []string{"ielts", "gre", "ielts"}, DailyEligible: true},
		{ID: 42, WordLen: 7, CEFR: "B2", POSMask: 2, NGSLTier: "NAWL", DailyEligible: true},
		{ID: 58, WordLen: 8, Collins: 4, POSMask: 4, Tags: []string{"ielts"}},
		{ID: 90, WordLen: 3, CEFR: "a1", Collins: 3, DailyEligible: true},
	}, nil)

	for _, tc := range []struct {
		got, want []lexicon.TagStat
	}{
		{snap.CEFRStats, []lexicon.TagStat{{Name: "B2", Count: 2}, {Name: "a1", Count: 1}}},
		{snap.CEFRStatsByCount, []lexicon.TagStat{{Name: "B2", Count: 2}, {Name: "a1", Count: 1}}},
		{snap.POSStats, []lexicon.TagStat{{Name: "v", Count: 2}, {Name: "adj", Count: 1}, {Name: "n", Count: 1}}},
		{snap.TagStats, []lexicon.TagStat{{Name: "ielts", Count: 3}, {Name: "gre", Count: 1}}},
	} {
		if diff := cmp.Diff(tc.want, tc.got); diff != "" {
			t.Errorf("Index statistics changed (-want +got):\n%s", diff)
		}
	}
	for _, tc := range []struct {
		filter sampler.WordFilter
		want   uint32
	}{
		{sampler.WordFilter{CoreOnly: true, Tags: map[string]bool{"nawl": true}, POSMask: 2, CEFRs: map[string]bool{"B2": true}, Diff: 4, MinLen: 7, MaxLen: 7}, 42},
		{sampler.WordFilter{Diff: 2, Tags: map[string]bool{"ielts": true}}, 58},
		{sampler.WordFilter{CoreOnly: true, Diff: 3, CEFRs: map[string]bool{"A1": true}}, 90},
	} {
		tc.filter.Count = 5
		if diff := cmp.Diff([]uint32{tc.want}, snap.SampleWords(tc.filter)); diff != "" {
			t.Errorf("SampleWords(%+v) mismatch (-want +got):\n%s", tc.filter, diff)
		}
	}
}

func TestCEFRStatsByCountPreservesMetaAlphabeticalOrder(t *testing.T) {
	snap := sampler.NewSnapshot(1, 4, 0, 0, "", []sampler.WordEntry{
		{ID: 1, CEFR: "A1"},
		{ID: 2, CEFR: "B2"},
		{ID: 3, CEFR: "B2"},
		{ID: 4, CEFR: "B2"},
	}, nil)
	if diff := cmp.Diff([]lexicon.TagStat{{Name: "A1", Count: 1}, {Name: "B2", Count: 3}}, snap.CEFRStats); diff != "" {
		t.Errorf("CEFRStats meta order differs (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff([]lexicon.TagStat{{Name: "B2", Count: 3}, {Name: "A1", Count: 1}}, snap.CEFRStatsByCount); diff != "" {
		t.Errorf("CEFRStatsByCount differs (-want +got):\n%s", diff)
	}
}

func TestWordIndexPrecomputesCorpusAggregates(t *testing.T) {
	snap := sampler.NewSnapshot(1, 9, 0, 0, "", []sampler.WordEntry{
		{ID: 1, WordLen: 4, Collins: 5, NGSLTier: "NGSL"},
		{ID: 2, WordLen: 8, Collins: 5, NGSLTier: "NGSL"},
		{ID: 3, WordLen: 5, Collins: 0, NGSLTier: "NAWL"},
		{ID: 4, WordLen: 7, Collins: 0},
		{ID: 5, WordLen: 3, Collins: 3},
		{ID: 6, WordLen: 13, Collins: 2},
		{ID: 7, WordLen: 8, Collins: 4},
		{ID: 8, WordLen: 10, Collins: 1},
		{ID: 9, WordLen: 0, Collins: 0},
	}, nil)

	for _, tc := range []struct {
		name string
		got  []lexicon.TagStat
		want []lexicon.TagStat
	}{
		{
			name: "ngsl tiers include missing as unlisted",
			got:  snap.NGSLTierStats,
			want: []lexicon.TagStat{{Name: "unlisted", Count: 6}, {Name: "NGSL", Count: 2}, {Name: "NAWL", Count: 1}},
		},
		{
			name: "collins stars use names zero through five",
			got:  snap.CollinsStarStats,
			want: []lexicon.TagStat{{Name: "0", Count: 3}, {Name: "5", Count: 2}, {Name: "1", Count: 1}, {Name: "2", Count: 1}, {Name: "3", Count: 1}, {Name: "4", Count: 1}},
		},
		{
			name: "word length buckets omit empty and invalid lengths",
			got:  snap.WordLengthStats,
			want: []lexicon.TagStat{{Name: "5-8", Count: 4}, {Name: "1-4", Count: 2}, {Name: "13+", Count: 1}, {Name: "9-12", Count: 1}},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if diff := cmp.Diff(tc.want, tc.got); diff != "" {
				t.Errorf("aggregate differs (-want +got):\n%s", diff)
			}
		})
	}

	empty := sampler.NewSnapshot(1, 0, 0, 0, "", nil, nil)
	for name, got := range map[string][]lexicon.TagStat{
		"ngsl": empty.NGSLTierStats, "collins": empty.CollinsStarStats, "word length": empty.WordLengthStats,
	} {
		if got == nil || len(got) != 0 {
			t.Errorf("empty %s aggregate = %#v, want non-nil empty slice", name, got)
		}
	}
}

func TestSampleQuotesFiltersAndEmptyInputs(t *testing.T) {
	snap := buildTestSnapshot()
	for _, tc := range []struct {
		name   string
		snap   *sampler.Snapshot
		filter sampler.QuoteFilter
		want   []uint32
	}{
		{name: "nil_snapshot", filter: sampler.QuoteFilter{Count: 1}},
		{
			name: "no_quotes", snap: sampler.NewSnapshot(1, 0, 0, 0, "", nil, nil),
			filter: sampler.QuoteFilter{Count: 1},
		},
		{name: "zero_count", snap: snap},
		{
			name: "unfiltered_draw_caps_at_pool_length", snap: snap,
			filter: sampler.QuoteFilter{Count: 5}, want: []uint32{10, 11, 12},
		},
		{
			name: "category_and_inclusive_lengths", snap: snap,
			filter: sampler.QuoteFilter{
				Count: 5, Categories: map[string]bool{"wisdom": true, "perseverance": true},
				MinLen: 34, MaxLen: 72,
			},
			want: []uint32{10, 12},
		},
		{
			name: "category_match_outside_length_range", snap: snap,
			filter: sampler.QuoteFilter{
				Count: 5, Categories: map[string]bool{"perseverance": true}, MaxLen: 71,
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.snap.SampleQuotes(tc.filter)
			slices.Sort(got)
			if !cmp.Equal(got, tc.want) {
				t.Errorf("SampleQuotes(%+v) = %#v, want %#v", tc.filter, got, tc.want)
			}
		})
	}
}

func TestSampleQuotesAndPickDaily(t *testing.T) {
	snap := buildTestSnapshot()

	qSeedA := snap.SampleQuotes(sampler.QuoteFilter{
		Count:      2,
		Seed:       "q-seed",
		Categories: map[string]bool{"wisdom": true, "proverb": true},
		MinLen:     30,
		MaxLen:     60,
	})
	qSeedB := snap.SampleQuotes(sampler.QuoteFilter{
		Count:      2,
		Seed:       "q-seed",
		Categories: map[string]bool{"wisdom": true, "proverb": true},
		MinLen:     30,
		MaxLen:     60,
	})
	if len(qSeedA) != 2 {
		t.Fatalf("len(SampleQuotes) = %d, want 2", len(qSeedA))
	}
	if diff := cmp.Diff(qSeedA, qSeedB); diff != "" {
		t.Errorf("SampleQuotes seeded mismatch (-first +second):\n%s", diff)
	}

	if got := snap.SampleQuotes(sampler.QuoteFilter{Count: 1, MinLen: 500}); got != nil {
		t.Errorf("SampleQuotes(MinLen=500) = %v, want nil", got)
	}

	w1, q1 := snap.PickDaily("salt-a", "2026-11-29", nil, nil)
	w2, q2 := snap.PickDaily("salt-a", "2026-11-29", nil, nil)
	if w1 == 0 || q1 == 0 || w1 != w2 || q1 != q2 {
		t.Errorf("PickDaily deterministic mismatch: (%d,%d) vs (%d,%d)", w1, q1, w2, q2)
	}

	// Yesterday's entries lose to any entry not seen recently.
	wRot, qRot := snap.PickDaily("salt-a", "2026-11-29",
		map[uint32]string{w1: "2026-11-28"}, map[uint32]string{q1: "2026-11-28"})
	if wRot == w1 || qRot == q1 {
		t.Errorf("PickDaily did not rotate away from recent IDs: (%d,%d)", wRot, qRot)
	}
}

func TestPickDailyMissingPools(t *testing.T) {
	words := []sampler.WordEntry{{ID: 7}}
	quotes := []sampler.QuoteEntry{{ID: 15}}
	for _, tc := range []struct {
		name    string
		snap    *sampler.Snapshot
		wordID  uint32
		quoteID uint32
	}{
		{name: "nil_snapshot"},
		{name: "empty_snapshot", snap: sampler.NewSnapshot(1, 0, 0, 0, "", nil, nil)},
		{name: "words_only", snap: sampler.NewSnapshot(1, 1, 0, 0, "", words, nil), wordID: 7},
		{name: "quotes_only", snap: sampler.NewSnapshot(1, 0, 0, 1, "", nil, quotes), quoteID: 15},
	} {
		t.Run(tc.name, func(t *testing.T) {
			wordID, quoteID := tc.snap.PickDaily("salt-a", "2026-11-29", nil, nil)
			if wordID != tc.wordID || quoteID != tc.quoteID {
				t.Errorf("PickDaily(salt-a, 2026-11-29, nil, nil) = (%d, %d), want (%d, %d)",
					wordID, quoteID, tc.wordID, tc.quoteID)
			}
		})
	}
}

func TestPickDailySkipsIdioms(t *testing.T) {
	words := []sampler.WordEntry{{ID: 1, DailyEligible: true}}
	mixed := sampler.NewSnapshot(1, 1, 0, 4, "", words, []sampler.QuoteEntry{
		{ID: 10, Category: "idiom"}, {ID: 11, Category: "quote"}, {ID: 12, Category: "Idiom"}, {ID: 13, Category: "proverb"},
	})
	if got := mixed.DailyQuoteIDs; !slices.Equal(got, []uint32{11, 13}) {
		t.Fatalf("DailyQuoteIDs = %v, want [11 13]", got)
	}
	for day := 1; day <= 28; day++ {
		date := fmt.Sprintf("2026-02-%02d", day)
		if _, quoteID := mixed.PickDaily("salt-a", date, nil, nil); quoteID != 11 && quoteID != 13 {
			t.Fatalf("PickDaily(salt-a, %s) picked idiom %d", date, quoteID)
		}
	}
	// Only idioms remain: fall back to them rather than publishing no quote.
	idioms := sampler.NewSnapshot(1, 1, 0, 2, "", words, []sampler.QuoteEntry{
		{ID: 20, Category: "idiom"}, {ID: 21, Category: "idiom"},
	})
	if got := idioms.DailyQuoteIDs; !slices.Equal(got, []uint32{20, 21}) {
		t.Fatalf("DailyQuoteIDs = %v, want the idiom fallback [20 21]", got)
	}
	if _, quoteID := idioms.PickDaily("salt-a", "2026-02-01", nil, nil); quoteID != 20 && quoteID != 21 {
		t.Fatalf("PickDaily with only idioms = %d, want 20 or 21", quoteID)
	}
	// Random sampling still reaches idioms.
	if got := mixed.SampleQuotes(sampler.QuoteFilter{Count: 4, Categories: map[string]bool{"idiom": true}}); len(got) != 2 {
		t.Fatalf("SampleQuotes(category=idiom) = %v, want both idioms", got)
	}
}

func TestPickDailyBreaksOldestTiesWithSalt(t *testing.T) {
	snap := buildTestSnapshot()
	words := map[uint32]string{1: "2026-11-28", 2: "2026-11-25", 3: "2026-11-25", 4: "2026-11-27"}
	quotes := map[uint32]string{10: "2026-11-28", 11: "2026-11-25", 12: "2026-11-25"}
	// salt-c changes only the quote pick, exercising the two independent hashes.
	for _, tc := range []struct {
		salt    string
		wordID  uint32
		quoteID uint32
	}{
		{salt: "salt-a", wordID: 2, quoteID: 11},
		{salt: "salt-c", wordID: 2, quoteID: 12},
		{salt: "salt-b", wordID: 3, quoteID: 12},
	} {
		t.Run(tc.salt, func(t *testing.T) {
			wordID, quoteID := snap.PickDaily(tc.salt, "2026-11-29", words, quotes)
			if wordID != tc.wordID || quoteID != tc.quoteID {
				t.Errorf("PickDaily(%q, 2026-11-29, %v, %v) = (%d, %d), want (%d, %d)",
					tc.salt, words, quotes, wordID, quoteID, tc.wordID, tc.quoteID)
			}
		})
	}
}

func TestPickDailyExhaustedPool(t *testing.T) {
	snap := sampler.NewSnapshot(1, 2, 0, 2, "",
		[]sampler.WordEntry{{ID: 1, DailyEligible: true}, {ID: 2, DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 10}, {ID: 11}},
	)
	words, quotes := map[uint32]string{}, map[uint32]string{}
	var prevW, prevQ uint32
	start := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	for i := range 20 {
		date := start.AddDate(0, 0, i).Format("2006-01-02")
		w, q := snap.PickDaily("salt-a", date, words, quotes)
		if w == 0 || q == 0 || w == prevW || q == prevQ {
			t.Fatalf("PickDaily(%s) = (%d,%d), yesterday was (%d,%d)", date, w, q, prevW, prevQ)
		}
		words[w], quotes[q] = date, date
		prevW, prevQ = w, q
	}
}

func TestPickDailyPrefersUnshownThenOldest(t *testing.T) {
	snap := sampler.NewSnapshot(1, 3, 0, 3, "",
		[]sampler.WordEntry{{ID: 1, DailyEligible: true}, {ID: 2, DailyEligible: true}, {ID: 3, DailyEligible: true}},
		[]sampler.QuoteEntry{{ID: 10}, {ID: 11}, {ID: 12}},
	)
	words := map[uint32]string{1: "2026-11-25", 2: "2026-11-28"}
	quotes := map[uint32]string{10: "2026-11-28", 11: "2026-11-25"}
	if w, q := snap.PickDaily("salt-a", "2026-11-29", words, quotes); w != 3 || q != 12 {
		t.Errorf("unshown picks = (%d,%d), want (3,12)", w, q)
	}
	words[3], quotes[12] = "2026-11-27", "2026-11-27"
	if w, q := snap.PickDaily("salt-a", "2026-11-29", words, quotes); w != 1 || q != 11 {
		t.Errorf("oldest picks = (%d,%d), want (1,11)", w, q)
	}
}

func TestSampleWordsFilteredSeedGolden(t *testing.T) {
	var words []sampler.WordEntry
	for id := uint32(1); id <= 40; id++ {
		pos := uint16(1)
		if id%2 == 0 {
			pos = 2
		}
		words = append(words, sampler.WordEntry{ID: id, POSMask: pos, WordLen: 6, DailyEligible: id <= 10})
	}
	snap := sampler.NewSnapshot(1, len(words), 0, 0, "", words, nil)
	// Captured before introducing reservoir sampling. Both sparse and dense
	// seeded selection preserve the exact order, not just the selected set.
	for _, tc := range []struct {
		core  bool
		count int
		want  []uint32
	}{
		{false, 4, []uint32{28, 20, 40, 16}},
		{false, 50, []uint32{28, 20, 40, 4, 14, 34, 26, 24, 6, 36, 30, 10, 2, 22, 32, 12, 16, 8, 18, 38}},
		{true, 4, []uint32{8, 6, 10, 4}},
	} {
		got := snap.SampleWords(sampler.WordFilter{Seed: "filtered-dictionary", POSMask: 2, Count: tc.count, CoreOnly: tc.core})
		if !slices.Equal(got, tc.want) {
			t.Errorf("filtered sample (core %t, count %d) = %v, want %v", tc.core, tc.count, got, tc.want)
		}
	}
}

func TestSampleWordsFilteredUnseeded(t *testing.T) {
	snap := buildTestSnapshot()
	for _, count := range []int{1, 10} {
		got := snap.SampleWords(sampler.WordFilter{POSMask: 4, Count: count})
		if len(got) != min(count, 3) {
			t.Fatalf("sample count = %d, want %d", len(got), min(count, 3))
		}
		seen := make(map[uint32]bool)
		for _, id := range got {
			if seen[id] || id != 3 && id != 4 && id != 6 {
				t.Errorf("sample contains duplicate or nonmatching ID %d: %v", id, got)
			}
			seen[id] = true
		}
	}
	pairs := make(map[[2]uint32]bool)
	for range 128 {
		got := snap.SampleWords(sampler.WordFilter{POSMask: 4, Count: 2})
		if len(got) != 2 || got[0] == got[1] {
			t.Fatalf("sample = %v, want 2 distinct words", got)
		}
		pairs[[2]uint32(got)] = true
	}
	if len(pairs) != 6 {
		t.Errorf("sample pairs = %v, want every order of two of the three matches", pairs)
	}

	if got := snap.SampleWords(sampler.WordFilter{MinLen: 100, Count: 3}); got != nil {
		t.Errorf("got %v for no matches, want nil", got)
	}
}

func TestCoreHeadwords(t *testing.T) {
	var nilSnap *sampler.Snapshot
	if got := nilSnap.CoreHeadwords(); got != nil {
		t.Errorf("nil.CoreHeadwords() = %v, want nil", got)
	}

	fallback := sampler.NewSnapshot(1, 2, 0, 1, "", []sampler.WordEntry{
		{ID: 1, Headword: "zebra", DailyEligible: false},
		{ID: 2, Headword: "apple", DailyEligible: false},
	}, []sampler.QuoteEntry{{ID: 1}})
	if !fallback.DailyPoolFallback {
		t.Fatal("expected DailyPoolFallback=true")
	}
	if got := fallback.CoreHeadwords(); got != nil {
		t.Errorf("fallback.CoreHeadwords() = %v, want nil", got)
	}

	realCore := sampler.NewSnapshot(1, 3, 0, 1, "", []sampler.WordEntry{
		{ID: 1, Headword: "zebra", DailyEligible: true},
		{ID: 2, Headword: "noncore", DailyEligible: false},
		{ID: 3, Headword: "apple", DailyEligible: true},
	}, []sampler.QuoteEntry{{ID: 1}})
	want := []string{"apple", "zebra"}
	if diff := cmp.Diff(want, realCore.CoreHeadwords()); diff != "" {
		t.Errorf("CoreHeadwords() mismatch (-want +got):\n%s", diff)
	}
}
