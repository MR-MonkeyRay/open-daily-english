package sampler

import (
	"cmp"
	"crypto/sha256"
	"encoding/binary"
	"math/rand/v2"
	"slices"
)

// buildQuizBuckets runs before the daily pool can fall back or discard coreIndexes.
func (s *Snapshot) buildQuizBuckets() {
	mixed := slices.Clone(s.coreIndexes)
	slices.SortFunc(mixed, func(a, b uint32) int {
		return cmp.Compare(s.words[a].id, s.words[b].id)
	})
	s.quizBuckets[0] = mixed
	for _, index := range mixed {
		diff := s.words[index].diff
		s.quizBuckets[diff] = append(s.quizBuckets[diff], index)
	}
}

// QuizPage is a window of prompt candidates before question assembly.
type QuizPage struct {
	IDs            []uint32 // Candidate IDs in deck order; owned by the caller.
	Scanned        int      // Number of candidates visited (len(IDs)).
	CandidateTotal int      // Full deck size, before filtering out unusable prompts.
	Exhausted      bool     // No candidates remain after this window.
}

// QuizDeckPage returns up to count candidates starting at offset in a
// deterministic permutation of the strict core bucket (diff 0 mixes all tiers).
// The decoded seed, snapshot Version, and diff determine the deck; offset and
// count only select a window. At or past the end, it returns an exhausted page
// with no IDs and Scanned set to zero.
func (s *Snapshot) QuizDeckPage(seed [16]byte, diff, offset, count int) QuizPage {
	return s.QuizDeckPageFiltered(seed, diff, nil, offset, count)
}

// QuizDeckPageFiltered restricts the deck to core prompts matching any of the
// supplied tags before shuffling. Empty tags select the entire difficulty bucket.
func (s *Snapshot) QuizDeckPageFiltered(seed [16]byte, diff int, tags map[string]bool, offset, count int) QuizPage {
	if s == nil || diff < 0 || diff >= len(s.quizBuckets) || offset < 0 {
		return QuizPage{Exhausted: true}
	}
	bucket := s.quizBuckets[diff]
	total := len(bucket)
	var deck []uint32
	if len(tags) > 0 {
		match := s.wordMatcher(WordFilter{Tags: tags})
		deck = make([]uint32, 0, total)
		for _, index := range bucket {
			word := s.words[index]
			if match.matches(word, s.tagIDs) {
				deck = append(deck, word.id)
			}
		}
		total = len(deck)
	}
	page := QuizPage{CandidateTotal: total, Exhausted: offset >= total}
	if page.Exhausted || count <= 0 {
		return page
	}

	if len(tags) == 0 {
		deck = make([]uint32, total)
		for i, index := range bucket {
			deck[i] = s.words[index].id
		}
	}
	rng := quizRand("ode-quiz-deck-v1", seed, s.Version, uint32(diff))
	rng.Shuffle(len(deck), func(i, j int) { deck[i], deck[j] = deck[j], deck[i] })

	page.Scanned = min(count, total-offset)
	end := offset + page.Scanned
	page.IDs = slices.Clone(deck[offset:end])
	page.Exhausted = end == total
	return page
}

// QuizWordInfo returns the tier (1–5) and POS mask for a strict core ID.
// ok is false for any ID outside the strict core, including unknown IDs.
func (s *Snapshot) QuizWordInfo(id uint32) (diff int, posMask uint16, ok bool) {
	if s == nil {
		return 0, 0, false
	}
	mixed := s.quizBuckets[0]
	i, found := slices.BinarySearchFunc(mixed, id, func(index, id uint32) int {
		return cmp.Compare(s.words[index].id, id)
	})
	if !found {
		return 0, 0, false
	}
	word := s.words[mixed[i]]
	return int(word.diff), word.posMask, true
}

// QuizDistractorIDs returns up to 12 distinct strict core candidates from the
// prompt's own tier, excluding the prompt. Up to eight with an overlapping POS
// mask come first; any remaining slots are drawn from the unselected tier
// members. The decoded seed, snapshot Version, and prompt ID determine the
// draw independently of the deck and page. A non-core prompt has no candidates.
func (s *Snapshot) QuizDistractorIDs(seed [16]byte, promptID uint32) []uint32 {
	diff, posMask, ok := s.QuizWordInfo(promptID)
	if !ok {
		return nil
	}
	bucket := s.quizBuckets[diff]
	if len(bucket) <= 1 {
		return nil
	}
	ids := make([]uint32, min(12, len(bucket)-1))
	rng := quizRand("ode-quiz-options-v1", seed, s.Version, promptID)
	preferred := s.sampleQuizBucket(rng, bucket, ids[:min(8, len(ids))], func(w wordIndexEntry) bool {
		return w.id != promptID && w.posMask&posMask != 0
	})
	rest := s.sampleQuizBucket(rng, bucket, ids[len(preferred):], func(w wordIndexEntry) bool {
		return w.id != promptID && !slices.Contains(preferred, w.id)
	})
	return ids[:len(preferred)+len(rest)]
}

// sampleQuizBucket samples into a bounded reservoir and randomizes its order.
func (s *Snapshot) sampleQuizBucket(rng *rand.Rand, bucket, out []uint32, match func(wordIndexEntry) bool) []uint32 {
	if len(out) == 0 {
		return out
	}
	seen := 0
	for _, index := range bucket {
		word := s.words[index]
		if !match(word) {
			continue
		}
		if seen < len(out) {
			out[seen] = word.id
		} else if slot := rng.IntN(seen + 1); slot < len(out) {
			out[slot] = word.id
		}
		seen++
	}
	out = out[:min(seen, len(out))]
	rng.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
}

func quizRand(domain string, seed [16]byte, revision uint64, discriminator uint32) *rand.Rand {
	// The hash input is domain || raw seed || big-endian revision || big-endian diff or ID.
	var key [16 + 8 + 4]byte
	copy(key[:16], seed[:])
	binary.BigEndian.PutUint64(key[16:24], revision)
	binary.BigEndian.PutUint32(key[24:], discriminator)
	digest := sha256.Sum256(append([]byte(domain), key[:]...))
	return rand.New(rand.NewChaCha8(digest))
}
