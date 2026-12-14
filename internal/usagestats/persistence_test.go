package usagestats

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

func TestPersistenceRoundTripAndPruning(t *testing.T) {
	clk := &fixedClock{time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)}
	opts := Options{Enabled: true, Clock: clk, DataFile: filepath.Join(t.TempDir(), "stats.json"), RetentionDays: 2, HourlyRetentionHours: 2}
	c := New(opts)
	record := func() { c.Record(Event{Endpoint: "dictionary_lookup", Format: "json", Word: &WordHit{"cat", "A1"}}) }
	record()
	clk.t = clk.t.AddDate(0, 0, 1)
	record()
	if err := c.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	timezone := time.FixedZone("OtherUTC", 0)
	newClk := &fixedClock{clk.t.In(timezone)}
	opts.Clock = newClk
	loaded := New(opts)
	window := loaded.Snapshot().Summarize("7d", newClk.t)
	if window.TotalRequests != 2 || len(loaded.hours) != 1 || len(loaded.days) != 2 || loaded.Persistence() != PersistenceFile {
		t.Fatalf("restore: window total %d, persistence %s, %d hours, %d days", window.TotalRequests, loaded.Persistence(), len(loaded.hours), len(loaded.days))
	}
	if loaded.days["2026-12-06"].Words["cat"] != (wordCount{Count: 1, CEFR: "A1"}) {
		t.Fatal("day words were not preserved")
	}
	newClk.t = newClk.t.AddDate(0, 0, 1)
	if err := loaded.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(opts.DataFile)
	if err != nil {
		t.Fatal(err)
	}
	var disk diskState
	if err := json.Unmarshal(raw, &disk); err != nil {
		t.Fatal(err)
	}
	if len(disk.Hours) != 0 || len(disk.Days) != 1 {
		t.Fatalf("pruned on disk: %d hours, %d days", len(disk.Hours), len(disk.Days))
	}
}

func TestPersistenceSaveReplacesFileMode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stats.json")
	if err := os.WriteFile(path, []byte(`{"schema_version":1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	c := New(Options{Enabled: true, Clock: realClock{}, DataFile: path})
	c.Record(Event{Endpoint: "daily", Format: "json"})
	if err := c.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Errorf("stats file mode = %04o, want 0600", got)
	}
}

func TestPersistenceCoverageAfterAllBucketsExpire(t *testing.T) {
	clk := &fixedClock{time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)}
	opts := Options{Enabled: true, Clock: clk, DataFile: filepath.Join(t.TempDir(), "stats.json"), RetentionDays: 2, HourlyRetentionHours: 2}
	c := New(opts)
	c.Record(Event{Endpoint: "daily", Format: "json"})
	clk.t = clk.t.AddDate(0, 0, 7)
	if err := c.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	loaded := New(opts).Snapshot()
	if len(loaded.hours) != 0 || len(loaded.days) != 0 {
		t.Fatal("expired buckets survived")
	}
	want := clk.t.AddDate(0, 0, -1).Truncate(24 * time.Hour)
	if got := loaded.Since(clk.t); got == nil || !got.Equal(want) {
		t.Fatalf("since = %v, want %v", got, want)
	}
	series := loaded.Summarize("7d", clk.t).Series
	if series[4].Count != nil || series[5].Count == nil || *series[5].Count != 0 || series[6].Count == nil || *series[6].Count != 0 {
		t.Fatalf("expired days should be null and covered days should be zero: %+v", series)
	}
}

func TestPersistenceQuarantinesInvalidFiles(t *testing.T) {
	for _, tc := range []struct{ name, text string }{
		{"corrupt", "{"},
		{"missing schema", "{}"},
		{"zero schema", `{"schema_version":0}`},
		{"older schema", `{"schema_version":-1}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "stats.json")
			if err := os.WriteFile(path, []byte(tc.text), 0o600); err != nil {
				t.Fatal(err)
			}
			clk := &fixedClock{time.Date(2026, 12, 6, 9, 0, 0, 0, time.FixedZone("west", -8*3600))}
			c := New(Options{Enabled: true, Clock: clk, DataFile: path})
			if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("invalid file remains in place: %v", err)
			}
			raw, err := os.ReadFile(path + ".corrupt-20261206T170000.000000000Z")
			if err != nil || string(raw) != tc.text || c.Metrics().LoadFailures != 1 || len(c.days) != 0 {
				t.Fatalf("quarantine: file %q, metrics %+v, error %v", raw, c.Metrics(), err)
			}
		})
	}
}

func TestPersistenceNewerSchemaPreservesFile(t *testing.T) {
	for _, tc := range []struct{ name, hours string }{
		{"compatible fields", "{}"},
		{"changed fields", "[]"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "stats.json")
			contents := fmt.Sprintf(`{"hours":%s,"schema_version":%d}`, tc.hours, schemaVersion+1)
			if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
				t.Fatal(err)
			}
			c := New(Options{Enabled: true, Clock: realClock{}, DataFile: path})
			if c.Persistence() != PersistenceDegraded || c.Metrics().LoadFailures != 1 {
				t.Errorf("load failure: persistence %s, metrics %+v", c.Persistence(), c.Metrics())
			}
			c.Record(Event{Endpoint: "daily", Format: "json"})
			if err := c.Flush(t.Context()); err == nil {
				t.Error("flush should refuse to replace a newer stats file")
			}
			raw, err := os.ReadFile(path)
			if err != nil || string(raw) != contents {
				t.Fatalf("newer file changed: file %q, error %v", raw, err)
			}
		})
	}
}

func TestPersistenceDegradedRecovery(t *testing.T) {
	// No parent directory: make the destination unwritable even when tests run as root.
	dir := filepath.Join(t.TempDir(), "missing")
	path := filepath.Join(dir, "stats.json")
	clk := &fixedClock{time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)}
	c := New(Options{Enabled: true, Clock: clk, DataFile: path})
	c.Record(Event{Endpoint: "daily", Format: "json"})
	if err := c.Flush(t.Context()); err == nil || c.Persistence() != PersistenceDegraded || c.Metrics().SaveFailures != 1 {
		t.Fatalf("degrade: %v, persistence %s, metrics %+v", err, c.Persistence(), c.Metrics())
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := c.Flush(t.Context()); err != nil || c.Persistence() != PersistenceFile {
		t.Fatalf("recover: %v, persistence %s", err, c.Persistence())
	}
	if got := New(c.opts).Snapshot().TodayRequests(clk.Now()); got != 1 {
		t.Errorf("recovered today = %d", got)
	}
}

func TestPersistenceIdleRecovery(t *testing.T) {
	t.Run("read failure after file moved aside", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "stats.json")
		if err := os.Mkdir(path, 0o700); err != nil {
			t.Fatal(err)
		}
		c := New(Options{Enabled: true, Clock: realClock{}, DataFile: path})
		if err := os.Rename(path, filepath.Join(dir, "saved")); err != nil {
			t.Fatal(err)
		}
		if err := c.Flush(t.Context()); err != nil || c.Persistence() != PersistenceFile {
			t.Fatalf("idle recovery: error=%v persistence=%s", err, c.Persistence())
		}
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("recovered file: %v", err)
		}
	})

	t.Run("pending quarantine", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "stats.json")
		if err := os.WriteFile(path, []byte("invalid"), 0o600); err != nil {
			t.Fatal(err)
		}
		clk := &fixedClock{time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)}
		c := New(Options{Enabled: true, Clock: clk})
		c.opts.DataFile = path
		c.quarantinePending = true
		c.persistence.Store(PersistenceDegraded)
		if err := c.Flush(t.Context()); err != nil || c.Persistence() != PersistenceFile {
			t.Fatalf("idle quarantine recovery: error=%v persistence=%s", err, c.Persistence())
		}
		if _, err := os.Stat(path + ".corrupt-20261206T090000.000000000Z"); err != nil {
			t.Fatalf("quarantined file: %v", err)
		}
		c.writeFile = func(string, []byte) error {
			t.Error("healthy idle flush tried to rewrite the file")
			return nil
		}
		if err := c.Flush(t.Context()); err != nil {
			t.Fatal(err)
		}
	})
}

type realClock struct{}

func (realClock) Now() time.Time       { return time.Now().UTC() }
func (realClock) TimezoneName() string { return "UTC" }

func TestFlusherTimingAndShutdown(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stats.json")
	synctest.Test(t, func(t *testing.T) {
		c := New(Options{Enabled: true, Clock: realClock{}, DataFile: path, FlushInterval: time.Minute})
		var mu sync.Mutex
		var calls int
		c.writeFile = func(_ string, _ []byte) error {
			mu.Lock()
			defer mu.Unlock()
			calls++
			if calls == 1 {
				return errors.New("transient save error")
			}
			return nil
		}
		expectCalls := func(want int) {
			t.Helper()
			synctest.Wait()
			mu.Lock()
			defer mu.Unlock()
			if calls != want {
				t.Fatalf("save attempts = %d, want %d", calls, want)
			}
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		done := make(chan struct{})
		go func() {
			defer close(done)
			c.RunFlusher(ctx)
		}()
		expectCalls(0)
		time.Sleep(time.Minute)
		expectCalls(0) // clean snapshots never create/replace a file
		c.Record(Event{Endpoint: "daily", Format: "json"})
		time.Sleep(59 * time.Second)
		expectCalls(0)
		time.Sleep(time.Second)
		expectCalls(1)
		time.Sleep(time.Minute)
		expectCalls(1) // doubled delay
		time.Sleep(time.Minute)
		expectCalls(2)
		time.Sleep(time.Minute)
		expectCalls(2)
		cancel()
		<-done
		c.Record(Event{Endpoint: "daily", Format: "json"})
		if err := c.Flush(t.Context()); err != nil {
			t.Fatal(err)
		}
		expectCalls(3)
	})
}

func TestFlushKeepsChangesMadeDuringWriteDirty(t *testing.T) {
	c := New(Options{Enabled: true, Clock: realClock{}, DataFile: filepath.Join(t.TempDir(), "stats.json")})
	e := Event{Endpoint: "daily", Format: "json"}
	var writes int
	c.writeFile = func(_ string, _ []byte) error {
		writes++
		if writes == 1 {
			c.Record(e)
		}
		return nil
	}
	c.Record(e)
	for range 3 {
		if err := c.Flush(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if writes != 2 {
		t.Fatalf("writes = %d, want 2", writes)
	}
}

func fullDiskState(hoursCap, daysCap, hourBudget, dayBudget int) diskState {
	now := time.Date(2026, 12, 6, 23, 0, 0, 0, time.UTC)
	firstCollectedAt := now.AddDate(0, 0, -399)
	state := diskState{SchemaVersion: schemaVersion, Timezone: "UTC", SavedAt: now, FirstCollectedAt: &firstCollectedAt, Hours: make(map[string]*bucket), Days: make(map[string]*dayBucket)}
	fill := func(capacity, budget, id int, hits uint64) bucket {
		b := bucket{Words: make(map[string]wordCount, capacity), RandomCEFR: make(map[string]uint64), RandomTag: make(map[string]uint64)}
		for i := range b.Requests {
			for j := range b.Requests[i] {
				b.Requests[i][j] = math.MaxUint64
			}
		}
		for _, name := range levels {
			b.RandomCEFR[name] = math.MaxUint64
		}
		for _, name := range tags {
			b.RandomTag[name] = math.MaxUint64
		}
		for i := range capacity {
			prefix := fmt.Sprintf("%03x%03x", id, i)
			word := prefix + strings.Repeat("a", 12-len(prefix))
			// At both the entry cap and byte budget, distribute available
			// bytes across all words. Without a budget, use ordinary 12-byte headwords to show
			// the original caps exceed the limit even without long keys.
			if budget > 0 {
				suffix := (budget/capacity - wordSize(prefix)) / 6
				word = prefix + strings.Repeat("<", suffix)
				remaining := budget/capacity - wordSize(word)
				word += strings.Repeat("a", remaining)
			}
			b.Words[word] = wordCount{Count: hits, CEFR: "C2"}
		}
		return b
	}
	for i := range 168 {
		h := fill(hoursCap, hourBudget, i, hourWordHits)
		state.Hours[now.Add(-time.Duration(i)*time.Hour).Format(time.RFC3339)] = &h
	}
	for i := range 400 {
		d := dayBucket{bucket: fill(daysCap, dayBudget, i, dayWordHits), FirstHour: dayStart(now.AddDate(0, 0, -i))}
		for j := range d.HourOfDay {
			d.HourOfDay[j] = math.MaxUint64
		}
		state.Days[d.FirstHour.Format(time.DateOnly)] = &d
	}
	return state
}

func BenchmarkMarshalFullCaps(b *testing.B) {
	state := fullDiskState(hourWords, dayWords, hourWordBytes, dayWordBytes)
	var size int
	b.ResetTimer()
	for range b.N {
		raw, err := json.Marshal(state)
		if err != nil {
			b.Fatal(err)
		}
		size = len(raw)
	}
	b.ReportMetric(float64(size), "bytes/file")
}

func BenchmarkMarshalOriginalCaps(b *testing.B) {
	state := fullDiskState(300, 2000, 0, 0)
	b.ResetTimer()
	for range b.N {
		raw, err := json.Marshal(state)
		if err != nil {
			b.Fatal(err)
		}
		b.ReportMetric(float64(len(raw)), "bytes/file")
	}
}

func TestPersistenceHourContinuesAfterTimezoneChange(t *testing.T) {
	clk := &fixedClock{time.Date(2026, 12, 6, 9, 30, 0, 0, mustLocation(t, "Asia/Shanghai"))}
	opts := Options{Enabled: true, Clock: clk, DataFile: filepath.Join(t.TempDir(), "stats.json")}
	c := New(opts)
	e := Event{Endpoint: "daily", Format: "json"}
	c.Record(e)
	if err := c.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	opts.Clock = &fixedClock{clk.t.In(mustLocation(t, "America/Los_Angeles"))}
	loaded := New(opts)
	loaded.Record(e)
	s := loaded.Snapshot().Summarize("24h", opts.Clock.Now())
	if len(loaded.hours) != 1 || s.TotalRequests != 2 {
		t.Fatalf("hour split after timezone change: %d buckets, %d requests", len(loaded.hours), s.TotalRequests)
	}
}

func TestPersistenceUnalignedTimezoneChangeResetsHourlyCoverage(t *testing.T) {
	now := time.Date(2026, 12, 6, 9, 45, 0, 0, time.UTC)
	// Begin collecting before the previous 24h window so it would otherwise
	// have a comparable total.
	clk := &fixedClock{now.Add(-48 * time.Hour)}
	opts := Options{Enabled: true, Clock: clk, DataFile: filepath.Join(t.TempDir(), "stats.json")}
	c := New(opts)
	e := Event{Endpoint: "daily", Format: "json"}
	c.Record(e)
	clk.t = now.Add(-time.Hour)
	c.Record(e)
	clk.t = now
	c.Record(e)
	if err := c.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}

	clk.t = clk.t.In(mustLocation(t, "Asia/Kolkata"))
	loaded := New(opts)
	if got := len(loaded.hours); got != 0 {
		t.Errorf("retained %d unaligned hour buckets, want 0", got)
	}
	s := loaded.Snapshot()
	hourly := s.Summarize("24h", clk.t)
	if hourly.TotalRequests != 0 || hourly.PreviousTotalRequests != nil {
		t.Errorf("24h total = %d, want 0; previous total = %v, want nil", hourly.TotalRequests, hourly.PreviousTotalRequests)
	}
	for _, point := range hourly.Series[:23] {
		if point.Count != nil {
			t.Errorf("point %s = %d, want null before current hour", point.T, *point.Count)
		}
	}
	if got := hourly.Series[23].Count; got == nil || *got != 0 {
		t.Errorf("current hour = %v, want 0", got)
	}
	if got := s.Summarize("7d", clk.t).TotalRequests; got != 3 {
		t.Errorf("7d total = %d, want 3", got)
	}
	// Save the new coverage boundary even if no requests arrive after load.
	if err := loaded.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	clk.t = nextHour(hourStart(clk.t))
	restarted := New(opts)
	restarted.Record(e)
	s = restarted.Snapshot()
	hourly = s.Summarize("24h", clk.t)
	if got := hourly.Series[22].Count; got == nil || *got != 0 {
		t.Errorf("hour at persisted coverage boundary = %v, want 0", got)
	}
	if got := hourly.Series[21].Count; got != nil {
		t.Errorf("hour before persisted coverage boundary = %d, want null", *got)
	}
	if got := hourly.TotalRequests; got != 1 {
		t.Errorf("24h total after restart = %d, want 1", got)
	}
	if got := s.Summarize("7d", clk.t).TotalRequests; got != 4 {
		t.Errorf("7d total after restart = %d, want 4", got)
	}
}

func TestPersistenceExpiredHoursSkippedBeforeTimezoneAlignment(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "stats.json")
	now := time.Date(2026, 12, 6, 9, 45, 0, 0, mustLocation(t, "Asia/Kolkata"))
	first := now.UTC().AddDate(0, 0, -30).Truncate(time.Hour)
	state := diskState{
		SchemaVersion:    schemaVersion,
		Timezone:         "UTC",
		SavedAt:          now.AddDate(0, 0, -30),
		FirstCollectedAt: &first,
		Hours:            make(map[string]*bucket),
		Days:             make(map[string]*dayBucket),
	}
	for i := range 168 {
		key := now.UTC().AddDate(0, 0, -30).Add(-time.Duration(i) * time.Hour).Truncate(time.Hour).Format(time.RFC3339)
		state.Hours[key] = &bucket{}
	}
	raw, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	c := New(Options{Enabled: true, Clock: &fixedClock{now}, DataFile: path, HourlyRetentionHours: 168})
	if len(c.hours) != 0 || !c.hourlyCoverageFloor.IsZero() {
		t.Fatalf("expired hours changed coverage: hours=%d floor=%v", len(c.hours), c.hourlyCoverageFloor)
	}
	s := c.Snapshot().Summarize("3d", now)
	for _, point := range s.Series {
		if point.Count == nil || *point.Count != 0 {
			t.Fatalf("hour %s should be covered with zero requests, got %v", point.T, point.Count)
		}
	}
	if s.PreviousTotalRequests == nil || *s.PreviousTotalRequests != 0 {
		t.Fatalf("previous hours should also be covered with zero requests, got %v", s.PreviousTotalRequests)
	}
}

func TestPersistenceReadFailurePreservesPath(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "stats.json")
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	c := New(Options{Enabled: true, Clock: realClock{}, DataFile: path})
	if c.Persistence() != PersistenceDegraded || c.Metrics().LoadFailures != 1 {
		t.Fatalf("load failure: persistence %s, metrics %+v", c.Persistence(), c.Metrics())
	}
	c.Record(Event{Endpoint: "daily", Format: "json"})
	if err := c.Flush(t.Context()); err == nil {
		t.Fatal("overwrote unreadable stats path")
	}
	if err := os.Rename(path, filepath.Join(dir, "saved")); err != nil {
		t.Fatal(err)
	}
	if err := c.Flush(t.Context()); err != nil || c.Persistence() != PersistenceFile {
		t.Fatalf("after moving previous file: %v, %v", err, c.Persistence())
	}
}
