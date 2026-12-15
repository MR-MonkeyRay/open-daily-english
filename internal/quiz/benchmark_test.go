package quiz_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
)

// One operation assembles a full page. Candidates 3–11 conflict only on
// their final item, forcing both ambiguity checks on all 12 candidates.
func BenchmarkAssembleQuestionWorstCase(b *testing.B) {
	var page [10]struct {
		prompt     lexicon.Word
		candidates [12]quiz.Candidate
	}
	for i := range page {
		p := &page[i]
		p.prompt = benchmarkWord(i*13, "")
		answer, _, _ := strings.Cut(p.prompt.Senses[0].ZH, ";")
		for j := range p.candidates {
			conflict := ""
			if j >= 2 && j < 11 {
				conflict = answer
			}
			p.candidates[j] = quiz.Candidate{Word: benchmarkWord(i*13+j+1, conflict), Diff: tier}
		}
	}
	b.ReportAllocs()
	for b.Loop() {
		for i := range page {
			p := &page[i]
			if _, reason := quiz.AssembleQuestion(p.prompt, tier, p.candidates[:], seed, 42); reason != quiz.NoSkip {
				b.Fatal(reason)
			}
		}
	}
}

// Use distinct Han characters to keep every 60-rune pair in the fuzzy
// comparison range without accidental matches.
func benchmarkWord(index int, conflict string) lexicon.Word {
	word := lexicon.Word{ID: uint32(index + 1), Word: fmt.Sprintf("word%d", index), Senses: make([]lexicon.Sense, 16)}
	for i := range word.Senses {
		var items [4]string
		for j := range items {
			r := rune(0x7800 + (index*len(word.Senses)+i)*len(items) + j)
			items[j] = strings.Repeat(string(r), 60)
		}
		if conflict != "" && i == len(word.Senses)-1 {
			items[len(items)-1] = conflict
		}
		word.Senses[i] = lexicon.Sense{POS: "n", ZH: strings.Join(items[:], ";")}
	}
	return word
}
