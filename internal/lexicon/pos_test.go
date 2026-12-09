package lexicon_test

import (
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

func TestPersistedPOSBits(t *testing.T) {
	want := map[string]uint16{
		"n": 1, "v": 2, "adj": 4, "adv": 8, "prep": 16, "pron": 32,
		"conj": 64, "interj": 128, "phrase": 256,
	}
	for code, bit := range lexicon.POSBits {
		if expected, ok := want[code]; !ok || expected != bit || lexicon.POSBit(code) != bit {
			t.Errorf("POS %q = %d, want %d", code, bit, want[code])
		}
		delete(want, code)
	}
	if len(want) != 0 || lexicon.POSBit("unknown") != 0 {
		t.Errorf("missing codes = %v or unknown code maps to a set bit", want)
	}
}
