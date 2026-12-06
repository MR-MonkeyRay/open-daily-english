package lexicon_test

import (
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

func sampleWord() lexicon.Word {
	return lexicon.Word{
		ID:       42,
		Word:     "resilience",
		IPA:      &lexicon.IPA{UK: "/rɪˈzɪl.jəns/", US: "/rɪˈzɪl.jəns/"},
		CEFR:     "C1",
		NGSLTier: "NAWL",
		Collins:  3,
		Oxford:   true,
		Tags:     []string{"ielts", "toefl"},
		Exchange: map[string]string{"0": "resilient"},
		Senses: []lexicon.Sense{
			{POS: "n", ZH: "韧性；恢复力", EN: "capacity to recover quickly", Source: "oewn"},
		},
		Examples: []lexicon.Example{
			{
				EN:          "True resilience shines during adversity.",
				ZH:          "真正的韧性在逆境中闪耀。",
				Source:      "tatoeba",
				Attribution: "CC BY 2.0 FR",
				License:     "CC-BY-2.0-FR",
			},
		},
	}
}

func TestProjectWord(t *testing.T) {
	tests := []struct {
		name       string
		include    map[string]bool
		ipaVariant string
		modifyWord func(*lexicon.Word)
		wantCheck  func(*testing.T, lexicon.Word)
	}{
		{
			name:       "default_empty_include_keeps_all_fields",
			include:    nil,
			ipaVariant: "both",
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if diff := cmp.Diff(sampleWord(), got); diff != "" {
					t.Errorf("ProjectWord(nil, both) mismatch (-want +got):\n%s", diff)
				}
			},
		},
		{
			name:       "ipa_variant_uk_clears_us",
			include:    nil,
			ipaVariant: "uk",
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if got.IPA == nil || got.IPA.UK == "" || got.IPA.US != "" {
					t.Errorf("got.IPA = %+v, want UK only", got.IPA)
				}
			},
		},
		{
			name:       "ipa_variant_us_clears_uk",
			include:    nil,
			ipaVariant: "us",
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if got.IPA == nil || got.IPA.US == "" || got.IPA.UK != "" {
					t.Errorf("got.IPA = %+v, want US only", got.IPA)
				}
			},
		},
		{
			name:       "ipa_collapses_to_nil_when_selected_variant_empty",
			include:    nil,
			ipaVariant: "us",
			modifyWord: func(w *lexicon.Word) {
				w.IPA = &lexicon.IPA{UK: "/ˈəʊn.li/", US: ""}
			},
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if got.IPA != nil {
					t.Errorf("got.IPA = %+v, want nil when US variant missing", got.IPA)
				}
			},
		},
		{
			name:       "zh_only_projection_strips_en_examples_exchange_tags_ipa",
			include:    map[string]bool{"zh": true},
			ipaVariant: "both",
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if got.IPA != nil || got.Examples != nil || got.Exchange != nil || got.Tags != nil {
					t.Errorf("expected non-selected fields nil, got %+v", got)
				}
				if len(got.Senses) != 1 || got.Senses[0].ZH == "" || got.Senses[0].EN != "" {
					t.Errorf("expected ZH-only sense, got %+v", got.Senses)
				}
			},
		},
		{
			name:       "en_only_projection_strips_zh",
			include:    map[string]bool{"en": true},
			ipaVariant: "both",
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if len(got.Senses) != 1 || got.Senses[0].EN == "" || got.Senses[0].ZH != "" {
					t.Errorf("expected EN-only sense, got %+v", got.Senses)
				}
			},
		},
		{
			name:       "senses_keeps_both_languages_even_with_zh_selected",
			include:    map[string]bool{"senses": true, "zh": true},
			ipaVariant: "both",
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if diff := cmp.Diff(sampleWord().Senses, got.Senses); diff != "" {
					t.Errorf("projected senses mismatch (-want +got):\n%s", diff)
				}
			},
		},
		{
			name:       "ipa_only_projection_strips_senses",
			include:    map[string]bool{"ipa": true},
			ipaVariant: "both",
			wantCheck: func(t *testing.T, got lexicon.Word) {
				if got.IPA == nil || got.Senses != nil {
					t.Errorf("expected IPA only and nil Senses, got %+v", got)
				}
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			in := sampleWord()
			if tc.modifyWord != nil {
				tc.modifyWord(&in)
			}
			origSenseEN := in.Senses[0].EN
			got := lexicon.ProjectWord(in, tc.include, tc.ipaVariant)
			tc.wantCheck(t, got)
			if in.Senses[0].EN != origSenseEN {
				t.Errorf("ProjectWord mutated input Senses slice")
			}
		})
	}
}

func TestProjectWordKeepsSelectedFieldsWithoutMutatingInput(t *testing.T) {
	in := sampleWord()
	in.IPA.US = "/ɹɪˈzɪl.jəns/"
	wantInput := sampleWord()
	wantInput.IPA.US = "/ɹɪˈzɪl.jəns/"
	include := map[string]bool{
		"zh": true, "en": true, "ipa": true, "examples": true, "exchange": true, "tags": true,
	}

	want := wantInput
	want.IPA = &lexicon.IPA{US: wantInput.IPA.US}
	got := lexicon.ProjectWord(in, include, "us")
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ProjectWord(%v, us) = %+v, want %+v (-want +got):\n%s", include, got, want, diff)
	}
	if diff := cmp.Diff(wantInput, in); diff != "" {
		t.Errorf("input after ProjectWord(%v, us) = %+v, want unchanged %+v (-want +got):\n%s", include, in, wantInput, diff)
	}
}
