package usagestats

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

type fixedClock struct{ t time.Time }

func (c *fixedClock) Now() time.Time       { return c.t }
func (c *fixedClock) TimezoneName() string { return c.t.Location().String() }

func TestCollectorBounds(t *testing.T) {
	clk := &fixedClock{time.Date(2026, 12, 6, 0, 0, 0, 0, time.UTC)}
	c := New(Options{Enabled: true, Clock: clk})
	word := WordHit{"cat", "A1"}
	lookup := Event{Endpoint: "dictionary_lookup", Format: "json", Word: &word}
	for range 5 {
		for range 51 {
			c.Record(lookup)
		}
		clk.t = clk.t.Add(time.Hour)
	}
	// 5 hourly overflows, 55 daily overflows. Requests themselves still count.
	if got := c.Metrics().Dropped; got != 60 {
		t.Fatalf("dropped = %d, want 60", got)
	}
	s := c.Snapshot()
	if got := s.TodayRequests(clk.t); got != 255 {
		t.Errorf("today = %d, want 255", got)
	}
	for _, h := range s.hours {
		if h.Words["cat"] != (wordCount{50, "A1"}) {
			t.Errorf("hour cat = %+v", h.Words["cat"])
		}
	}
	if got := s.days["2026-12-06"].Words["cat"].Count; got != 200 {
		t.Errorf("day cat = %d, want 200", got)
	}

	for i := range dayWords + 1 {
		word.Headword = fmt.Sprintf("%03x", i)
		c.Record(lookup)
	}
	hour := c.hours[clk.t.Format(time.RFC3339)]
	if len(hour.Words) != hourWordCountForSize(3) || len(c.today.Words) != dayWords {
		t.Fatalf("distinct words = %d hourly, %d daily", len(hour.Words), len(c.today.Words))
	}
	if got, want := c.Metrics().Dropped, uint64(60+dayWords+1-len(hour.Words)+2); got != want {
		t.Errorf("dropped = %d, want %d", got, want)
	}
}

func hourWordCountForSize(n int) int { return min(hourWords, hourWordBytes/(32+n)) }

func TestCollectorWhitelists(t *testing.T) {
	c := New(Options{Enabled: true, Clock: &fixedClock{time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)}})
	c.Record(Event{Endpoint: "daily", Format: "raw"})
	c.Record(Event{Endpoint: "unknown", Format: "json"})
	c.Record(Event{Endpoint: "daily", Format: "json", CEFR: []string{"B1"}, Tags: []string{"cet4"}})
	c.Record(Event{Endpoint: "random_words", Format: "yaml", CEFR: []string{"B1", "B1", "invalid"}, Tags: []string{"cet4", "cet4", "unknown"}})
	for _, h := range c.Snapshot().hours {
		if len(h.RandomCEFR) != 1 || h.RandomCEFR["B1"] != 1 || len(h.RandomTag) != 1 || h.RandomTag["cet4"] != 1 {
			t.Fatalf("filters: %+v, %+v", h.RandomCEFR, h.RandomTag)
		}
	}
	if got := c.Metrics().Dropped; got != 8 {
		t.Errorf("dropped = %d, want 8", got)
	}
}

func TestCollectorByteBudget(t *testing.T) {
	c := New(Options{Enabled: true, Clock: &fixedClock{time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)}})
	word := WordHit{CEFR: "B1"}
	const n = 100
	for i := range n {
		word.Headword = fmt.Sprintf("%03d", i) + strings.Repeat("<", 125)
		c.Record(Event{Endpoint: "dictionary_lookup", Format: "json", Word: &word})
	}
	size := wordSize(word.Headword)
	if got := len(c.active.Words); got != hourWordBytes/size {
		t.Fatalf("hourly distinct words = %d, want %d", got, hourWordBytes/size)
	}
	if got := len(c.today.Words); got != dayWordBytes/size {
		t.Fatalf("daily distinct words = %d, want %d", got, dayWordBytes/size)
	}
	if got, want := c.Metrics().Dropped, uint64(2*n-hourWordBytes/size-dayWordBytes/size); got != want {
		t.Errorf("dropped = %d, want %d", got, want)
	}
}

func TestDisabledCollector(t *testing.T) {
	c := New(Options{DataFile: "/nonexistent/ignored/stats.json"})
	c.Record(Event{Endpoint: "daily", Format: "json"})
	s := c.Snapshot()
	if c.Enabled() || s.Summarize("7d", time.Now()) != nil || c.Metrics() != (Metrics{}) || c.Persistence() != PersistenceFile {
		t.Fatal("disabled collector did work")
	}
}

func TestNilCollector(t *testing.T) {
	var c *Collector
	c.Record(Event{Endpoint: "daily", Format: "json"})
	c.RunFlusher(t.Context())
	if err := c.Flush(t.Context()); err != nil {
		t.Fatalf("nil Flush() = %v, want nil", err)
	}
	if c.Enabled() || c.Metrics() != (Metrics{}) || c.Persistence() != PersistenceMemory {
		t.Fatalf("nil collector state: enabled=%v metrics=%+v persistence=%s", c.Enabled(), c.Metrics(), c.Persistence())
	}
	for name, snapshot := range map[string]Snapshot{"Snapshot": c.Snapshot(), "SnapshotAt": c.SnapshotAt(time.Now())} {
		if snapshot.Enabled() || snapshot.Persistence() != PersistenceMemory || snapshot.Summarize("7d", time.Now()) != nil {
			t.Errorf("nil collector %s did not produce a disabled memory-mode snapshot", name)
		}
	}
}
