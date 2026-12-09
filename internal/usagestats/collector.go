// Package usagestats aggregates public API usage without storing request identifiers.
package usagestats

import (
	"log/slog"
	"maps"
	"slices"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// Word budgets limit JSON size even with long, heavily escaped headwords.
const (
	hourWords     = 200
	dayWords      = 800
	hourWordBytes = 8 << 10
	dayWordBytes  = 36 << 10
	hourWordHits  = 50
	dayWordHits   = 200
)

// These two orders are part of the schema-v1 requests matrix.
var endpoints = []string{"daily", "daily_history", "daily_calendar", "random_words", "random_quotes", "dictionary_search", "dictionary_lookup"}
var formats = []string{"json", "text", "csv", "xml", "yaml", "markdown", "svg", "js"}
var levels = []string{"A1", "A2", "B1", "B2", "C1", "C2"}

// Exam tags from the corpus publisher and NGSL tiers from the sampler/schema.
var tags = []string{"zk", "gk", "cet4", "cet6", "ky", "kaoyan", "ielts", "toefl", "gre", "ngsl", "ngsl_spoken", "nawl", "tsl", "bsl"}

type Clock interface {
	Now() time.Time
	TimezoneName() string
}

type Options struct {
	Enabled bool
	Clock   Clock
	// DataFile must be private to this instance. Empty means memory-only.
	DataFile             string
	FlushInterval        time.Duration
	RetentionDays        int
	HourlyRetentionHours int
}

type Event struct {
	Endpoint   string
	Format     string
	CEFR, Tags []string
	Word       *WordHit
}

type WordHit struct {
	Headword, CEFR string
}

type Metrics struct {
	SaveFailures, LoadFailures uint64
	// Dropped counts rejected bucket increments, not rejected requests.
	Dropped uint64
}

type Persistence string

const (
	PersistenceMemory   Persistence = "memory"
	PersistenceFile     Persistence = "file"
	PersistenceDegraded Persistence = "degraded"
)

type wordCount struct {
	Count uint64 `json:"count"`
	CEFR  string `json:"cefr,omitempty"`
	// The admission score only guides replacement; it is never reported
	// or persisted as observed hits.
	errorCount uint64
	admittedAt uint64
}

type bucket struct {
	Requests   [7][8]uint64         `json:"requests"`
	RandomCEFR map[string]uint64    `json:"random_cefr,omitempty"`
	RandomTag  map[string]uint64    `json:"random_tag,omitempty"`
	Words      map[string]wordCount `json:"words,omitempty"`
	wordBytes  int
	admissions uint64
}

type dayBucket struct {
	bucket
	FirstHour time.Time  `json:"first_hour"`
	HourOfDay [24]uint64 `json:"hour_of_day"`
}

type Collector struct {
	opts     Options
	timezone string

	mu                  sync.Mutex
	hours               map[string]*bucket
	days                map[string]*dayBucket
	activeHour          time.Time
	active              *bucket
	today               *dayBucket
	revision, saved     uint64
	firstCollectedAt    time.Time
	hourlyCoverageFloor time.Time

	flushGate                           chan struct{}
	persistence                         atomic.Value // Persistence
	saveFailures, loadFailures, dropped atomic.Uint64
	quarantinePending, readFailed       bool // serialized by flushGate
	writeFile                           func(string, []byte) error
}

// New restores retained aggregates if file persistence is enabled.
// An enabled collector requires the same Clock used by the API.
func New(opts Options) *Collector {
	if opts.FlushInterval <= 0 {
		opts.FlushInterval = 5 * time.Minute
	}
	if opts.RetentionDays <= 0 {
		opts.RetentionDays = 400
	}
	if opts.HourlyRetentionHours <= 0 {
		opts.HourlyRetentionHours = 168
	}
	c := &Collector{
		opts:      opts,
		hours:     make(map[string]*bucket),
		days:      make(map[string]*dayBucket),
		flushGate: make(chan struct{}, 1),
		writeFile: atomicWrite,
	}
	if opts.Clock != nil {
		c.timezone = opts.Clock.TimezoneName()
	}
	c.persistence.Store(PersistenceMemory)
	if opts.DataFile != "" {
		c.persistence.Store(PersistenceFile)
		if c.Enabled() {
			c.load()
		}
	}
	return c
}

func (c *Collector) Enabled() bool { return c != nil && c.opts.Enabled }

func (c *Collector) Metrics() Metrics {
	if c == nil {
		return Metrics{}
	}
	return Metrics{SaveFailures: c.saveFailures.Load(), LoadFailures: c.loadFailures.Load(), Dropped: c.dropped.Load()}
}

func (c *Collector) Persistence() Persistence {
	if c == nil {
		return PersistenceMemory
	}
	return c.persistence.Load().(Persistence)
}

func (c *Collector) Record(e Event) {
	if !c.Enabled() {
		return
	}
	endpoint, format := slices.Index(endpoints, e.Endpoint), slices.Index(formats, e.Format)
	if endpoint < 0 || format < 0 {
		c.dropped.Add(2)
		return
	}
	var cefrMask, tagMask uint32
	var dropped uint64
	if e.Endpoint == "random_words" {
		cefrMask, dropped = filterMask(e.CEFR, levels)
		m, n := filterMask(e.Tags, tags)
		tagMask, dropped = m, dropped+n
	}

	now := c.opts.Clock.Now()
	hour := hourStart(now)
	c.mu.Lock()
	if c.active == nil || !hour.Equal(c.activeHour) {
		c.prune(now)
		hourKey, dayKey := hour.Format(time.RFC3339), now.Format(time.DateOnly)
		c.activeHour, c.active, c.today = hour, c.hours[hourKey], c.days[dayKey]
		if c.active == nil {
			c.active = &bucket{}
			c.hours[hourKey] = c.active
		}
		if c.today == nil {
			c.today = &dayBucket{FirstHour: hour}
			c.days[dayKey] = c.today
		} else if hour.Before(c.today.FirstHour) {
			c.today.FirstHour = hour
		}
	}
	if c.firstCollectedAt.IsZero() || hour.Before(c.firstCollectedAt) {
		c.firstCollectedAt = hour
	}
	c.today.HourOfDay[now.Hour()]++
	dropped += c.active.record(e, endpoint, format, cefrMask, tagMask, hourWords, hourWordBytes, hourWordHits)
	dropped += c.today.record(e, endpoint, format, cefrMask, tagMask, dayWords, dayWordBytes, dayWordHits)
	c.revision++
	c.mu.Unlock()
	if dropped != 0 {
		c.dropped.Add(dropped)
	}
}

func filterMask(values, allowed []string) (mask uint32, dropped uint64) {
	for _, value := range values {
		if i := slices.Index(allowed, value); i >= 0 {
			mask |= 1 << i
		} else {
			dropped += 2 // one increment per bucket
		}
	}
	return mask, dropped
}

func addFilters(dest *map[string]uint64, names []string, mask uint32) {
	// Filter values come from fixed whitelists and are only ranked, so they
	// don't need a per-value hit cap.
	if mask == 0 {
		return
	}
	if *dest == nil {
		*dest = make(map[string]uint64)
	}
	for i, name := range names {
		if mask&(1<<i) != 0 {
			(*dest)[name]++
		}
	}
}

func (b *bucket) record(e Event, endpoint, format int, cefrMask, tagMask uint32, maxWords, maxWordBytes int, maxHits uint64) uint64 {
	b.Requests[endpoint][format]++
	addFilters(&b.RandomCEFR, levels, cefrMask)
	addFilters(&b.RandomTag, tags, tagMask)
	if e.Endpoint != "dictionary_lookup" || e.Word == nil {
		return 0
	}
	word := e.Word.Headword
	// Match words.word: valid UTF-8, at most 128 characters.
	if word == "" || len(word) > 128*utf8.UTFMax || !utf8.ValidString(word) || utf8.RuneCountInString(word) > 128 {
		return 1
	}
	hit, exists := b.Words[word]
	if hit.Count >= maxHits {
		return 1
	}
	if !exists {
		size := wordSize(word)
		if size > maxWordBytes {
			return 1
		}
		for len(b.Words) >= maxWords || size > maxWordBytes-b.wordBytes {
			hit.errorCount = b.evictWord()
		}
		b.admissions++
		hit.admittedAt = b.admissions
		b.wordBytes += size
		if b.Words == nil {
			b.Words = make(map[string]wordCount)
		}
	}
	hit.Count++
	if i := slices.Index(levels, e.Word.CEFR); i >= 0 {
		hit.CEFR = levels[i]
	}
	b.Words[word] = hit
	return 0
}

// evictWord removes the lowest Space-Saving score, oldest first on ties.
// A replacement inherits that score as uncertainty and starts with one
// observed hit. When bytes require several evictions, the last score is
// the highest among the evicted entries.
func (b *bucket) evictWord() uint64 {
	var victim string
	var score, admitted uint64
	for word, hit := range b.Words {
		priority := hit.Count + hit.errorCount
		if victim == "" || priority < score ||
			priority == score && (hit.admittedAt < admitted || hit.admittedAt == admitted && word < victim) {
			victim, score, admitted = word, priority, hit.admittedAt
		}
	}
	delete(b.Words, victim)
	b.wordBytes -= wordSize(victim)
	return score
}

// wordSize bounds the JSON bytes for an entry, including a three-digit count,
// CEFR, delimiters and encoding/json's escaping of its key.
func wordSize(word string) int {
	size := 32 + len(word)
	for _, r := range word {
		switch {
		case r < 0x20 || r == '<' || r == '>' || r == '&':
			size += 5
		case r == '\u2028' || r == '\u2029':
			size += 3
		case r == '"' || r == '\\':
			size++
		}
	}
	return size
}

func (b *bucket) restoreWordBytes() {
	for word := range b.Words {
		b.wordBytes += wordSize(word)
	}
}

func (b bucket) clone() bucket {
	b.RandomCEFR = maps.Clone(b.RandomCEFR)
	b.RandomTag = maps.Clone(b.RandomTag)
	b.Words = maps.Clone(b.Words)
	return b
}

func (c *Collector) prune(now time.Time) {
	hourCut := hoursBefore(hourStart(now), c.opts.HourlyRetentionHours-1)
	dayCut := addLocalDays(dayStart(now), 1-c.opts.RetentionDays).Format(time.DateOnly)
	for k, b := range c.hours {
		t, err := time.Parse(time.RFC3339, k)
		if err != nil || t.Before(hourCut) {
			if c.active == b {
				c.active = nil
			}
			delete(c.hours, k)
			c.revision++
		}
	}
	for k := range c.days {
		if k < dayCut {
			delete(c.days, k)
			c.revision++
		}
	}
}

func (c *Collector) logSaveError(err error) {
	c.persistence.Store(PersistenceDegraded)
	c.saveFailures.Add(1)
	slog.Warn("Usage statistics save failed", "path", c.opts.DataFile, "error", err)
}
