package quiz

import (
	"errors"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

// ErrSnapshotMismatch reports that the captured snapshot cannot be used
// for this corpus read, either because of its version or a table change.
var ErrSnapshotMismatch = errors.New("quiz snapshot does not match the readable corpus")

// Reader reads words for a version-checked quiz request. It is only valid
// during the WithQuizRead callback.
type Reader interface {
	// ResolveHeadwords maps exact, case-sensitive headwords to IDs; misses are absent.
	ResolveHeadwords(words []string) (map[string]uint32, error)
	// FetchWords hydrates distinct IDs without examples; misses are absent.
	FetchWords(ids []uint32) (map[uint32]lexicon.Word, error)
}
