// Package sampler provides lock-free in-memory random and seeded lexical sampling.
package sampler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"math/rand/v2"
	"sort"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

// POSBitMap maps canonical part-of-speech abbreviations to compact 16-bit flags.
var POSBitMap = map[string]uint16{
	"n":      1,
	"v":      2,
	"adj":    4,
	"adv":    8,
	"prep":   16,
	"pron":   32,
	"conj":   64,
	"interj": 128,
	"phrase": 256,
}

// WordEntry stores compact in-memory filter attributes (~32 bytes/entry) for fast sampling.
type WordEntry struct {
	ID            uint32
	WordLen       uint8
	Collins       uint8
	CEFR          string
	NGSLTier      string
	POSMask       uint16
	Tags          []string
	DailyEligible bool
}

// QuoteEntry stores compact quote filter attributes in memory.
type QuoteEntry struct {
	ID       uint32
	Category string
	CharLen  uint16
}

// WordFilter defines multi-dimensional random word sampling constraints.
type WordFilter struct {
	CoreOnly bool // Limit sampling to daily-eligible words, when there are any.
	Count    int
	Seed     string
	CEFRs    map[string]bool
	Tags     map[string]bool
	POSMask  uint16
	Diff     int // 0 = unset, 1..5
	MinLen   int
	MaxLen   int
}

// QuoteFilter defines random quote sampling constraints.
type QuoteFilter struct {
	Count      int
	Seed       string
	Categories map[string]bool
	MinLen     int
	MaxLen     int
}

// Snapshot is an immutable read-only index swapped atomically via atomic.Pointer.
type Snapshot struct {
	Version       uint64
	WordCount     int
	ExampleCount  int
	QuoteCount    int
	UpdatedAt     string
	Words         []WordEntry
	AllWordIDs    []uint32
	DailyWordIDs  []uint32
	Quotes        []QuoteEntry
	AllQuoteIDs   []uint32
	CEFRStats     []lexicon.TagStat
	POSStats      []lexicon.TagStat
	TagStats      []lexicon.TagStat
	QuoteCatStats []lexicon.TagStat
}

// NewSnapshot constructs an immutable Snapshot and precomputes tag statistics and ID pools.
func NewSnapshot(
	version uint64,
	wordCount, exampleCount, quoteCount int,
	updatedAt string,
	words []WordEntry,
	quotes []QuoteEntry,
) *Snapshot {
	cefrCounts := map[string]int{}
	posCounts := map[string]int{}
	tagCounts := map[string]int{}
	catCounts := map[string]int{}

	allWordIDs := make([]uint32, len(words))
	dailyIDs := make([]uint32, 0, len(words)/2+1)

	for i, w := range words {
		allWordIDs[i] = w.ID
		if w.DailyEligible {
			dailyIDs = append(dailyIDs, w.ID)
		}
		if w.CEFR != "" {
			cefrCounts[w.CEFR]++
		}
		for posName, bit := range POSBitMap {
			if (w.POSMask & bit) != 0 {
				posCounts[posName]++
			}
		}
		for _, t := range w.Tags {
			if t != "" {
				tagCounts[t]++
			}
		}
	}
	if len(dailyIDs) == 0 {
		dailyIDs = allWordIDs
	}

	allQuoteIDs := make([]uint32, len(quotes))
	for i, q := range quotes {
		allQuoteIDs[i] = q.ID
		if q.Category != "" {
			catCounts[q.Category]++
		}
	}

	return &Snapshot{
		Version:       version,
		WordCount:     wordCount,
		ExampleCount:  exampleCount,
		QuoteCount:    quoteCount,
		UpdatedAt:     updatedAt,
		Words:         words,
		AllWordIDs:    allWordIDs,
		DailyWordIDs:  dailyIDs,
		Quotes:        quotes,
		AllQuoteIDs:   allQuoteIDs,
		CEFRStats:     sortedTagStats(cefrCounts, true),
		POSStats:      sortedTagStats(posCounts, false),
		TagStats:      sortedTagStats(tagCounts, false),
		QuoteCatStats: sortedTagStats(catCounts, false),
	}
}

// SampleWords returns up to f.Count uniformly sampled word IDs matching f without replacement.
// If no entries match f, SampleWords returns nil without silently degrading to unfiltered words.
func (s *Snapshot) SampleWords(f WordFilter) []uint32 {
	if s == nil || len(s.Words) == 0 || f.Count <= 0 {
		return nil
	}
	pool := s.AllWordIDs
	if f.CoreOnly {
		pool = s.DailyWordIDs
	}
	hasFilter := len(f.CEFRs) > 0 || len(f.Tags) > 0 || f.POSMask != 0 || f.Diff > 0 || f.MinLen > 0 || f.MaxLen > 0
	if !hasFilter {
		return pickUniform(pool, f.Count, f.Seed)
	}

	candidates := make([]uint32, 0, 256)
	restrictToEligible := len(pool) < len(s.AllWordIDs)
	for _, w := range s.Words {
		if (!restrictToEligible || w.DailyEligible) && matchesWord(w, f) {
			candidates = append(candidates, w.ID)
		}
	}
	if len(candidates) == 0 {
		return nil
	}
	return pickUniform(candidates, f.Count, f.Seed)
}

// SampleQuotes returns up to f.Count uniformly sampled quote IDs matching f without replacement.
func (s *Snapshot) SampleQuotes(f QuoteFilter) []uint32 {
	if s == nil || len(s.Quotes) == 0 || f.Count <= 0 {
		return nil
	}
	hasFilter := len(f.Categories) > 0 || f.MinLen > 0 || f.MaxLen > 0
	if !hasFilter {
		return pickUniform(s.AllQuoteIDs, f.Count, f.Seed)
	}

	candidates := make([]uint32, 0, len(s.Quotes))
	for _, q := range s.Quotes {
		if len(f.Categories) > 0 && !f.Categories[strings.ToLower(q.Category)] {
			continue
		}
		if f.MinLen > 0 && int(q.CharLen) < f.MinLen {
			continue
		}
		if f.MaxLen > 0 && int(q.CharLen) > f.MaxLen {
			continue
		}
		candidates = append(candidates, q.ID)
	}
	if len(candidates) == 0 {
		return nil
	}
	return pickUniform(candidates, f.Count, f.Seed)
}

// PickDaily deterministically selects one eligible word ID and one quote ID from HMAC(salt, dateStr),
// preferring IDs absent from the recent history, then IDs with the oldest last-seen date.
// Recent appearances are YYYY-MM-DD dates, keyed by ID.
func (s *Snapshot) PickDaily(
	salt, dateStr string,
	recentWords, recentQuotes map[uint32]string,
) (wordID uint32, quoteID uint32) {
	if s == nil {
		return 0, 0
	}
	mac := hmac.New(sha256.New, []byte(salt))
	mac.Write([]byte("daily:" + dateStr))
	sum := mac.Sum(nil)
	wHash := binary.BigEndian.Uint64(sum[0:8])
	qHash := binary.BigEndian.Uint64(sum[8:16])

	return pickLeastRecent(s.DailyWordIDs, recentWords, wHash), pickLeastRecent(s.AllQuoteIDs, recentQuotes, qHash)
}

func pickLeastRecent(ids []uint32, lastSeen map[uint32]string, hash uint64) uint32 {
	if len(ids) == 0 {
		return 0
	}
	if len(lastSeen) == 0 {
		return ids[hash%uint64(len(ids))]
	}
	candidates := make([]uint32, 0, len(ids))
	oldest := lastSeen[ids[0]]
	for _, id := range ids {
		seen := lastSeen[id] // An absent ID sorts before all dates.
		if seen < oldest {
			oldest = seen
			candidates = candidates[:0]
		}
		if seen == oldest {
			candidates = append(candidates, id)
		}
	}
	return candidates[hash%uint64(len(candidates))]
}

func matchesWord(w WordEntry, f WordFilter) bool {
	if f.MinLen > 0 && int(w.WordLen) < f.MinLen {
		return false
	}
	if f.MaxLen > 0 && int(w.WordLen) > f.MaxLen {
		return false
	}
	if f.POSMask != 0 && (w.POSMask&f.POSMask) == 0 {
		return false
	}
	if len(f.CEFRs) > 0 && !f.CEFRs[strings.ToUpper(w.CEFR)] {
		return false
	}
	if f.Diff > 0 && diffTier(w) != f.Diff {
		return false
	}
	if len(f.Tags) > 0 {
		matched := false
		for _, t := range w.Tags {
			if f.Tags[t] {
				matched = true
				break
			}
		}
		if !matched && w.NGSLTier != "" && f.Tags[strings.ToLower(w.NGSLTier)] {
			matched = true
		}
		if !matched {
			return false
		}
	}
	return true
}

func diffTier(w WordEntry) int {
	switch w.CEFR {
	case "A1":
		return 1
	case "A2":
		return 2
	case "B1":
		return 3
	case "B2":
		return 4
	case "C1", "C2":
		return 5
	default:
		if w.Collins >= 4 {
			return 2
		}
		if w.Collins == 3 {
			return 3
		}
		return 4
	}
}

func pickUniform(pool []uint32, k int, seed string) []uint32 {
	n := len(pool)
	if n == 0 || k <= 0 {
		return nil
	}
	if k > n {
		k = n
	}

	var rng *rand.Rand
	if seed != "" {
		digest := sha256.Sum256([]byte(seed))
		rng = rand.New(rand.NewChaCha8(digest))
	}
	nextInt := func(limit int) int {
		if rng != nil {
			return rng.IntN(limit)
		}
		return rand.IntN(limit)
	}

	// Sparse O(k)-allocation fast path when k << len(pool).
	if k*4 < n {
		out := make([]uint32, 0, k)
		used := make(map[int]struct{}, k)
		for len(out) < k {
			idx := nextInt(n)
			if _, exists := used[idx]; !exists {
				used[idx] = struct{}{}
				out = append(out, pool[idx])
			}
		}
		return out
	}

	buf := make([]uint32, n)
	copy(buf, pool)
	for i := 0; i < k; i++ {
		j := i + nextInt(n-i)
		buf[i], buf[j] = buf[j], buf[i]
	}
	return buf[:k]
}

func sortedTagStats(m map[string]int, alphaSort bool) []lexicon.TagStat {
	out := make([]lexicon.TagStat, 0, len(m))
	for k, v := range m {
		out = append(out, lexicon.TagStat{Name: k, Count: v})
	}
	sort.Slice(out, func(i, j int) bool {
		if alphaSort || out[i].Count == out[j].Count {
			return out[i].Name < out[j].Name
		}
		return out[i].Count > out[j].Count
	})
	return out
}
