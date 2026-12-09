package lexicon

// These bit values are persisted in words.pos_mask.
var posBits = map[string]uint16{
	"n": 1, "v": 2, "adj": 4, "adv": 8, "prep": 16, "pron": 32,
	"conj": 64, "interj": 128, "phrase": 256,
}

// POSBit returns the persisted mask bit of a canonical code, or zero.
func POSBit(code string) uint16 { return posBits[code] }

// POSBits iterates the canonical codes and their persisted bits.
func POSBits(yield func(string, uint16) bool) {
	for code, bit := range posBits {
		if !yield(code, bit) {
			return
		}
	}
}
