package sampler_test

import (
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

func TestSampleWords(t *testing.T) {
	snap := sampler.NewSnapshot(
		1, 4, 0, 2, "2026-11-29T00:00:00Z",
		[]sampler.WordEntry{
			{ID: 10, WordLen: 11, CEFR: "C1", POSMask: 1, Tags: []string{"ielts"}, DailyEligible: true},
			{ID: 20, WordLen: 9, CEFR: "B2", POSMask: 4, Tags: []string{"cet6"}, DailyEligible: true},
			{ID: 30, WordLen: 7, CEFR: "A2", POSMask: 3, Tags: []string{"cet4"}, DailyEligible: false},
			{ID: 40, WordLen: 8, CEFR: "C2", POSMask: 4, Tags: []string{"gre"}, DailyEligible: true},
		},
		[]sampler.QuoteEntry{
			{ID: 1, Category: "wisdom", CharLen: 33},
			{ID: 2, Category: "proverb", CharLen: 22},
		},
	)

	t.Run("seeded_draw_is_reproducible", func(t *testing.T) {
		filter := sampler.WordFilter{Count: 3, Seed: "study-seed-01"}
		gotFirst := snap.SampleWords(filter)
		gotSecond := snap.SampleWords(filter)
		if diff := cmp.Diff(gotFirst, gotSecond); diff != "" {
			t.Errorf("SampleWords(%+v) second draw mismatch (-want +got):\n%s", filter, diff)
		}
	})

	tests := []struct {
		name   string
		filter sampler.WordFilter
		want   []uint32
	}{
		{
			name:   "exact_cefr_and_pos_match",
			filter: sampler.WordFilter{Count: 5, CEFRs: map[string]bool{"B2": true}, POSMask: 4},
			want:   []uint32{20},
		},
		{
			name:   "impossible_length_returns_nil",
			filter: sampler.WordFilter{Count: 5, MinLen: 50},
			want:   nil,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := snap.SampleWords(tc.filter)
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("SampleWords(%+v) mismatch (-want +got):\n%s", tc.filter, diff)
			}
		})
	}
}
