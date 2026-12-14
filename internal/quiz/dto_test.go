package quiz_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
)

func TestQuizExamplesRoundTrip(t *testing.T) {
	for _, tc := range []struct {
		name string
		dto  any
	}{
		{"quiz-random.json", &quiz.Envelope[quiz.RandomData]{}},
		{"quiz-review.json", &quiz.Envelope[quiz.ReviewData]{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join("..", "..", "api", "examples", tc.name))
			if err != nil {
				t.Fatal(err)
			}
			decoder := json.NewDecoder(bytes.NewReader(raw))
			decoder.DisallowUnknownFields()
			if err := decoder.Decode(tc.dto); err != nil {
				t.Fatal(err)
			}
			assertJSON(t, tc.dto, raw)
		})
	}
}

func TestEmptyQuizData(t *testing.T) {
	for _, tc := range []struct {
		name string
		data any
		want string
	}{
		{
			"exhausted_random",
			quiz.RandomData{Page: quiz.Page{Offset: 10, CandidateTotal: 10}},
			`{"questions":[],"page":{"offset":10,"next_offset":null,"candidate_total":10,"skipped":0}}`,
		},
		{
			"empty_random_page_with_next_offset",
			quiz.RandomData{Page: quiz.Page{NextOffset: new(3), CandidateTotal: 10, Skipped: 3}},
			`{"questions":[],"page":{"offset":0,"next_offset":3,"candidate_total":10,"skipped":3}}`,
		},
		{
			"empty_review",
			quiz.ReviewData{},
			`{"questions":[],"unavailable":[]}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assertJSON(t, tc.data, []byte(tc.want))
		})
	}
}

func assertJSON(t *testing.T, data any, want []byte) {
	t.Helper()
	got, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	decode := func(raw []byte) any {
		t.Helper()
		var value any
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(&value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	if diff := cmp.Diff(decode(want), decode(got)); diff != "" {
		t.Errorf("JSON mismatch (-want +got):\n%s", diff)
	}
}
