package sampler_test

import (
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
