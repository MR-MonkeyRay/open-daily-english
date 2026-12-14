package sampler_test

import (
	"fmt"
	"math"
	"slices"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

var quizSeed = [16]byte{0x42}

func quizSnapshot(version uint64, words []sampler.WordEntry) *sampler.Snapshot {
	return sampler.NewSnapshot(version, len(words), 0, 0, "", words, nil)
}

func TestQuizDeckReplayAndPaging(t *testing.T) {
	const total = 23
	words := make([]sampler.WordEntry, total)
	wantIDs := make([]uint32, total)
	for i := range words {
		words[i] = sampler.WordEntry{ID: uint32(total-i) * 10, CEFR: "B1", DailyEligible: true}
		wantIDs[i] = uint32(i+1) * 10
	}
	snap := quizSnapshot(42, words)
	// Pinned before tag filtering: existing clients can resume a q1 deck.
	want := []uint32{160, 140, 100, 20, 40, 10, 120, 180, 80, 210, 200, 60, 90, 230, 220, 110, 50, 170, 130, 30, 70, 190, 150}

	for _, count := range []int{3, 10} {
		var ids []uint32
		for offset := 0; offset < total; {
			page := snap.QuizDeckPage(quizSeed, 3, offset, count)
			scanned := min(count, total-offset)
			if len(page.IDs) != scanned || page.Scanned != scanned || page.CandidateTotal != total ||
				page.Exhausted != (offset+scanned == total) {
				t.Fatalf("QuizDeckPage(offset=%d, count=%d) = %+v; want %d candidates, total %d",
					offset, count, page, scanned, total)
			}
			ids = append(ids, page.IDs...)
			offset += page.Scanned
		}
		if !slices.Equal(ids, want) {
			t.Errorf("deck with count=%d = %v, want %v", count, ids, want)
		}
		slices.Sort(ids)
		if !slices.Equal(ids, wantIDs) {
			t.Errorf("sorted candidates = %v, want each of %v once", ids, wantIDs)
		}
	}

	// Row order and the in-process publication ID do not change a deck.
	slices.Reverse(words)
	rebuilt := quizSnapshot(42, words)
	if got := rebuilt.QuizDeckPage(quizSeed, 3, 0, total).IDs; !slices.Equal(got, want) {
		t.Errorf("same version from reversed input = %v, want %v", got, want)
	}
	for _, tc := range []struct {
		name string
		snap *sampler.Snapshot
		seed [16]byte
		diff int
	}{
		{"seed", snap, [16]byte{0x43}, 3},
		{"revision", quizSnapshot(42+(1<<32), words), quizSeed, 3},
		{"diff", snap, quizSeed, 0}, // Same IDs as tier 3, different RNG input.
	} {
		if got := tc.snap.QuizDeckPage(tc.seed, tc.diff, 0, total).IDs; slices.Equal(got, want) {
			t.Errorf("changing %s did not change the deck: %v", tc.name, got)
		}
	}

	page := snap.QuizDeckPage(quizSeed, 3, 0, 3)
	page.IDs[0] = 0
	if got := snap.QuizDeckPage(quizSeed, 3, 0, 3).IDs; !slices.Equal(got, want[:3]) {
		t.Errorf("mutating a page changed later draws: %v, want %v", got, want[:3])
	}
}

func TestQuizDeckFilteredReplayAndPaging(t *testing.T) {
	words := []sampler.WordEntry{
		{ID: 8, CEFR: "B1", DailyEligible: true, Tags: []string{"cet4"}},
		{ID: 3, CEFR: "B1", DailyEligible: true, Tags: []string{"cet4", "cet6"}},
		{ID: 6, CEFR: "B1", DailyEligible: true, Tags: []string{"cet6"}},
		{ID: 2, CEFR: "B1", DailyEligible: true, Tags: []string{"cet6"}},
		{ID: 1, CEFR: "B1", DailyEligible: true, Tags: []string{"ielts"}},
		{ID: 4, CEFR: "B2", DailyEligible: true, Tags: []string{"cet4"}},
		{ID: 5, CEFR: "B1", Tags: []string{"cet6"}},
	}
	snap := quizSnapshot(42, words)
	// Filtering must happen before shuffling, as if only the four matches existed.
	want := quizSnapshot(42, words[:4]).QuizDeckPage(quizSeed, 3, 0, 4).IDs
	for _, tc := range []struct {
		tags  map[string]bool
		count int
	}{
		{map[string]bool{"cet4": true, "cet6": true}, 3},
		{map[string]bool{"cet6": true, "cet4": true}, 1},
	} {
		for offset := 0; offset < len(want); offset += tc.count {
			page := snap.QuizDeckPageFiltered(quizSeed, 3, tc.tags, offset, tc.count)
			end := min(len(want), offset+tc.count)
			if !slices.Equal(page.IDs, want[offset:end]) || page.CandidateTotal != len(want) ||
				page.Scanned != end-offset || page.Exhausted != (end == len(want)) {
				t.Errorf("count=%d offset=%d: page = %+v, want slice [%d:%d] of %v", tc.count, offset, page, offset, end, want)
			}
		}
	}
}

func TestQuizDeckFilteredExhaustion(t *testing.T) {
	snap := buildTestSnapshot()
	for _, tc := range []struct {
		tag           string
		offset, total int
	}{
		{"gre", 0, 0}, // Only non-core words match.
		{"cet4", 2, 2},
		{"cet4", math.MaxInt32, 2},
	} {
		page := snap.QuizDeckPageFiltered(quizSeed, 0, map[string]bool{tc.tag: true}, tc.offset, 10)
		if len(page.IDs) != 0 || page.Scanned != 0 || page.CandidateTotal != tc.total || !page.Exhausted {
			t.Errorf("tag=%s offset=%d: page = %+v, want exhausted with total %d", tc.tag, tc.offset, page, tc.total)
		}
	}
}

func TestQuizDeckOffsetBoundaries(t *testing.T) {
	snap := buildTestSnapshot()
	for _, offset := range []int{4, 5, math.MaxInt32} {
		page := snap.QuizDeckPage(quizSeed, 0, offset, 10)
		if len(page.IDs) != 0 || page.Scanned != 0 || page.CandidateTotal != 4 || !page.Exhausted {
			t.Errorf("QuizDeckPage(offset=%d) = %+v, want empty and exhausted with total 4", offset, page)
		}
	}
	page := snap.QuizDeckPage(quizSeed, 0, 1, math.MaxInt)
	if len(page.IDs) != 3 || page.Scanned != 3 || page.CandidateTotal != 4 || !page.Exhausted {
		t.Errorf("QuizDeckPage with oversized count = %+v, want last 3 candidates", page)
	}
}

func TestQuizDeckInvalidInputs(t *testing.T) {
	snap := buildTestSnapshot()
	for _, tc := range []struct {
		name   string
		snap   *sampler.Snapshot
		diff   int
		offset int
		count  int
		total  int
	}{
		{name: "nil_snapshot", snap: nil, diff: 0, count: 1},
		{name: "empty_snapshot", snap: quizSnapshot(1, nil), diff: 0, count: 1},
		{name: "negative_diff", snap: snap, diff: -1, count: 1},
		{name: "diff_above_range", snap: snap, diff: 6, count: 1},
		{name: "negative_offset", snap: snap, diff: 0, offset: -1, count: 1},
		{name: "zero_count", snap: snap, diff: 0, count: 0, total: 4},
		{name: "negative_count", snap: snap, diff: 0, count: -1, total: 4},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page := tc.snap.QuizDeckPage(quizSeed, tc.diff, tc.offset, tc.count)
			if len(page.IDs) != 0 || page.Scanned != 0 || page.CandidateTotal != tc.total ||
				page.Exhausted != (tc.total == 0) {
				t.Errorf("QuizDeckPage() = %+v, want no IDs, no scans, total %d, exhausted %v",
					page, tc.total, tc.total == 0)
			}
		})
	}
}

func TestQuizStrictCoreBucketsAndWordInfo(t *testing.T) {
	words := []sampler.WordEntry{
		{ID: 11, CEFR: "A1", DailyEligible: true, POSMask: 1},
		{ID: 8, Collins: 4, DailyEligible: true, POSMask: 2},
		{ID: 23, CEFR: "B1"},
		{ID: 9, Collins: 3, DailyEligible: true, POSMask: 4},
		{ID: 14, DailyEligible: true},
		{ID: 4, CEFR: "C2", DailyEligible: true, POSMask: 4},
		{ID: 2, CEFR: "C1", DailyEligible: true, POSMask: 1 | 2},
	}
	snap := quizSnapshot(1, words)
	for diff, want := range [][]uint32{{2, 4, 8, 9, 11, 14}, {11}, {8}, {9}, {14}, {2, 4}} {
		page := snap.QuizDeckPage(quizSeed, diff, 0, 10)
		slices.Sort(page.IDs)
		if !slices.Equal(page.IDs, want) || page.CandidateTotal != len(want) ||
			page.Scanned != len(want) || !page.Exhausted {
			t.Errorf("tier %d: sorted page = %+v, want IDs %v and exhausted", diff, page, want)
		}
	}
	for _, tc := range []struct {
		id   uint32
		diff int
		pos  uint16
	}{
		{11, 1, 1}, {8, 2, 2}, {9, 3, 4}, {14, 4, 0}, {4, 5, 4}, {2, 5, 1 | 2},
		{23, 0, 0}, {99, 0, 0},
	} {
		diff, pos, ok := snap.QuizWordInfo(tc.id)
		if diff != tc.diff || pos != tc.pos || ok != (tc.diff != 0) {
			t.Errorf("QuizWordInfo(%d) = (%d, %d, %v), want (%d, %d, %v)",
				tc.id, diff, pos, ok, tc.diff, tc.pos, tc.diff != 0)
		}
	}
}

func TestQuizDoesNotUseDailyPoolFallback(t *testing.T) {
	snap := quizSnapshot(1, []sampler.WordEntry{{ID: 1, CEFR: "A1"}, {ID: 2, CEFR: "A1"}})
	if legacy := snap.SampleWords(sampler.WordFilter{CoreOnly: true, Count: 10}); len(legacy) != 2 {
		t.Fatalf("SampleWords(core) = %v, want legacy fallback to both words", legacy)
	}
	for diff := range 6 {
		page := snap.QuizDeckPage(quizSeed, diff, 0, 10)
		if len(page.IDs) != 0 || page.Scanned != 0 || page.CandidateTotal != 0 || !page.Exhausted {
			t.Errorf("QuizDeckPage(tier=%d) with no core = %+v, want empty exhausted deck", diff, page)
		}
	}
	if diff, pos, ok := snap.QuizWordInfo(1); ok || diff != 0 || pos != 0 {
		t.Errorf("QuizWordInfo(1) = (%d, %d, %v), want no strict core entry", diff, pos, ok)
	}
	if got := snap.QuizDistractorIDs(quizSeed, 1); len(got) != 0 {
		t.Errorf("QuizDistractorIDs(1) = %v, want no candidates", got)
	}
}

func TestQuizDistractorsPreferOverlappingPOSInPromptTier(t *testing.T) {
	const promptID = 1
	words := []sampler.WordEntry{
		{ID: promptID, CEFR: "B1", POSMask: 1 | 2, DailyEligible: true},
		{ID: 90, CEFR: "B1", POSMask: 1},                      // Not core.
		{ID: 91, CEFR: "B2", POSMask: 1, DailyEligible: true}, // Not the prompt tier.
	}
	for id := uint32(2); id <= 25; id++ {
		pos := uint16(4)
		if id >= 14 {
			pos = 1 | 4 // Overlaps, but is not identical to the prompt's mask.
		}
		words = append(words, sampler.WordEntry{ID: id, CEFR: "B1", POSMask: pos, DailyEligible: true})
	}
	snap := quizSnapshot(42, words)
	want := snap.QuizDistractorIDs(quizSeed, promptID)
	if len(want) != 12 {
		t.Fatalf("QuizDistractorIDs() = %v, want 12 candidates", want)
	}
	for i, id := range want {
		diff, pos, ok := snap.QuizWordInfo(id)
		if id == promptID || !ok || diff != 3 || slices.Contains(want[:i], id) {
			t.Errorf("candidate %d in %v is the prompt, not core, from another tier or duplicated", id, want)
		}
		if i < 8 && pos&(1|2) == 0 {
			t.Errorf("preferred candidate %d (mask %b) does not overlap the prompt's POS", id, pos)
		}
	}

	slices.Reverse(words)
	if got := quizSnapshot(42, words).QuizDistractorIDs(quizSeed, promptID); !slices.Equal(got, want) {
		t.Errorf("same version from reversed input = %v, want %v", got, want)
	}
	if got := quizSnapshot(43, words).QuizDistractorIDs(quizSeed, promptID); slices.Equal(got, want) {
		t.Errorf("changing revision did not change the distractors: %v", got)
	}
	if got := snap.QuizDistractorIDs([16]byte{0x43}, promptID); slices.Equal(got, want) {
		t.Errorf("changing seed did not change the distractors: %v", got)
	}

	// Drawing for other prompts must not advance shared RNG state.
	for _, id := range want {
		snap.QuizDistractorIDs(quizSeed, id)
	}
	if got := snap.QuizDistractorIDs(quizSeed, promptID); !slices.Equal(got, want) {
		t.Errorf("replaying after other draws = %v, want %v", got, want)
	}
}

func TestQuizDistractorsFillFromRemainingOverlappingPOS(t *testing.T) {
	words := make([]sampler.WordEntry, 13)
	for i := range words {
		words[i] = sampler.WordEntry{ID: uint32(i + 1), CEFR: "B1", POSMask: 1, DailyEligible: true}
	}
	got := quizSnapshot(42, words).QuizDistractorIDs(quizSeed, 1)
	slices.Sort(got)
	want := []uint32{2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13}
	if !slices.Equal(got, want) {
		t.Errorf("sorted candidates = %v, want every other same-POS ID %v", got, want)
	}
}

func TestQuizDistractorsFillAfterOneToSevenPreferredCandidates(t *testing.T) {
	for preferredCount := 1; preferredCount <= 7; preferredCount++ {
		t.Run(fmt.Sprintf("preferred_%d", preferredCount), func(t *testing.T) {
			words := []sampler.WordEntry{{
				ID: 1, CEFR: "B1", POSMask: 1, DailyEligible: true,
			}}
			for i := 0; i < preferredCount; i++ {
				words = append(words, sampler.WordEntry{
					ID: uint32(i + 2), CEFR: "B1", POSMask: 1, DailyEligible: true,
				})
			}
			for i := 0; i < 16; i++ {
				words = append(words, sampler.WordEntry{
					ID: uint32(100 + i), CEFR: "B1", POSMask: 2, DailyEligible: true,
				})
			}

			snap := quizSnapshot(42, words)
			got := snap.QuizDistractorIDs(quizSeed, 1)
			if len(got) != 12 {
				t.Fatalf("QuizDistractorIDs() = %v, want 12 candidates", got)
			}
			for i, id := range got {
				_, pos, ok := snap.QuizWordInfo(id)
				if id == 1 || !ok || slices.Contains(got[:i], id) {
					t.Errorf("candidate %d in %v is the prompt, not core or duplicated", id, got)
				}
				wantPreferred := i < preferredCount
				if preferred := pos&1 != 0; preferred != wantPreferred {
					t.Errorf("candidate %d at index %d has POS mask %b, preferred = %v, want %v",
						id, i, pos, preferred, wantPreferred)
				}
			}
		})
	}
}

func TestQuizDistractorsUseAvailableCandidates(t *testing.T) {
	snap := quizSnapshot(1, []sampler.WordEntry{
		{ID: 1, CEFR: "A2", POSMask: 1, DailyEligible: true},
		{ID: 2, CEFR: "A2", POSMask: 4, DailyEligible: true},
		{ID: 3, CEFR: "A2", POSMask: 1 | 4, DailyEligible: true},
		{ID: 4, CEFR: "B1", DailyEligible: true},
		{ID: 5, CEFR: "A2", POSMask: 1},
	})
	if got, want := snap.QuizDistractorIDs(quizSeed, 1), []uint32{3, 2}; !slices.Equal(got, want) {
		t.Errorf("QuizDistractorIDs(1) = %v, want %v (overlapping POS first)", got, want)
	}
	for _, id := range []uint32{4, 5, 99} {
		if got := snap.QuizDistractorIDs(quizSeed, id); len(got) != 0 {
			t.Errorf("QuizDistractorIDs(%d) = %v, want no candidates", id, got)
		}
	}
}

func BenchmarkQuizDeckPage(b *testing.B) {
	words := make([]sampler.WordEntry, 20_000)
	for i := range words {
		words[i] = sampler.WordEntry{ID: uint32(i + 1), CEFR: "B1", DailyEligible: true}
		if i%100 == 0 {
			words[i].Tags = []string{"gre", "cet4"}
		} else if i%5 != 4 {
			words[i].Tags = []string{"cet4"}
		}
	}
	snap := quizSnapshot(42, words)
	b.Run("unfiltered", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			snap.QuizDeckPage(quizSeed, 0, 0, 10)
		}
	})
	for _, tc := range []struct{ name, tag string }{
		{"sparse_1pct", "gre"},
		{"broad_80pct", "cet4"},
	} {
		b.Run(tc.name, func(b *testing.B) {
			tags := map[string]bool{tc.tag: true}
			b.ReportAllocs()
			for b.Loop() {
				snap.QuizDeckPageFiltered(quizSeed, 0, tags, 0, 10)
			}
		})
	}
}
