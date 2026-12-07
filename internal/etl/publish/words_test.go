// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import "testing"

func TestWordIDsAllocateOnlyOccupiedPages(t *testing.T) {
	ids := wordIDs{pages: make(map[int64]*[1 << (wordIDPageShift - 6)]uint64)}
	present := []int64{1, 63, 64, 65535, 65536, 1<<32 - 1}
	for _, id := range present {
		ids.add(id)
		ids.add(id)
	}
	for _, id := range present {
		if !ids.has(id) {
			t.Errorf("ID %d missing", id)
		}
	}
	for _, id := range []int64{0, 62, 65, 65537, 1 << 31} {
		if ids.has(id) {
			t.Errorf("unexpected ID %d", id)
		}
	}
	if ids.count != len(present) {
		t.Errorf("counted %d distinct IDs, want %d", ids.count, len(present))
	}
	if len(ids.pages) != 3 {
		t.Errorf("allocated %d pages, want 3", len(ids.pages))
	}
}

func TestAlignmentLookups(t *testing.T) {
	a := alignment{
		ids:      map[string]headwordMatch{"flies": {}},
		exchange: map[string]string{"went": "go"},
		lemmas:   map[string]string{"went": "wend", "better": "good"},
	}
	if !a.isKnown("flies") || a.isKnown("missing") {
		t.Fatal("ambiguous spelling must be known, not absent")
	}
	for token, want := range map[string]string{"went": "go", "better": "good"} {
		if got, ok := a.lookupLemma(token); !ok || got != want {
			t.Errorf("lookupLemma(%q) = %q, %t; want %q", token, got, ok, want)
		}
	}
}
