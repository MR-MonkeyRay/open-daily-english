package sampler_test

import (
	"testing"

	"github.com/google/go-cmp/cmp"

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

	w1, q1 := snap.PickDaily("2026-11-29", "salt-a", nil, nil)
	w2, q2 := snap.PickDaily("2026-11-29", "salt-a", nil, nil)
	if w1 == 0 || q1 == 0 || w1 != w2 || q1 != q2 {
		t.Errorf("PickDaily deterministic mismatch: (%d,%d) vs (%d,%d)", w1, q1, w2, q2)
	}

	// Exclude w1 and q1 to verify anti-repeat rotation; then exclude all to verify graceful fallback.
	wRot, qRot := snap.PickDaily("2026-11-29", "salt-a", map[uint32]bool{w1: true}, map[uint32]bool{q1: true})
	if wRot == w1 || qRot == q1 {
		t.Errorf("PickDaily did not rotate away from recent IDs: (%d,%d)", wRot, qRot)
	}

	allRecentW := map[uint32]bool{1: true, 2: true, 3: true, 4: true}
	allRecentQ := map[uint32]bool{10: true, 11: true, 12: true}
	wFallback, qFallback := snap.PickDaily("2026-11-29", "salt-a", allRecentW, allRecentQ)
	if wFallback == 0 || qFallback == 0 {
		t.Errorf("PickDaily full-exclusion fallback returned zero IDs: (%d,%d)", wFallback, qFallback)
	}
}
