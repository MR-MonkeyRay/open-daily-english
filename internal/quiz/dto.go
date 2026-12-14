package quiz

import (
	"encoding/json"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

// Prompt identifies the word and the part of speech tested by a question.
type Prompt struct {
	ID         uint32       `json:"id"`
	Word       string       `json:"word"`
	POS        string       `json:"pos"`
	Diff       int          `json:"diff"`
	CEFR       string       `json:"cefr,omitempty"`
	CEFRSource string       `json:"cefr_source,omitempty"`
	IPA        *lexicon.IPA `json:"ipa,omitempty"`
}

// Option is one choice, with all of its senses for the answer reveal.
type Option struct {
	ID              uint32          `json:"id"`
	Word            string          `json:"word"`
	Label           string          `json:"label"`
	LabelPOS        string          `json:"label_pos"`
	LabelSenseIndex int             `json:"label_sense_index"`
	Diff            int             `json:"diff"`
	CEFR            string          `json:"cefr,omitempty"`
	CEFRSource      string          `json:"cefr_source,omitempty"`
	IPA             *lexicon.IPA    `json:"ipa,omitempty"`
	Senses          []lexicon.Sense `json:"senses"`
}

// Question contains the answer and three distractors in display order.
type Question struct {
	Prompt   Prompt    `json:"prompt"`
	Options  [4]Option `json:"options"`
	AnswerID uint32    `json:"answer_id"`
}

// Page tracks candidate scans, including candidates that did not yield a question.
type Page struct {
	Offset         int  `json:"offset"`
	NextOffset     *int `json:"next_offset"` // nil when the deck is exhausted.
	CandidateTotal int  `json:"candidate_total"`
	Skipped        int  `json:"skipped"`
}

// UnavailableReason is a wire reason for an omitted review word.
type UnavailableReason string

const (
	WordNotFound     UnavailableReason = "word_not_found"
	NotInCore        UnavailableReason = "not_in_core"
	NotEnoughOptions UnavailableReason = "not_enough_options"
)

// Unavailable reports why a verbatim review word did not yield a question.
type Unavailable struct {
	Word   string            `json:"word"`
	Reason UnavailableReason `json:"reason"`
}

// RandomData is the quiz data payload for a page of the random deck.
type RandomData struct {
	Questions []Question `json:"questions"`
	Page      Page       `json:"page"`
}

// MarshalJSON emits an empty questions array even if no question was appended.
func (d RandomData) MarshalJSON() ([]byte, error) {
	type wire RandomData
	if d.Questions == nil {
		d.Questions = []Question{}
	}
	return json.Marshal(wire(d))
}

// ReviewData is the quiz data payload for a batch of review words.
type ReviewData struct {
	Questions   []Question    `json:"questions"`
	Unavailable []Unavailable `json:"unavailable"`
}

// MarshalJSON emits required empty arrays instead of null for missing results.
func (d ReviewData) MarshalJSON() ([]byte, error) {
	type wire ReviewData
	if d.Questions == nil {
		d.Questions = []Question{}
	}
	if d.Unavailable == nil {
		d.Unavailable = []Unavailable{}
	}
	return json.Marshal(wire(d))
}

// Meta adds a required deck revision to the shared response metadata.
type Meta struct {
	lexicon.ResponseMeta
	Revision string `json:"revision"`
}

// Envelope wraps either quiz mode's data and revision metadata.
type Envelope[D RandomData | ReviewData] struct {
	Data D    `json:"data"`
	Meta Meta `json:"meta"`
}
