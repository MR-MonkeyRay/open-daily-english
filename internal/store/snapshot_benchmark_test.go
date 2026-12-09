package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"io"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

const (
	largeWordCount = 770_000
	coreWordCount  = 20_000
)

func BenchmarkLargeSnapshot(b *testing.B) {
	db := sql.OpenDB(largeSnapshotConn{})
	b.Cleanup(func() {
		if err := db.Close(); err != nil {
			b.Error(err)
		}
	})

	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	snap, err := (&MySQL{db: db}).LoadSnapshot(b.Context())
	if err != nil {
		b.Fatal(err)
	}
	if len(snap.AllWordIDs) != largeWordCount || len(snap.DailyWordIDs) != coreWordCount {
		b.Fatalf("pool sizes = (%d, %d), want (%d, %d)", len(snap.AllWordIDs), len(snap.DailyWordIDs), largeWordCount, coreWordCount)
	}
	runtime.GC()
	runtime.ReadMemStats(&after)
	retained := float64(after.HeapAlloc) - float64(before.HeapAlloc)

	for _, tc := range []struct {
		name      string
		coreOnly  bool
		unseeded  bool
		broad     bool
		useFilter bool
	}{
		{name: "unfiltered_core", coreOnly: true},
		{name: "filtered_core", coreOnly: true, useFilter: true},
		{name: "filtered_all", useFilter: true},
		{name: "filtered_all_unseeded", useFilter: true, unseeded: true},
		{name: "filtered_all_unseeded_broad", unseeded: true, broad: true},
	} {
		b.Run(tc.name, func(b *testing.B) {
			filter := sampler.WordFilter{Count: 10, Seed: "large-snapshot", CoreOnly: tc.coreOnly}
			if tc.unseeded {
				filter.Seed = ""
			}
			if tc.useFilter {
				filter.CEFRs = map[string]bool{"B1": true, "B2": true}
				filter.Tags = map[string]bool{"ngsl": true, "ielts": true, "nawl": true, "ngsl_spoken": true}
				filter.POSMask = lexicon.POSBit("n") | lexicon.POSBit("v")
				filter.MinLen, filter.MaxLen = 4, 14
			}
			if tc.broad {
				filter.MinLen = 4
			}
			b.ReportAllocs()
			for b.Loop() {
				if n := len(snap.SampleWords(filter)); n != filter.Count {
					b.Fatalf("sample count = %d, want %d", n, filter.Count)
				}
			}
			b.ReportMetric(retained, "retained-B")
		})
	}
}

// largeSnapshotConn streams synthetic rows through database/sql without requiring MySQL.
type largeSnapshotConn struct{ editionErrorConn }

func (largeSnapshotConn) Connect(context.Context) (driver.Conn, error) {
	return &largeSnapshotConn{}, nil
}
func (c largeSnapshotConn) Driver() driver.Driver            { return c }
func (c largeSnapshotConn) Open(string) (driver.Conn, error) { return c.Connect(context.Background()) }

func (*largeSnapshotConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	switch {
	case strings.Contains(query, "FROM dataset_meta"):
		return editionRows(
			[]string{"version", "word_count", "example_count", "quote_count", "updated_at"},
			[]driver.Value{int64(1), int64(largeWordCount), int64(0), int64(0), time.Time{}},
		), nil
	case strings.Contains(query, "FROM words ORDER BY id ASC"):
		return &largeSnapshotRows{}, nil
	case strings.Contains(query, "FROM daily_quotes ORDER BY id ASC"):
		return emptyEditionRows{"id", "category", "char_len"}, nil
	default:
		return nil, fmt.Errorf("unexpected query: %s", query)
	}
}

type largeSnapshotRows struct{ index int }

func (*largeSnapshotRows) Columns() []string {
	return []string{"id", "word", "word_len", "collins", "cefr", "ngsl_tier", "pos_mask", "tag_csv", "is_daily_eligible"}
}

func (*largeSnapshotRows) Close() error { return nil }

var (
	benchLevels = [...][]byte{nil, []byte("A1"), []byte("A2"), []byte("B1"), []byte("B2"), []byte("C1"), []byte("C2")}
	benchTiers  = [...][]byte{nil, []byte("NGSL"), []byte("NAWL"), []byte("NGSL_SPOKEN"), []byte("BSL")}
	benchTags   = [...][]byte{
		nil, []byte("cet4,ngsl,zk"), []byte("cet4,cet6,ielts"), []byte("cet6,kaoyan,nawl"),
		[]byte("ngsl_spoken"), []byte("bsl"), []byte("gre,ielts,toefl"),
	}
)

func (r *largeSnapshotRows) Next(values []driver.Value) error {
	if r.index == largeWordCount {
		return io.EOF
	}
	i := r.index
	r.index++
	mix := i%77/2 + i/77%17
	core := i%77 < 2 // Interleave exactly 20,000 core words with the long tail.
	level, tier, tags := 0, 0, 0
	if core {
		level, tier, tags = 1+mix%6, mix%len(benchTiers), 1+mix%6
	} else {
		if mix%4 == 0 {
			level = 1 + mix%6
		}
		if mix%7 == 0 {
			tags = 1 + mix%6
		}
	}
	eligible := int64(0)
	if core {
		eligible = 1
	}
	values[0] = int64(i + 1)
	values[1] = ""
	if core {
		values[1] = fmt.Sprintf("core-word-%d", i+1)
	}
	values[2] = int64(2 + i%24)
	values[3] = int64(mix % 6)
	values[4] = benchLevels[level]
	values[5] = benchTiers[tier]
	values[6] = int64(1 << (i % 9))
	values[7] = benchTags[tags]
	values[8] = eligible
	return nil
}
