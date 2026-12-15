// Package quiz assembles stateless four-option vocabulary questions.
package quiz

import (
	"crypto/sha256"
	"encoding/binary"
	"iter"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

const (
	shortLabelRunes = 32
	shortLabelItems = 5 // 90th percentile in the 1,200-question sample.
)

// Require an English base even in parenthetical notes; 最高级会议 is lexical.
var inflectionReference = regexp.MustCompile(`[a-zA-Z]\s*的?\s*(?:名词|动词|形容词|副词)?(?:过去式|过去时|过去分词|现在分词|现在时|现在式|复数|单数|第三人称|比较级|最高级|变形)`)

// inflectionNotes reports whether zh mentions an inflection note such as
// "drink的过去式" and whether every gloss item is one. Format matching uses the
// first; choosing a sense uses the second, because "火炉, 窑；stave的过去式和
// 过去分词" still gives the common meaning of stove.
func inflectionNotes(zh string) (mentions, only bool) {
	// Avoid normalizing long, entirely Chinese definitions.
	if !strings.ContainsFunc(zh, func(r rune) bool { return 'a' <= r && r <= 'z' || 'A' <= r && r <= 'Z' }) {
		return false, false
	}
	only = true
	for item := range strings.FieldsFuncSeq(norm.NFKC.String(zh), isGlossSeparator) {
		if strings.TrimSpace(item) == "" {
			continue
		}
		if inflectionReference.MatchString(item) {
			mentions = true
		} else {
			only = false
		}
	}
	return mentions, mentions && only
}

func referencesInflection(zh string) bool {
	mentions, _ := inflectionNotes(zh)
	return mentions
}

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
	for candidate := range rankedDistractors(candidates, answer, answerItems) {
		word := candidate.word
		if slices.ContainsFunc(q.Options[:n], func(o Option) bool { return o.ID == word.ID }) {
			continue
		}
		key := headwordKey(word.Word)
		if slices.Contains(keys[:n], key) {
			continue
		}
		index, glosses := candidate.index, candidate.glosses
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
		q.Options[n] = makeOption(*word, diff, index)
		keys[n], labels[n] = key, items
		n++
		if n == len(q.Options) {
			shuffleOptions(&q.Options, seed, revision, prompt.ID)
			return q, NoSkip
		}
	}
	return Question{}, SkipNotEnoughDistractors
}

type distractor struct {
	word    *lexicon.Word
	index   int
	glosses [][]glossItem
	penalty int
}

// The sampler matches any sense, not necessarily the displayed one. Try
// matching labels first, keeping sampler order within each rank. Defer rather
// than discard weaker options so rare parts of speech can still fill a quiz.
func rankedDistractors(candidates []Candidate, answer Option, answerItems []glossItem) iter.Seq[distractor] {
	return func(yield func(distractor) bool) {
		compact := compactLabel(answer.Label, answerItems)
		reference := referencesInflection(answer.Label)
		firstMatch := true
		var deferred []distractor
		for i := range candidates {
			word := &candidates[i].Word
			if candidates[i].Diff != answer.Diff || word.ID == answer.ID {
				continue
			}
			index, glosses := selectLabel(word.Senses, answer.LabelPOS)
			if index < 0 {
				continue
			}
			label := word.Senses[index]
			d := distractor{word: word, index: index, glosses: glosses}
			if label.POS != answer.LabelPOS {
				d.penalty += 4
			}
			// Leave the first POS match format-neutral. Otherwise a lone
			// long list or conjugation note can give away the answer.
			if firstMatch && label.POS == answer.LabelPOS {
				firstMatch = false
			} else {
				if reference != referencesInflection(label.ZH) {
					d.penalty += 2
				}
				if compact != compactLabel(label.ZH, glosses[index]) {
					d.penalty++
				}
			}
			if d.penalty != 0 {
				deferred = append(deferred, d)
			} else if !yield(d) {
				return
			}
		}
		slices.SortStableFunc(deferred, func(a, b distractor) int { return a.penalty - b.penalty })
		for _, d := range deferred {
			if !yield(d) {
				return
			}
		}
	}
}

func compactLabel(zh string, items []glossItem) bool {
	return len(items) <= shortLabelItems && utf8.RuneCountInString(zh) <= shortLabelRunes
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

// selectLabel prefers senses that are not only inflection notes, then matching
// POS (when supplied), then short labels, then bilingual senses. Ties keep
// the earliest usable sense with nonempty comparison items.
func selectLabel(senses []lexicon.Sense, pos string) (int, [][]glossItem) {
	best, bestRank := -1, -1
	glosses := make([][]glossItem, len(senses))
	for i, sense := range senses {
		glosses[i] = glossItems(sense.ZH, sense.POS)
		if len(glosses[i]) == 0 {
			continue
		}
		rank := 0
		if _, only := inflectionNotes(sense.ZH); !only {
			rank += 8
		}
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
