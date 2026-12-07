package usagestats

import (
	"math"
	"slices"
	"time"
)

// Snapshot is an immutable copy of the collector's buckets. It is safe to
// summarize without holding the request-path mutex.
type Snapshot struct {
	hours                map[string]*bucket
	days                 map[string]*dayBucket
	timezone             string
	enabled              bool
	persistence          Persistence
	firstCollectedAt     time.Time
	hourlyCoverageFloor  time.Time
	retentionDays        int
	hourlyRetentionHours int
}

type Summary struct {
	Range                 string      `json:"range" yaml:"range"`
	Timezone              string      `json:"timezone" yaml:"timezone"`
	Granularity           string      `json:"granularity" yaml:"granularity"`
	Start                 time.Time   `json:"start" yaml:"start"`
	End                   time.Time   `json:"end" yaml:"end"`
	TotalRequests         uint64      `json:"total_requests" yaml:"total_requests"`
	PreviousTotalRequests *uint64     `json:"previous_total_requests" yaml:"previous_total_requests"`
	PreviousStart         *time.Time  `json:"previous_start" yaml:"previous_start"`
	PreviousEnd           *time.Time  `json:"previous_end" yaml:"previous_end"`
	Series                []Point     `json:"series" yaml:"series"`
	HourOfDay             [24]uint64  `json:"hour_of_day" yaml:"hour_of_day"`
	ByEndpoint            []NameCount `json:"by_endpoint" yaml:"by_endpoint"`
	ByFormat              []NameCount `json:"by_format" yaml:"by_format"`
	HotFilters            HotFilters  `json:"hot_filters" yaml:"hot_filters"`
	HotWords              []HotWord   `json:"hot_words" yaml:"hot_words"`
}

type Point struct {
	T     string  `json:"t" yaml:"t"`
	Count *uint64 `json:"count" yaml:"count"`
}

type NameCount struct {
	Name  string `json:"name" yaml:"name"`
	Count uint64 `json:"count" yaml:"count"`
}

type HotFilters struct {
	CEFR []NameCount `json:"cefr" yaml:"cefr"`
	Tags []NameCount `json:"tags" yaml:"tags"`
}

type HotWord struct {
	Name  string  `json:"name" yaml:"name"`
	Count uint64  `json:"count" yaml:"count"`
	CEFR  *string `json:"cefr" yaml:"cefr"`
}

func (s Snapshot) Enabled() bool { return s.enabled }

func (s Snapshot) Persistence() Persistence { return s.persistence }

// Since returns day-level effective coverage: the later of the first retained
// collection and the day retention boundary.
func (s Snapshot) Since(now time.Time) *time.Time {
	first, ok := s.firstCollection(now.Location())
	if !ok {
		return nil
	}
	boundary := addLocalDays(dayStart(now), 1-s.retentionDays)
	if first.Before(boundary) {
		first = boundary
	}
	return &first
}

func (s Snapshot) TodayRequests(now time.Time) uint64 {
	b := s.days[now.Format(time.DateOnly)]
	if b == nil {
		return 0
	}
	return bucketTotal(&b.bucket)
}

// Summarize calculates one contract range exclusively from the copied buckets.
// Unknown ranges and disabled snapshots return nil. The empty range selects 7d.
func (s Snapshot) Summarize(rangeName string, now time.Time) *Summary {
	return s.SummarizeWithWordFilter(rangeName, now, nil)
}

// SummarizeWithWordFilter restricts the hot-word ranking to eligible headwords.
// A nil filter leaves the collected words unrestricted.
func (s Snapshot) SummarizeWithWordFilter(rangeName string, now time.Time, eligible func(string) bool) *Summary {
	if !s.enabled {
		return nil
	}
	if rangeName == "" {
		rangeName = "7d"
	}
	w, ok := makeWindow(rangeName, now)
	if !ok {
		return nil
	}
	coverage, covered := s.coverageStart(w.granularity, now)
	out := &Summary{
		Range: rangeName, Timezone: s.timezone, Granularity: w.granularity,
		Start: w.points[0], End: now,
		Series:     make([]Point, 0, len(w.points)),
		ByEndpoint: []NameCount{}, ByFormat: []NameCount{},
		HotFilters: HotFilters{CEFR: []NameCount{}, Tags: []NameCount{}},
		HotWords:   []HotWord{},
	}

	a := newAggregate()
	for _, point := range w.points {
		b, day := s.bucketAt(w.granularity, point)
		bucketEnd := nextHour(point)
		if w.granularity == "day" {
			bucketEnd = addLocalDays(point, 1)
		}
		inCoverage := covered && bucketEnd.After(coverage)
		count := bucketTotal(b)
		var seriesCount *uint64
		if inCoverage {
			seriesCount = ptr(count)
			out.TotalRequests += count
			if b != nil {
				a.add(b)
			}
			if day != nil {
				for h, n := range day.HourOfDay {
					out.HourOfDay[h] += n
				}
			} else if b != nil {
				out.HourOfDay[point.Hour()] += count
			}
		}
		label := point.Format(time.RFC3339)
		if w.granularity == "day" {
			label = point.Format(time.DateOnly)
		}
		out.Series = append(out.Series, Point{T: label, Count: seriesCount})
	}

	previousCoverage, previousCovered := coverage, covered
	if w.granularity == "hour" && !w.previousHourly {
		// Today uses yesterday's date bucket, but keeps hourly coverage rules.
		dayCoverage, dayCovered := s.coverageStart("day", now)
		if dayCoverage.After(previousCoverage) {
			previousCoverage = dayCoverage
		}
		previousCovered = previousCovered && dayCovered
	}
	if previousCovered && !w.previousStart.Before(previousCoverage) {
		out.PreviousTotalRequests = ptr(s.previousTotal(w, now))
		out.PreviousStart, out.PreviousEnd = &w.previousStart, &w.previousEnd
	}
	out.ByEndpoint = sortedCounts(endpoints, a.endpoint[:])
	out.ByFormat = sortedCounts(formats, a.format[:])
	minimum := uint64(5)
	if w.granularity == "hour" {
		minimum = 3
	}
	out.HotFilters.CEFR = sortedThresholdCounts(a.cefr, a.cefrBuckets, minimum)
	out.HotFilters.Tags = sortedThresholdCounts(a.tags, a.tagBuckets, minimum)
	out.HotWords = sortedHotWords(a.words, a.wordBuckets, minimum, eligible)
	return out
}

func ptr[T any](v T) *T { return &v }

func hourStart(t time.Time) time.Time {
	y, m, d := t.Date()
	candidate := t.Add(-time.Duration(t.Minute())*time.Minute - time.Duration(t.Second())*time.Second - time.Duration(t.Nanosecond()))
	zoneStart, _ := t.ZoneBounds()
	if !zoneStart.IsZero() && zoneStart.After(candidate) && !zoneStart.After(t) &&
		zoneStart.Year() == y && zoneStart.Month() == m && zoneStart.Day() == d && zoneStart.Hour() == t.Hour() {
		return zoneStart
	}
	return candidate
}

func hoursBefore(start time.Time, n int) time.Time {
	for range n {
		start = hourStart(start.Add(-time.Nanosecond))
	}
	return start
}

func dayStart(t time.Time) time.Time {
	y, m, d := t.Date()
	start, _ := dayStartForDate(y, m, d, t.Location())
	return start
}

func dayStartForDate(y int, m time.Month, d int, loc *time.Location) (time.Time, bool) {
	best := time.Time{}
	for hour := range 24 {
		candidate := time.Date(y, m, d, hour, 0, 0, 0, loc)
		cy, cm, cd := candidate.Date()
		if cy != y || cm != m || cd != d {
			continue
		}
		zoneStart, _ := candidate.ZoneBounds()
		if !zoneStart.IsZero() {
			zy, zm, zd := zoneStart.Date()
			if zy == y && zm == m && zd == d && zoneStart.Before(candidate) {
				candidate = zoneStart
			}
		}
		if best.IsZero() || candidate.Before(best) {
			best = candidate
		}
	}
	return best, !best.IsZero()
}

func nextHour(start time.Time) time.Time {
	next := start.Add(time.Hour - time.Duration(start.Minute())*time.Minute - time.Duration(start.Second())*time.Second - time.Duration(start.Nanosecond()))
	_, zoneEnd := start.ZoneBounds()
	if !zoneEnd.IsZero() && zoneEnd.After(start) && (!next.After(start) || zoneEnd.Before(next)) {
		return zoneEnd
	}
	return next
}

func addLocalDays(start time.Time, days int) time.Time {
	y, m, d := start.Date()
	civil := time.Date(y, m, d, 12, 0, 0, 0, time.UTC).AddDate(0, 0, days)
	step := 1
	if days < 0 {
		step = -1
	}
	for {
		cy, cm, cd := civil.Date()
		if result, ok := dayStartForDate(cy, cm, cd, start.Location()); ok {
			return result
		}
		civil = civil.AddDate(0, 0, step)
	}
}

type window struct {
	granularity                string
	points                     []time.Time
	previousStart, previousEnd time.Time
	previousCutDay             time.Time // Nonzero when the final calendar day is prorated.
	previousHourly             bool
}

func makeWindow(name string, now time.Time) (window, bool) {
	var granularity string
	var points []time.Time
	switch name {
	case "24h":
		granularity, points = "hour", hourPoints(hourStart(now), 24)
	case "3d":
		granularity, points = "hour", hourPoints(hourStart(now), 72)
	case "today":
		granularity, points = "hour", hourPointsBetween(dayStart(now), hourStart(now))
	case "7d", "14d", "30d", "90d", "180d":
		var n int
		switch name {
		case "7d":
			n = 7
		case "14d":
			n = 14
		case "30d":
			n = 30
		case "90d":
			n = 90
		case "180d":
			n = 180
		}
		granularity, points = "day", dayPoints(dayStart(now), n)
	case "1y":
		granularity, points = "day", dayPoints(dayStart(now), 365)
	case "week":
		start := addLocalDays(dayStart(now), 1-isoWeekday(now.Weekday()))
		granularity, points = "day", dayPointsBetween(start, dayStart(now))
	case "month":
		y, m, _ := now.Date()
		start := localDate(y, m, 1, now.Location())
		granularity, points = "day", dayPointsBetween(start, dayStart(now))
	case "year":
		y, _, _ := now.Date()
		start := localDate(y, 1, 1, now.Location())
		granularity, points = "day", dayPointsBetween(start, dayStart(now))
	default:
		return window{}, false
	}
	w := window{granularity: granularity, points: points}
	switch name {
	case "24h", "3d":
		shift := -time.Duration(len(points)) * time.Hour
		w.previousStart, w.previousEnd = points[0].Add(shift), now.Add(shift)
		w.previousHourly = true
	case "today":
		w.previousStart = addLocalDays(dayStart(now), -1)
		w.previousCutDay = w.previousStart
	case "month":
		y, m, d := now.Date()
		last := time.Date(y, m, 0, 12, 0, 0, 0, time.UTC)
		w.previousStart = localDate(last.Year(), last.Month(), 1, now.Location())
		if d > last.Day() {
			w.previousEnd = points[0]
		} else {
			w.previousCutDay = localDate(last.Year(), last.Month(), d, now.Location())
		}
	case "year":
		y, m, d := now.Date()
		w.previousStart = localDate(y-1, 1, 1, now.Location())
		target := time.Date(y-1, m, d, 12, 0, 0, 0, time.UTC)
		if target.Month() != m { // Feb 29 in a non-leap year: include all of Feb 28.
			w.previousEnd = localDate(y-1, time.March, 1, now.Location())
		} else {
			w.previousCutDay = localDate(y-1, m, d, now.Location())
		}
	default:
		shift := -len(points) // Rolling days shift by the number of calendar days.
		if name == "week" {
			shift = -7
		}
		w.previousStart = addLocalDays(points[0], shift)
		w.previousCutDay = addLocalDays(dayStart(now), shift)
	}
	if !w.previousCutDay.IsZero() {
		w.previousEnd = atLocalTime(w.previousCutDay, now)
	}
	return w, true
}

// localDate advances to the next existing civil date if a timezone skipped
// the entire requested date.
func localDate(y int, m time.Month, d int, loc *time.Location) time.Time {
	civil := time.Date(y, m, d, 12, 0, 0, 0, time.UTC)
	for {
		if start, ok := dayStartForDate(civil.Year(), civil.Month(), civil.Day(), loc); ok {
			return start
		}
		civil = civil.AddDate(0, 0, 1)
	}
}

func wallHourElapsed(t time.Time) time.Duration {
	return time.Duration(t.Minute())*time.Minute + time.Duration(t.Second())*time.Second + time.Duration(t.Nanosecond())
}

// atLocalTime uses the first occurrence of a repeated local time and the first
// instant after a gap when the requested wall time does not exist.
func atLocalTime(day, clockTime time.Time) time.Time {
	offset := time.Duration(clockTime.Hour())*time.Hour + wallHourElapsed(clockTime)
	for point := day; ; {
		if point.Day() != day.Day() {
			return point
		}
		start := time.Duration(point.Hour())*time.Hour + wallHourElapsed(point)
		next := nextHour(point)
		if start >= offset {
			return point
		}
		if elapsed := offset - start; elapsed < next.Sub(point) {
			return point.Add(elapsed)
		}
		point = next
	}
}

func (s Snapshot) previousTotal(w window, now time.Time) uint64 {
	var total uint64
	var partial float64
	if w.previousHourly {
		last := hourStart(w.previousEnd)
		for point := hourStart(w.previousStart); !point.After(last); point = nextHour(point) {
			b, _ := s.bucketAt("hour", point)
			count := bucketTotal(b)
			switch {
			case point.Equal(last):
				partial += float64(count) * float64(now.Sub(hourStart(now))) / float64(time.Hour)
			case point.Before(w.previousStart):
				// A fractional DST change may place the shifted start inside a bucket.
				next := nextHour(point)
				partial += float64(count) * float64(next.Sub(w.previousStart)) / float64(next.Sub(point))
			default:
				total += count
			}
		}
	} else {
		fullDaysEnd := w.previousEnd
		if !w.previousCutDay.IsZero() {
			fullDaysEnd = w.previousCutDay
			if _, day := s.bucketAt("day", w.previousCutDay); day != nil {
				for _, count := range day.HourOfDay[:now.Hour()] {
					total += count
				}
				partial = float64(day.HourOfDay[now.Hour()]) * float64(wallHourElapsed(now)) / float64(time.Hour)
			}
		}
		for point := w.previousStart; point.Before(fullDaysEnd); point = addLocalDays(point, 1) {
			b, _ := s.bucketAt("day", point)
			total += bucketTotal(b)
		}
	}
	return total + uint64(math.Round(partial))
}

func hourPoints(end time.Time, n int) []time.Time {
	start := hoursBefore(end, n-1)
	return hourPointsBetween(start, end)
}

func hourPointsBetween(start, end time.Time) []time.Time {
	points := make([]time.Time, 0, 25)
	for point := start; !point.After(end); point = nextHour(point) {
		points = append(points, point)
	}
	return points
}

func dayPoints(end time.Time, n int) []time.Time {
	points := make([]time.Time, n)
	for i := n - 1; i >= 0; i-- {
		points[i] = end
		end = addLocalDays(end, -1)
	}
	return points
}

func dayPointsBetween(start, end time.Time) []time.Time {
	points := make([]time.Time, 0, 32)
	for point := start; !point.After(end); point = addLocalDays(point, 1) {
		points = append(points, point)
	}
	return points
}

func isoWeekday(day time.Weekday) int {
	if day == time.Sunday {
		return 7
	}
	return int(day)
}

func (s Snapshot) firstCollection(loc *time.Location) (time.Time, bool) {
	if !s.firstCollectedAt.IsZero() {
		return s.firstCollectedAt.In(loc), true
	}
	// Compatibility for schema-v1 files written before first_collected_at was
	// added: their oldest day still carries the first observed hour.
	var first time.Time
	for key, day := range s.days {
		t := day.FirstHour
		if t.IsZero() {
			parsed, err := time.ParseInLocation(time.DateOnly, key, loc)
			if err != nil {
				continue
			}
			t = dayStart(parsed.Add(12 * time.Hour))
		}
		if first.IsZero() || t.Before(first) {
			first = t
		}
	}
	return first, !first.IsZero()
}

func (s Snapshot) coverageStart(granularity string, now time.Time) (time.Time, bool) {
	first, _ := s.firstCollection(now.Location())
	if granularity == "hour" && s.hourlyCoverageFloor.After(first) {
		first = s.hourlyCoverageFloor
	}
	if first.IsZero() {
		return time.Time{}, false
	}
	var boundary time.Time
	if granularity == "hour" {
		boundary = hoursBefore(hourStart(now), s.hourlyRetentionHours-1)
	} else {
		boundary = addLocalDays(dayStart(now), 1-s.retentionDays)
	}
	if first.Before(boundary) {
		first = boundary
	}
	return first, true
}

func (s Snapshot) bucketAt(granularity string, point time.Time) (*bucket, *dayBucket) {
	if granularity == "day" {
		day := s.days[point.Format(time.DateOnly)]
		if day == nil {
			return nil, nil
		}
		return &day.bucket, day
	}
	return s.hours[point.Format(time.RFC3339)], nil
}

func bucketTotal(b *bucket) uint64 {
	if b == nil {
		return 0
	}
	var total uint64
	for _, byFormat := range b.Requests {
		for _, n := range byFormat {
			total += n
		}
	}
	return total
}

type aggregate struct {
	endpoint                [7]uint64
	format                  [8]uint64
	cefr, tags              map[string]uint64
	cefrBuckets, tagBuckets map[string]uint64
	words                   map[string]wordCount
	wordBuckets             map[string]uint64
}

func newAggregate() *aggregate {
	return &aggregate{
		cefr: map[string]uint64{}, tags: map[string]uint64{},
		cefrBuckets: map[string]uint64{}, tagBuckets: map[string]uint64{},
		words: map[string]wordCount{}, wordBuckets: map[string]uint64{},
	}
}

func (a *aggregate) add(b *bucket) {
	for endpoint, byFormat := range b.Requests {
		for format, n := range byFormat {
			a.endpoint[endpoint] += n
			a.format[format] += n
		}
	}
	addMap(a.cefr, a.cefrBuckets, b.RandomCEFR)
	addMap(a.tags, a.tagBuckets, b.RandomTag)
	for name, hit := range b.Words {
		if hit.Count == 0 {
			continue
		}
		total := a.words[name]
		total.Count += hit.Count
		if hit.CEFR != "" {
			total.CEFR = hit.CEFR
		}
		a.words[name] = total
		a.wordBuckets[name]++
	}
}

func addMap(total, buckets, source map[string]uint64) {
	for name, n := range source {
		if n == 0 {
			continue
		}
		total[name] += n
		buckets[name]++
	}
}

func sortedCounts(names []string, counts []uint64) []NameCount {
	items := make([]NameCount, 0, len(names))
	for i, name := range names {
		if counts[i] > 0 {
			items = append(items, NameCount{Name: name, Count: counts[i]})
		}
	}
	sortNameCounts(items)
	return items
}

func sortedThresholdCounts(counts, buckets map[string]uint64, minimum uint64) []NameCount {
	items := make([]NameCount, 0, len(counts))
	for name, count := range counts {
		if count >= minimum && buckets[name] >= 2 {
			items = append(items, NameCount{Name: name, Count: count})
		}
	}
	sortNameCounts(items)
	if len(items) > 10 {
		items = items[:10]
	}
	return items
}

func sortNameCounts(items []NameCount) {
	slices.SortFunc(items, func(a, b NameCount) int {
		if a.Count != b.Count {
			if a.Count > b.Count {
				return -1
			}
			return 1
		}
		if a.Name < b.Name {
			return -1
		}
		if a.Name > b.Name {
			return 1
		}
		return 0
	})
}

func sortedHotWords(words map[string]wordCount, buckets map[string]uint64, minimum uint64, eligible func(string) bool) []HotWord {
	items := make([]HotWord, 0, len(words))
	for name, hit := range words {
		if hit.Count < minimum || buckets[name] < 2 || (eligible != nil && !eligible(name)) {
			continue
		}
		var cefr *string
		if hit.CEFR != "" {
			cefr = ptr(hit.CEFR)
		}
		items = append(items, HotWord{Name: name, Count: hit.Count, CEFR: cefr})
	}
	slices.SortFunc(items, func(a, b HotWord) int {
		if a.Count != b.Count {
			if a.Count > b.Count {
				return -1
			}
			return 1
		}
		if a.Name < b.Name {
			return -1
		}
		if a.Name > b.Name {
			return 1
		}
		return 0
	})
	if len(items) > 10 {
		items = items[:10]
	}
	return items
}
