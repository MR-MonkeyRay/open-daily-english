// Package quiz assembles stateless four-option vocabulary questions.
package quiz

import (
	"crypto/sha256"
	"encoding/binary"
	"math/rand/v2"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

const shortLabelRunes = 32 // Long labels remain eligible when no short sense is available.

// Candidate pairs a hydrated distractor with its tier from the captured snapshot.
type Candidate struct {
	Word lexicon.Word
	Diff int
}

// SkipReason explains why assembly could not produce a complete question.
type SkipReason string

const (
	NoSkip                   SkipReason = ""
	SkipNoPromptLabel        SkipReason = "no_prompt_label"
	SkipNotEnoughDistractors SkipReason = "not_enough_distractors"
)

// AssembleQuestion builds one question without modifying its inputs. The
// caller supplies words from the strict core, the prompt's tier (1–5), and the
// hydrated candidates in sampler order. A skip returns the zero Question;
// either skip reason maps to NotEnoughOptions in review mode. The result
// shares read-only senses and IPA with the hydrated words.
func AssembleQuestion(prompt lexicon.Word, diff int, candidates []Candidate, seed [16]byte, revision uint64) (Question, SkipReason) {
	labelIndex, promptGlosses := selectLabel(prompt.Senses, "")
	if labelIndex < 0 {
		return Question{}, SkipNoPromptLabel
	}
	answerItems := promptGlosses[labelIndex]
	promptItems := uniqueItems(promptGlosses)
	answer := makeOption(prompt, diff, labelIndex)
	q := Question{
		Prompt: Prompt{
			ID: answer.ID, Word: answer.Word, POS: answer.LabelPOS, Diff: diff,
			CEFR: answer.CEFR, CEFRSource: answer.CEFRSource, IPA: answer.IPA,
		},
		Options:  [4]Option{answer},
		AnswerID: answer.ID,
	}

	keys := [4]string{headwordKey(prompt.Word)}
	var labels [4][]glossItem
	n := 1
candidatesLoop:
	for _, candidate := range candidates {
		word := candidate.Word
		if candidate.Diff != diff || slices.ContainsFunc(q.Options[:n], func(o Option) bool { return o.ID == word.ID }) {
			continue
		}
		key := headwordKey(word.Word)
		if slices.Contains(keys[:n], key) {
			continue
		}
		index, glosses := selectLabel(word.Senses, answer.LabelPOS)
		if index < 0 {
			continue
		}
		items := glosses[index]
		// A displayed label can translate another sense of the English prompt.
		if glossConflict(items, promptItems) || slices.ContainsFunc(labels[1:n], func(previous []glossItem) bool {
			return glossConflict(items, previous)
		}) {
			continue
		}
		// Only hidden senses remain: the displayed label was already
		// compared with every prompt sense, including the answer.
		for i, hidden := range glosses {
			if i != index && glossConflict(answerItems, hidden) {
				continue candidatesLoop
			}
		}
		q.Options[n] = makeOption(word, diff, index)
		keys[n], labels[n] = key, items
		n++
		if n == len(q.Options) {
			shuffleOptions(&q.Options, seed, revision, prompt.ID)
			return q, NoSkip
		}
	}
	return Question{}, SkipNotEnoughDistractors
}

func uniqueItems(glosses [][]glossItem) []glossItem {
	seen := make(map[string]bool)
	var items []glossItem
	for _, sense := range glosses {
		for _, item := range sense {
			if !seen[item.key] {
				seen[item.key] = true
				items = append(items, item)
			}
		}
	}
	return items
}

// selectLabel prefers matching POS (when supplied), then labels within the
// length cap, then bilingual senses. Ties keep the earliest usable sense in
// the original order. A usable label must have nonempty comparison items.
func selectLabel(senses []lexicon.Sense, pos string) (int, [][]glossItem) {
	best, bestRank := -1, -1
	glosses := make([][]glossItem, len(senses))
	for i, sense := range senses {
		glosses[i] = glossItems(sense.ZH, sense.POS)
		if len(glosses[i]) == 0 {
			continue
		}
		rank := 0
		if pos != "" && sense.POS == pos {
			rank += 4
		}
		if utf8.RuneCountInString(strings.TrimSpace(sense.ZH)) <= shortLabelRunes {
			rank += 2
		}
		if strings.TrimSpace(sense.EN) != "" {
			rank++
		}
		if rank > bestRank {
			best, bestRank = i, rank
		}
	}
	return best, glosses
}

func makeOption(word lexicon.Word, diff, index int) Option {
	label := word.Senses[index]
	return Option{
		ID: word.ID, Word: word.Word, Label: label.ZH, LabelPOS: label.POS,
		LabelSenseIndex: index, Diff: diff, CEFR: word.CEFR, CEFRSource: word.CEFRSource,
		IPA: word.IPA, Senses: word.Senses,
	}
}

func shuffleOptions(options *[4]Option, seed [16]byte, revision uint64, promptID uint32) {
	var key [16 + 8 + 4]byte
	copy(key[:16], seed[:])
	binary.BigEndian.PutUint64(key[16:24], revision)
	binary.BigEndian.PutUint32(key[24:], promptID)
	digest := sha256.Sum256(append([]byte("ode-quiz-option-order-v1"), key[:]...))
	rng := rand.New(rand.NewChaCha8(digest))
	rng.Shuffle(len(options), func(i, j int) { options[i], options[j] = options[j], options[i] })
}
