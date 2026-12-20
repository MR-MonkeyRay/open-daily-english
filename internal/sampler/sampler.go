// Package sampler provides lock-free in-memory random and seeded lexical sampling.
package sampler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"math"
	"math/rand/v2"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

// WordEntry holds the filter attributes used to build a snapshot.
// CEFR and NGSLTier are the database enum values.
type WordEntry struct {
	ID            uint32
	Headword      string
	WordLen       uint8
	Collins       uint8
	CEFR          string
	NGSLTier      string
	POSMask       uint16
	Tags          []string
	DailyEligible bool
}

// wordIndexEntry is 16 bytes. Its tag range indexes the snapshot's flat slice of tag IDs.
type wordIndexEntry struct {
	id       uint32
	tagStart uint32
	tagCount uint16
	posMask  uint16
	cefr     uint8
	ngsl     uint8
	wordLen  uint8
	diff     uint8
}

// idiomQuoteCategory marks Chinese idioms. They stay available to random
// sampling but are kept out of the daily edition's quote pool.
const idiomQuoteCategory = "idiom"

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

var nextPublicationID atomic.Uint64

// Snapshot is an immutable read-only index swapped atomically via atomic.Pointer.
type Snapshot struct {
	publicationID uint64
	Version       uint64
	WordCount     int
	ExampleCount  int
	QuoteCount    int
	UpdatedAt     string
	words         []wordIndexEntry
	coreIndexes   []uint32
	cefrNames     []string
	ngslNames     []string
	tagIDs        []uint32
	tagNames      []string
	AllWordIDs    []uint32
	DailyWordIDs  []uint32
	// DailyPoolFallback is true when no word is daily-eligible and core
	// sampling therefore falls back to all words. A corpus whose words are all
	// eligible has a real core pool equal to the whole corpus.
	DailyPoolFallback bool
	coreWordIDs       []uint32
	coreHeadwords     []string
	quizBuckets       [6][]uint32 // Strict core indexes into words, ordered by word ID.
	Quotes            []QuoteEntry
	AllQuoteIDs       []uint32
	// DailyQuoteIDs holds the quotes eligible for daily editions: every quote
	// except idioms, or all quotes when nothing else is available.
	DailyQuoteIDs    []uint32
	CEFRStats        []lexicon.TagStat
	CEFRStatsByCount []lexicon.TagStat
	POSStats         []lexicon.TagStat
	TagStats         []lexicon.TagStat
	QuoteCatStats    []lexicon.TagStat
	NGSLTierStats    []lexicon.TagStat
	CollinsStarStats []lexicon.TagStat
	WordLengthStats  []lexicon.TagStat
}

// NewSnapshot constructs an immutable Snapshot and precomputes statistics and ID pools.
func NewSnapshot(
	version uint64,
	wordCount, exampleCount, quoteCount int,
	updatedAt string,
	words []WordEntry,
	quotes []QuoteEntry,
) *Snapshot {
	builder := NewWordIndexBuilder(len(words))
	for _, w := range words {
		builder.Add(w)
	}
	return builder.Snapshot(version, wordCount, exampleCount, quoteCount, updatedAt, quotes)
}

// WordIndexBuilder builds the word index incrementally so the loader can stream rows.
type WordIndexBuilder struct {
	index            *Snapshot
	cefrCounts       map[string]int
	posCounts        map[string]int
	tagCounts        map[string]int
	ngslCounts       map[string]int
	collinsCounts    map[string]int
	wordLengthCounts map[string]int
	cefrIDs          map[string]uint8
	ngslIDs          map[string]uint8
	tagIDs           map[string]uint32
}

// NewWordIndexBuilder reserves room for the given number of words.
func NewWordIndexBuilder(capacity int) *WordIndexBuilder {
	return &WordIndexBuilder{
		index: &Snapshot{
			words:      make([]wordIndexEntry, 0, capacity),
			AllWordIDs: make([]uint32, 0, capacity),
			cefrNames:  []string{""},
			ngslNames:  []string{""},
		},
		cefrCounts:       make(map[string]int),
		posCounts:        make(map[string]int),
		tagCounts:        make(map[string]int),
		ngslCounts:       make(map[string]int),
		collinsCounts:    make(map[string]int),
		wordLengthCounts: make(map[string]int),
		cefrIDs:          map[string]uint8{"": 0},
		ngslIDs:          map[string]uint8{"": 0},
		tagIDs:           make(map[string]uint32),
	}
}

// Add indexes one word in input order.
func (b *WordIndexBuilder) Add(w WordEntry) {
	s := b.index
	if w.DailyEligible {
		s.DailyWordIDs = append(s.DailyWordIDs, w.ID)
		s.coreIndexes = append(s.coreIndexes, uint32(len(s.words)))
		if w.Headword != "" {
			s.coreHeadwords = append(s.coreHeadwords, w.Headword)
		}
	}
	s.AllWordIDs = append(s.AllWordIDs, w.ID)

	entry := wordIndexEntry{
		id: w.ID, wordLen: w.WordLen, posMask: w.POSMask, diff: diffTier(w),
		cefr:     intern(strings.ToUpper(w.CEFR), b.cefrIDs, &s.cefrNames),
		ngsl:     intern(strings.ToLower(w.NGSLTier), b.ngslIDs, &s.ngslNames),
		tagStart: uint32(len(s.tagIDs)), tagCount: uint16(len(w.Tags)),
	}
	for _, tag := range w.Tags {
		s.tagIDs = append(s.tagIDs, intern(tag, b.tagIDs, &s.tagNames))
		if tag != "" {
			b.tagCounts[tag]++
		}
	}
	s.words = append(s.words, entry)

	if w.CEFR != "" {
		b.cefrCounts[w.CEFR]++
	}
	for posName, bit := range lexicon.POSBits {
		if w.POSMask&bit != 0 {
			b.posCounts[posName]++
		}
	}
	ngslTier := strings.TrimSpace(w.NGSLTier)
	if ngslTier == "" {
		ngslTier = "unlisted"
	}
	b.ngslCounts[ngslTier]++
	if w.Collins <= 5 {
		b.collinsCounts[strconv.Itoa(int(w.Collins))]++
	}
	switch {
	case w.WordLen >= 1 && w.WordLen <= 4:
		b.wordLengthCounts["1-4"]++
	case w.WordLen >= 5 && w.WordLen <= 8:
		b.wordLengthCounts["5-8"]++
	case w.WordLen >= 9 && w.WordLen <= 12:
		b.wordLengthCounts["9-12"]++
	case w.WordLen >= 13:
		b.wordLengthCounts["13+"]++
	}
}

// intern shares the names behind the snapshot's filter codes.
func intern[T uint8 | uint32](name string, ids map[string]T, names *[]string) T {
	if code, ok := ids[name]; ok {
		return code
	}
	code := T(len(*names))
	ids[name] = code
	*names = append(*names, name)
	return code
}

// WordCount returns the number of words added to the builder.
func (b *WordIndexBuilder) WordCount() int { return len(b.index.words) }

// Snapshot finalizes the index. Do not reuse the builder after this call.
func (b *WordIndexBuilder) Snapshot(
	version uint64, wordCount, exampleCount, quoteCount int, updatedAt string, quotes []QuoteEntry,
) *Snapshot {
	s := b.index
	s.Version = version
	s.publicationID = nextPublicationID.Add(1)
	s.WordCount = wordCount
	s.ExampleCount = exampleCount
	s.QuoteCount = quoteCount
	s.UpdatedAt = updatedAt
	s.buildQuizBuckets()
	// Only an empty core pool is a fallback. When every word is eligible the
	// core pool is the whole corpus, so it shares AllWordIDs but stays real.
	s.DailyPoolFallback = len(s.DailyWordIDs) == 0 && len(s.AllWordIDs) > 0
	if len(s.DailyWordIDs) == 0 || len(s.DailyWordIDs) == len(s.AllWordIDs) {
		s.DailyWordIDs = s.AllWordIDs
		s.coreIndexes = nil
	}
	if !s.DailyPoolFallback {
		s.coreWordIDs = append([]uint32(nil), s.DailyWordIDs...)
		sort.Slice(s.coreWordIDs, func(i, j int) bool { return s.coreWordIDs[i] < s.coreWordIDs[j] })
		sort.Strings(s.coreHeadwords)
		s.coreHeadwords = slices.Compact(s.coreHeadwords)
	}
	s.CEFRStats = sortedTagStats(b.cefrCounts, true)
	s.CEFRStatsByCount = sortedTagStats(b.cefrCounts, false)
	s.POSStats = sortedTagStats(b.posCounts, false)
	s.TagStats = sortedTagStats(b.tagCounts, false)
	s.NGSLTierStats = sortedTagStats(b.ngslCounts, false)
	s.CollinsStarStats = sortedTagStats(b.collinsCounts, false)
	s.WordLengthStats = sortedTagStats(b.wordLengthCounts, false)

	catCounts := map[string]int{}

	allQuoteIDs := make([]uint32, len(quotes))
	var dailyQuoteIDs []uint32
	for i, q := range quotes {
		allQuoteIDs[i] = q.ID
		if q.Category != "" {
			catCounts[q.Category]++
		}
		if !strings.EqualFold(q.Category, idiomQuoteCategory) {
			dailyQuoteIDs = append(dailyQuoteIDs, q.ID)
		}
	}
	if len(dailyQuoteIDs) == 0 || len(dailyQuoteIDs) == len(allQuoteIDs) {
		dailyQuoteIDs = allQuoteIDs
	}

	s.Quotes = quotes
	s.AllQuoteIDs = allQuoteIDs
	s.DailyQuoteIDs = dailyQuoteIDs
	s.QuoteCatStats = sortedTagStats(catCounts, false)
	return s
}

// PublicationID identifies this in-process snapshot, even when database versions repeat.
func (s *Snapshot) PublicationID() uint64 {
	if s == nil {
		return 0
	}
	return s.publicationID
}

// IsCoreWordID reports whether id belongs to the real daily-eligible core pool.
// It returns false when the core pool fell back to all words.
func (s *Snapshot) IsCoreWordID(id uint32) bool {
	if s == nil || s.DailyPoolFallback {
		return false
	}
	i := sort.Search(len(s.coreWordIDs), func(i int) bool { return s.coreWordIDs[i] >= id })
	return i < len(s.coreWordIDs) && s.coreWordIDs[i] == id
}

// IsCoreHeadword reports whether headword belongs to the real daily-eligible
// core pool. It returns false when the core pool fell back to all words.
func (s *Snapshot) IsCoreHeadword(headword string) bool {
	if s == nil || s.DailyPoolFallback {
		return false
	}
	i := sort.SearchStrings(s.coreHeadwords, headword)
	return i < len(s.coreHeadwords) && s.coreHeadwords[i] == headword
}

// CoreHeadwords returns the read-only sorted headwords of the real
// daily-eligible core pool, or nil when s is nil or fell back to all words.
// Callers must not modify the returned slice.
func (s *Snapshot) CoreHeadwords() []string {
	if s == nil || s.DailyPoolFallback {
		return nil
	}
	return s.coreHeadwords
}

// HasWords reports whether the in-memory index contains any words.
func (s *Snapshot) HasWords() bool { return len(s.words) > 0 }

// SampleWords returns up to f.Count uniformly sampled word IDs matching f without replacement.
// If no entries match f, SampleWords returns nil without silently degrading to unfiltered words.
func (s *Snapshot) SampleWords(f WordFilter) []uint32 {
	if s == nil || !s.HasWords() || f.Count <= 0 {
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

	match := s.wordMatcher(f)
	if f.Seed == "" && (!f.CoreOnly || s.coreIndexes == nil) {
		return s.sampleFilteredWords(f.Count, &match)
	}
	candidates := make([]uint32, 0, 256)
	if f.CoreOnly && s.coreIndexes != nil {
		for _, idx := range s.coreIndexes {
			if w := s.words[idx]; match.matches(w, s.tagIDs) {
				candidates = append(candidates, w.id)
			}
		}
	} else {
		for _, w := range s.words {
			if match.matches(w, s.tagIDs) {
				candidates = append(candidates, w.id)
			}
		}
	}
	return pickUniform(candidates, f.Count, f.Seed)
}

// sampleFilteredWords uses Li's Algorithm L: geometric skips over matching
// entries avoid drawing a random value for each match (doi:10.1145/198429.198435).
func (s *Snapshot) sampleFilteredWords(count int, match *wordMatcher) []uint32 {
	var out []uint32
	var logWeight float64
	var skip int
	for _, w := range s.words {
		if !match.matches(w, s.tagIDs) {
			continue
		}
		if len(out) < count {
			if out == nil {
				out = make([]uint32, 0, min(count, len(s.words), 50))
			}
			out = append(out, w.id)
			if len(out) < count {
				continue
			}
		} else if skip > 0 {
			skip--
			continue
		} else {
			out[rand.IntN(count)] = w.id
		}
		logWeight -= rand.ExpFloat64() / float64(count)
		next := -rand.ExpFloat64() / math.Log1p(-math.Exp(logWeight))
		if next >= float64(len(s.words)) {
			break // No further replacement can fall inside the corpus.
		}
		skip = int(next)
	}
	// Reservoir slots are not uniformly ordered; shuffle the selected IDs.
	rand.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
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
	return pickUniform(candidates, f.Count, f.Seed)
}

// PickDaily deterministically selects one eligible word ID and one daily-eligible quote ID
// (see DailyQuoteIDs) from HMAC(salt, dateStr),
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

	return pickLeastRecent(s.DailyWordIDs, recentWords, wHash), pickLeastRecent(s.DailyQuoteIDs, recentQuotes, qHash)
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

type wordMatcher struct {
	cefrs, ngsl [256]bool
	tags        []bool
	posMask     uint16
	checkCEFR   bool
	checkTags   bool
	diff        int
	minLen      int
	maxLen      int
}

func (s *Snapshot) wordMatcher(f WordFilter) wordMatcher {
	m := wordMatcher{
		checkCEFR: len(f.CEFRs) != 0, checkTags: len(f.Tags) != 0,
		posMask: f.POSMask, diff: f.Diff, minLen: f.MinLen, maxLen: f.MaxLen,
	}
	if m.checkCEFR {
		for code, name := range s.cefrNames {
			m.cefrs[code] = f.CEFRs[name]
		}
	}
	if m.checkTags {
		m.tags = make([]bool, len(s.tagNames))
		for id, tag := range s.tagNames {
			m.tags[id] = f.Tags[tag]
		}
		for code, name := range s.ngslNames {
			m.ngsl[code] = name != "" && f.Tags[name]
		}
	}
	return m
}

func (m *wordMatcher) matches(w wordIndexEntry, tagIDs []uint32) bool {
	if m.minLen > 0 && int(w.wordLen) < m.minLen || m.maxLen > 0 && int(w.wordLen) > m.maxLen {
		return false
	}
	if m.posMask != 0 && w.posMask&m.posMask == 0 || m.checkCEFR && !m.cefrs[w.cefr] ||
		m.diff > 0 && int(w.diff) != m.diff {
		return false
	}
	if !m.checkTags || m.ngsl[w.ngsl] {
		return true
	}
	for _, id := range tagIDs[w.tagStart : w.tagStart+uint32(w.tagCount)] {
		if m.tags[id] {
			return true
		}
	}
	return false
}

func diffTier(w WordEntry) uint8 {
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
