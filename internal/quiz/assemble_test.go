package quiz_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
)

const tier = 3

var seed = [16]byte{0x42}

func noun(id uint32, word, zh string) quiz.Candidate {
	return quiz.Candidate{Diff: tier, Word: lexicon.Word{
		ID: id, Word: word, Senses: []lexicon.Sense{{POS: "n", ZH: zh}},
	}}
}

func TestAssembleQuestionLabelSelection(t *testing.T) {
	const label = " ｎ． 港　口；港湾（名词） "
	prompt := lexicon.Word{
		ID: 1, Word: "harbor", CEFR: "B1", CEFRSource: "cefrj",
		IPA: &lexicon.IPA{US: "/ˈhɑːr.bɚ/"},
		Senses: []lexicon.Sense{
			{POS: "v", EN: "to shelter"},
			{POS: "n", ZH: "港"},
			{POS: "n", ZH: strings.Repeat("港", 33), EN: "a sheltered port"},
			{POS: "n", ZH: label, EN: "a sheltered port", Source: "ecdict"},
			{POS: "n", ZH: "避难所", EN: "a place of refuge"},
		},
	}
	first := noun(2, "orchard", "果园")
	first.Word.Senses = []lexicon.Sense{
		{POS: "v", ZH: "种植", EN: "to grow"},
		{POS: "n", ZH: "种植果树的园地", Source: "ecdict"},
		{POS: "n", ZH: "果园"},
		{POS: "n", EN: "a garden with fruit trees"},
	}
	candidates := []quiz.Candidate{first, noun(3, "meadow", "草地"), noun(4, "corridor", "走廊"), noun(5, "hall", "门厅")}

	q, reason := quiz.AssembleQuestion(prompt, tier, candidates, seed, 42)
	if reason != quiz.NoSkip {
		t.Fatalf("AssembleQuestion skipped: %s", reason)
	}
	if diff := cmp.Diff(quiz.Prompt{
		ID: 1, Word: "harbor", POS: "n", Diff: tier,
		CEFR: "B1", CEFRSource: "cefrj", IPA: prompt.IPA,
	}, q.Prompt); diff != "" {
		t.Errorf("prompt mismatch (-want +got):\n%s", diff)
	}
	checkLabels(t, q)
	assertOptionSet(t, q, []uint32{1, 2, 3, 4})
	for _, o := range q.Options {
		switch o.ID {
		case prompt.ID:
			if o.Label != label || o.LabelSenseIndex != 3 {
				t.Errorf("answer = %+v, want verbatim label at sense 3", o)
			}
			if diff := cmp.Diff(prompt.Senses, o.Senses); diff != "" {
				t.Errorf("answer senses changed (-want +got):\n%s", diff)
			}
		case first.Word.ID:
			if o.Label != first.Word.Senses[1].ZH || o.LabelPOS != "n" || o.LabelSenseIndex != 1 {
				t.Errorf("distractor = %+v, want same-POS sense 1", o)
			}
			if diff := cmp.Diff(first.Word.Senses, o.Senses); diff != "" {
				t.Errorf("distractor senses changed (-want +got):\n%s", diff)
			}
		}
	}
}

func TestAssembleQuestionLabelPriority(t *testing.T) {
	long := strings.Repeat("港", 33)
	short := strings.Repeat("港", 32)
	for _, tc := range []struct {
		name          string
		first, second lexicon.Sense
	}{
		{"short_before_bilingual", lexicon.Sense{POS: "n", ZH: long, EN: "a port"}, lexicon.Sense{POS: "n", ZH: "港口"}},
		{"exactly_32_before_33", lexicon.Sense{POS: "n", ZH: long}, lexicon.Sense{POS: "n", ZH: short}},
		{"matching_POS_before_short_bilingual", lexicon.Sense{POS: "v", ZH: "庇护", EN: "to shelter"}, lexicon.Sense{POS: "n", ZH: long}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			candidate := noun(2, "harbor", "")
			candidate.Word.Senses = []lexicon.Sense{tc.first, tc.second}
			q, reason := quiz.AssembleQuestion(noun(1, "orchard", "果园").Word, tier, []quiz.Candidate{
				candidate, noun(3, "meadow", "草地"), noun(4, "corridor", "走廊"),
			}, seed, 42)
			if reason != quiz.NoSkip {
				t.Fatalf("AssembleQuestion skipped: %s", reason)
			}
			checkLabels(t, q)
			for _, option := range q.Options {
				if option.ID == candidate.Word.ID && option.LabelSenseIndex != 1 {
					t.Errorf("label = %q, want second sense %q", option.Label, tc.second.ZH)
				}
			}
		})
	}
}

func TestAssembleQuestionRejectsLabelMatchingAnotherPromptSense(t *testing.T) {
	prompt := noun(1, "harbor", "港口；港湾").Word
	prompt.Senses = append(prompt.Senses, lexicon.Sense{POS: "v", ZH: "庇护；怀有（想法）"})
	shelter := quiz.Candidate{Diff: tier, Word: lexicon.Word{
		ID: 2, Word: "shelter", Senses: []lexicon.Sense{{POS: "v", ZH: "庇护；躲避"}},
	}}
	candidates := []quiz.Candidate{shelter, noun(3, "meadow", "草地"), noun(4, "orchard", "果园"), noun(5, "corridor", "走廊")}

	q, reason := quiz.AssembleQuestion(prompt, tier, candidates, seed, 42)
	if reason != quiz.NoSkip {
		t.Fatalf("AssembleQuestion skipped: %s", reason)
	}
	if q.Prompt.POS != "n" {
		t.Errorf("prompt POS = %q, want n so shelter only matches the other sense", q.Prompt.POS)
	}
	assertOptionSet(t, q, []uint32{1, 3, 4, 5})
	checkLabels(t, q)
}

func TestAssembleQuestionUsesEachSensesPOS(t *testing.T) {
	prompt := lexicon.Word{ID: 1, Word: "fast", Senses: []lexicon.Sense{{POS: "adj", ZH: "快的"}}}
	hidden := noun(2, "rapidly", "迅速")
	hidden.Word.Senses = append(hidden.Word.Senses, lexicon.Sense{POS: "adv", ZH: "快地"})
	distinct := noun(3, "happy", "愉快的")
	distinct.Word.Senses[0].POS = "adj"
	q, reason := quiz.AssembleQuestion(prompt, tier, []quiz.Candidate{
		hidden, distinct, noun(4, "meadow", "草地"), noun(5, "orchard", "果园"),
	}, seed, 42)
	if reason != quiz.NoSkip {
		t.Fatalf("AssembleQuestion skipped: %s", reason)
	}
	assertOptionSet(t, q, []uint32{1, 3, 4, 5})
	checkLabels(t, q)
	for _, option := range q.Options {
		if option.ID == prompt.ID && option.Label != "快的" {
			t.Errorf("answer label = %q, want the original 快的", option.Label)
		}
	}
}

func TestAssembleQuestionRejectsAmbiguousCandidates(t *testing.T) {
	prompt := noun(1, "Harbor", "ｎ．港　口（供船只停泊；俗称）；海港")
	hidden := noun(9, "dock", "码头")
	hidden.Word.Senses = append(hidden.Word.Senses, lexicon.Sense{POS: "v", ZH: "vt. 船坞．n. 港口"})
	wrongTier := noun(9, "market", "市场")
	wrongTier.Diff = 2
	duplicateAnswer := noun(1, "market", "市场")
	for _, tc := range []struct {
		name  string
		bad   quiz.Candidate
		label string // overrides the prompt label when nonempty
	}{
		{"normalized_synonym", noun(9, "port", "vt．海港【地理】"), ""},
		{"second_sense_answers_prompt", hidden, ""},
		{"single_rune_item", noun(9, "lion", "狮；猫"), "猫"},
		{"contains_prompt_item", noun(9, "port", "船只停靠的港口"), ""},
		{"similar_prompt_item", noun(9, "botany", "野生植物园"), "野生植物区"},
		{"case_only_variant", noun(9, "harbor", "驻扎地"), ""},
		{"width_punctuation_space_variant", noun(9, "Ｈａｒ－ｂｏｒ　", "驻扎地"), ""},
		{"chosen_word_variant", noun(9, "Mea-dow", "湖泊"), ""},
		{"chosen_label_conflict", noun(9, "pasture", "大片草地"), ""},
		{"wrong_tier", wrongTier, ""},
		{"answer_id_repeated", duplicateAnswer, ""},
		{"chosen_id_repeated", noun(2, "market", "市场"), ""},
		{"no_distractor_label", noun(9, "lake", "（仅有注释）"), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			word := prompt.Word
			if tc.label != "" {
				word.Senses = []lexicon.Sense{{POS: "n", ZH: tc.label}}
			}
			candidates := []quiz.Candidate{noun(2, "meadow", "草地"), tc.bad, noun(3, "orchard", "果园"), noun(4, "corridor", "走廊")}
			q, reason := quiz.AssembleQuestion(word, tier, candidates, seed, 42)
			if reason != quiz.NoSkip {
				t.Fatalf("AssembleQuestion skipped: %s", reason)
			}
			assertOptionSet(t, q, []uint32{1, 2, 3, 4})
			for _, o := range q.Options {
				if o.Word == tc.bad.Word.Word {
					t.Errorf("accepted ambiguous candidate %+v", o)
				}
			}
			checkLabels(t, q)
		})
	}
}

func TestAssembleQuestionSkipReasons(t *testing.T) {
	accepted := noun(1, "harbor", "港口").Word
	for _, tc := range []struct {
		name       string
		prompt     lexicon.Word
		candidates []quiz.Candidate
		want       quiz.SkipReason
	}{
		{
			name: "no_ZH",
			prompt: lexicon.Word{ID: 1, Word: "harbor", Senses: []lexicon.Sense{
				{POS: "n", EN: "a port"},
				{POS: "n", ZH: "　\t"},
				{POS: "n", ZH: "n. （地理）"},
			}},
			want: quiz.SkipNoPromptLabel,
		},
		{
			name: "too_few_after_rejection", prompt: accepted,
			candidates: []quiz.Candidate{noun(2, "orchard", "果园"), noun(3, "lake", "湖泊"), noun(4, "port", "港口")},
			want:       quiz.SkipNotEnoughDistractors,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q, reason := quiz.AssembleQuestion(tc.prompt, tier, tc.candidates, seed, 42)
			if reason != tc.want {
				t.Errorf("skip reason = %q, want %q", reason, tc.want)
			}
			if diff := cmp.Diff(quiz.Question{}, q); diff != "" {
				t.Errorf("skip must not return a partial question (-want +got):\n%s", diff)
			}
		})
	}
}

func TestAssembleQuestionAllowsLongLabelWhenNoShortSenseExists(t *testing.T) {
	prompt := noun(1, "harbor", "港口").Word
	prompt.Senses[0].ZH = strings.Repeat("港", 33)
	q, reason := quiz.AssembleQuestion(prompt, tier, []quiz.Candidate{
		noun(2, "orchard", "果园"), noun(3, "meadow", "草地"), noun(4, "corridor", "走廊"),
	}, seed, 42)
	if reason != quiz.NoSkip {
		t.Fatalf("long but usable label: AssembleQuestion skipped: %s", reason)
	}
	checkLabels(t, q)
}

func TestAssembleQuestionKeepsDistinctShortGlosses(t *testing.T) {
	prompt := noun(1, "seahorse", "海马").Word
	q, reason := quiz.AssembleQuestion(prompt, tier, []quiz.Candidate{
		noun(2, "seabird", "海鸟"), noun(3, "horse", "马"), noun(4, "dog", "狗"),
	}, seed, 42)
	if reason != quiz.NoSkip {
		t.Fatalf("short glosses should not trigger fuzzy matching or one-rune containment: %s", reason)
	}
	assertOptionSet(t, q, []uint32{1, 2, 3, 4})
}

func TestAssembleQuestionOptionOrder(t *testing.T) {
	prompt := noun(1, "harbor", "港口").Word
	candidates := []quiz.Candidate{noun(2, "orchard", "果园"), noun(3, "meadow", "草地"), noun(4, "corridor", "走廊")}
	assemble := func(seed [16]byte, revision uint64) quiz.Question {
		t.Helper()
		q, reason := quiz.AssembleQuestion(prompt, tier, candidates, seed, revision)
		if reason != quiz.NoSkip {
			t.Fatalf("AssembleQuestion skipped: %s", reason)
		}
		checkLabels(t, q)
		assertOptionSet(t, q, []uint32{1, 2, 3, 4})
		return q
	}
	first := assemble(seed, 42)
	if diff := cmp.Diff(first, assemble(seed, 42)); diff != "" {
		t.Errorf("same derivation inputs changed the question (-first +second):\n%s", diff)
	}
	for _, field := range []string{"seed", "revision", "prompt ID"} {
		t.Run(field, func(t *testing.T) {
			word := prompt
			orders := make(map[[4]uint32]bool)
			for i := range uint8(8) {
				s, revision := seed, uint64(42)
				switch field {
				case "seed":
					s[0] += i
				case "revision":
					revision += uint64(i) << 32
				case "prompt ID":
					word.ID = 1 + uint32(i)<<8
				}
				q, reason := quiz.AssembleQuestion(word, tier, candidates, s, revision)
				if reason != quiz.NoSkip {
					t.Fatalf("AssembleQuestion skipped: %s", reason)
				}
				var order [4]uint32
				for j, opt := range q.Options {
					order[j] = opt.ID
					if opt.ID == q.AnswerID {
						order[j] = 1 // Compare positions, not changed prompt IDs.
					}
				}
				orders[order] = true
			}
			if len(orders) == 1 {
				t.Errorf("varying %s left all option orders unchanged", field)
			}
		})
	}
}

func checkLabels(t *testing.T, q quiz.Question) {
	t.Helper()
	hits := 0
	for _, o := range q.Options {
		i := o.LabelSenseIndex
		if i < 0 || i >= len(o.Senses) || o.Label == "" || o.Label != o.Senses[i].ZH || o.LabelPOS != o.Senses[i].POS {
			t.Errorf("option label does not match its original sense: %+v", o)
		}
		if o.ID == q.AnswerID {
			hits++
			if q.Prompt.POS != o.LabelPOS {
				t.Errorf("prompt POS %q != answer label POS %q", q.Prompt.POS, o.LabelPOS)
			}
		}
		if o.Diff != q.Prompt.Diff {
			t.Errorf("option tier %d != prompt tier %d", o.Diff, q.Prompt.Diff)
		}
	}
	if q.AnswerID != q.Prompt.ID || hits != 1 {
		t.Errorf("answer ID %d, prompt ID %d, hits %d; want equal IDs with exactly one hit", q.AnswerID, q.Prompt.ID, hits)
	}
}

func assertOptionSet(t *testing.T, q quiz.Question, want []uint32) {
	t.Helper()
	var got []uint32
	for _, o := range q.Options {
		got = append(got, o.ID)
	}
	slices.Sort(got)
	if !slices.Equal(want, got) {
		t.Errorf("option IDs = %v, want %v", got, want)
	}
}
