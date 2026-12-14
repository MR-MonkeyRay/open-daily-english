package formatter_test

import (
	"encoding/csv"
	"encoding/xml"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

func renderBody(t *testing.T, format string, data any, wantType string) string {
	t.Helper()
	rec := httptest.NewRecorder()
	if err := formatter.Render(rec, format, lexicon.Envelope{Data: data}, formatter.Options{}); err != nil {
		t.Fatalf("Render(%s, %T) error = %v, want nil", format, data, err)
	}
	if got := rec.Code; got != http.StatusOK {
		t.Errorf("Render(%s, %T) status = %d, want %d", format, data, got, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Type"); got != wantType {
		t.Errorf("Render(%s, %T) Content-Type = %q, want %q", format, data, got, wantType)
	}
	return rec.Body.String()
}

func TestRenderTextPronunciation(t *testing.T) {
	tests := []struct {
		name string
		ipa  *lexicon.IPA
		want string
	}{
		{name: "absent", want: "path\n"},
		{name: "empty", ipa: &lexicon.IPA{}, want: "path\n"},
		{name: "UK_only", ipa: &lexicon.IPA{UK: "/pɑːθ/"}, want: "path /pɑːθ/\n"},
		{name: "US_only", ipa: &lexicon.IPA{US: "/pæθ/"}, want: "path /pæθ/\n"},
		{name: "identical", ipa: &lexicon.IPA{UK: "/pɑːθ/", US: "/pɑːθ/"}, want: "path /pɑːθ/\n"},
		{name: "distinct", ipa: &lexicon.IPA{UK: "/pɑːθ/", US: "/pæθ/"}, want: "path [UK /pɑːθ/ · US /pæθ/]\n"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := renderBody(t, formatter.FormatText, lexicon.Word{Word: "path", IPA: tc.ipa}, "text/plain; charset=utf-8")
			if got != tc.want {
				t.Errorf("Render(text, IPA=%+v) = %q, want %q", tc.ipa, got, tc.want)
			}
		})
	}
}

func TestRenderTextPayloadLayout(t *testing.T) {
	word := lexicon.Word{
		Word: "spring", CEFR: "A2",
		Senses: []lexicon.Sense{{POS: "n", ZH: "春天", EN: "the season after winter"}, {POS: "v", ZH: "跳"}},
		Examples: []lexicon.Example{
			{EN: "Spring is here.", ZH: "春天来了。"},
			{EN: "Spring has sprung.", ZH: "春回大地。"},
		},
	}
	quote := lexicon.Quote{EN: "Make haste slowly.", ZH: "欲速则不达。", Author: "Proverb"}
	const wordText = "spring (A2)\n  n. 春天 | the season after winter\n  v. 跳\n  e.g. Spring is here.\n       春天来了。\n"
	tests := []struct {
		name string
		data any
		want string
	}{
		{
			name: "daily_value",
			data: lexicon.DailyEdition{Date: "2026-11-29", ServerTZ: "UTC", Word: word, Quote: quote},
			want: "[2026-11-29 · UTC]\n" + wordText + "Quote: \"Make haste slowly.\" — Proverb\n       欲速则不达。\n",
		},
		{
			name: "word_list",
			data: []lexicon.Word{word, {Word: "summer"}},
			want: wordText + "\nsummer\n",
		},
		{
			name: "quote_list",
			data: []lexicon.Quote{quote, {EN: "Know thyself.", ZH: "认识你自己。", Author: "Delphic maxim"}},
			want: "Make haste slowly.\n欲速则不达。 — Proverb\n\nKnow thyself.\n认识你自己。 — Delphic maxim\n",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := renderBody(t, formatter.FormatText, tc.data, "text/plain; charset=utf-8")
			if got != tc.want {
				t.Errorf("Render(text, %s) = %q, want %q", tc.name, got, tc.want)
			}
		})
	}
}

func TestRenderFormatsWithNilPayload(t *testing.T) {
	for format, contentType := range map[string]string{
		formatter.FormatText:     "text/plain; charset=utf-8",
		formatter.FormatCSV:      "text/csv; charset=utf-8",
		formatter.FormatMarkdown: "text/markdown; charset=utf-8",
	} {
		t.Run(format, func(t *testing.T) {
			for _, data := range []any{nil, (*lexicon.Word)(nil), (*lexicon.DailyEdition)(nil)} {
				if got := renderBody(t, format, data, contentType); got != "" {
					t.Errorf("Render(%s, %T(nil)) = %q, want empty body", format, data, got)
				}
			}
		})
	}
}

func TestRenderCSVWordRecords(t *testing.T) {
	word := lexicon.Word{
		Word: "leaf", CEFR: "A1", CEFRSource: "octanove",
		IPA:    &lexicon.IPA{UK: "/liːf/"},
		Tags:   []string{"common", "nature"},
		Senses: []lexicon.Sense{{POS: "n", ZH: "叶子", EN: "a flat, green part"}, {POS: "v", ZH: "翻阅"}},
		Examples: []lexicon.Example{
			{EN: `A "green" leaf.`, ZH: "一片绿叶。"},
			{EN: "Another example"},
		},
	}
	header := []string{"word", "ipa_uk", "ipa_us", "cefr", "pos", "zh_def", "en_def", "tags", "example_en", "example_zh", "cefr_source"}
	row := []string{"leaf", "/liːf/", "", "A1", "n", "叶子", "a flat, green part", "common|nature", `A "green" leaf.`, "一片绿叶。", "octanove"}
	tests := []struct {
		name string
		data any
		want [][]string
	}{
		{name: "word_value", data: word, want: [][]string{header, row}},
		{
			name: "missing_senses_examples_and_ipa",
			data: []lexicon.Word{word, {Word: "branch"}},
			want: [][]string{header, row, {"branch", "", "", "", "", "", "", "", "", "", ""}},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			body := renderBody(t, formatter.FormatCSV, tc.data, "text/csv; charset=utf-8")
			got, err := csv.NewReader(strings.NewReader(body)).ReadAll()
			if err != nil {
				t.Fatalf("ReadAll(Render(csv, %s)) error = %v, want nil", tc.name, err)
			}
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("Render(csv, %s) rows = %q, want %q (-want +got):\n%s", tc.name, got, tc.want, diff)
			}
		})
	}
}

type failingCSVWriter struct {
	*httptest.ResponseRecorder
	err error
}

func (w failingCSVWriter) Write([]byte) (int, error) { return 0, w.err }

func TestRenderCSVPropagatesRowWriteErrors(t *testing.T) {
	// Force a destination write during row encoding, before the final flush.
	long := strings.Repeat("a", 16*1024)
	cause := errors.New("cannot write CSV")
	for name, data := range map[string]any{
		"words":   []lexicon.Word{{Word: long}},
		"history": []lexicon.DailyEdition{{Word: lexicon.Word{Word: long}}},
		"quotes":  []lexicon.Quote{{EN: long}},
	} {
		t.Run(name, func(t *testing.T) {
			w := failingCSVWriter{ResponseRecorder: httptest.NewRecorder(), err: cause}
			err := formatter.Render(w, formatter.FormatCSV, lexicon.Envelope{Data: data}, formatter.Options{})
			if !errors.Is(err, cause) {
				t.Errorf("Render(csv, %s) error = %v, want %v", name, err, cause)
			}
		})
	}
}

func TestRenderCSVReturnsFlushError(t *testing.T) {
	// A short record stays buffered in csv.Writer until the final flush.
	cause := errors.New("cannot flush CSV")
	w := failingCSVWriter{ResponseRecorder: httptest.NewRecorder(), err: cause}
	err := formatter.Render(w, formatter.FormatCSV, lexicon.Envelope{Data: lexicon.Word{Word: "leaf"}}, formatter.Options{})
	if !errors.Is(err, cause) {
		t.Errorf("Render(csv, short word) error = %v, want %v", err, cause)
	}
}

func TestRenderMarkdownSeparatesEntries(t *testing.T) {
	word := lexicon.Word{Word: "spring", CEFR: "A2", Senses: []lexicon.Sense{{POS: "n", ZH: "春天"}}}
	tests := []struct {
		name string
		data any
		want string
	}{
		{
			name: "words",
			data: []lexicon.Word{word, {Word: "summer"}},
			want: "**spring** `A2`\n- *n.* 春天\n\n**summer**\n",
		},
		{
			name: "daily_history",
			data: []lexicon.DailyEdition{
				{
					Date: "2026-11-29", ServerTZ: "UTC", Word: word,
					Quote: lexicon.Quote{EN: "Make haste slowly.", ZH: "欲速则不达。", Author: "Proverb", Attribution: "Public domain"},
				},
				{
					Date: "2026-11-28", ServerTZ: "UTC", Word: lexicon.Word{Word: "summer"},
					Quote: lexicon.Quote{EN: "Know thyself.", ZH: "认识你自己。", Author: "Delphic maxim", Attribution: "Public domain"},
				},
			},
			want: "### Daily English · 2026\\-11\\-29 (UTC)\n\n**spring** `A2`\n- *n.* 春天\n" +
				"\n> \"Make haste slowly\\.\" — **Proverb**  \n> 欲速则不达。  \n> *Public domain*\n" +
				"\n\n### Daily English · 2026\\-11\\-28 (UTC)\n\n**summer**\n" +
				"\n> \"Know thyself\\.\" — **Delphic maxim**  \n> 认识你自己。  \n> *Public domain*\n",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := renderBody(t, formatter.FormatMarkdown, tc.data, "text/markdown; charset=utf-8")
			if got != tc.want {
				t.Errorf("Render(markdown, %s) = %q, want %q", tc.name, got, tc.want)
			}
		})
	}
}

func TestRenderSVGQuoteFitsRuneLimit(t *testing.T) {
	tests := []struct {
		name  string
		quote string
		want  string
	}{
		{name: "line_break", quote: "知行\n合一", want: "知行 合一"},
		{name: "at_limit", quote: strings.Repeat("字", 64), want: strings.Repeat("字", 64)},
		{name: "above_limit", quote: strings.Repeat("字", 62) + "\n天地", want: strings.Repeat("字", 62) + " …"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			body := renderBody(t, formatter.FormatSVG, []lexicon.Quote{{EN: tc.quote}}, "image/svg+xml; charset=utf-8")
			want := ">“" + tc.want + "”</text>"
			if !strings.Contains(body, want) {
				t.Errorf("Render(svg, quote=%q) = %q, want quote text %q", tc.quote, body, want)
			}
		})
	}
}

func TestRenderSVGReplacesInvalidXMLCharacters(t *testing.T) {
	corpus := "x\x00\x1b\ufffe\uffff" + string([]byte{0xed, 0xa0, 0x80}) + "<b>\t\n\r"
	body := renderBody(t, formatter.FormatSVG, &lexicon.Word{Word: corpus}, "image/svg+xml; charset=utf-8")
	var doc struct {
		XMLName xml.Name
		Labels  []string `xml:"text"`
	}
	if err := xml.Unmarshal([]byte(body), &doc); err != nil {
		t.Fatalf("SVG is not XML: %v", err)
	}
	if doc.XMLName.Local != "svg" || len(doc.Labels) == 0 || !strings.Contains(doc.Labels[0], "x�") ||
		!strings.Contains(doc.Labels[0], "<b>\t\n\r") || strings.Contains(body, "<b>") {
		t.Errorf("SVG did not safely encode the title: %q", doc.Labels)
	}
}

func TestRenderTextRemovesCorpusControls(t *testing.T) {
	body := renderBody(t, formatter.FormatText, lexicon.Word{
		Word:   "net\u009bwork\x7f",
		Senses: []lexicon.Sense{{POS: "n", EN: "line\r\nnext\t!\x00\x1b"}},
	}, "text/plain; charset=utf-8")
	if want := "network\n  n.  | line\nnext\t!\n"; body != want {
		t.Errorf("text = %q, want %q", body, want)
	}
}

func TestRenderMarkdownEscapesCorpus(t *testing.T) {
	body := renderBody(t, formatter.FormatMarkdown, &lexicon.Word{
		Word:     "[label](uri)",
		IPA:      &lexicon.IPA{UK: "/ipa/"},
		Senses:   []lexicon.Sense{{POS: "n", EN: "prefix\n# heading\n<div>literal</div>"}},
		Examples: []lexicon.Example{{EN: "*text*", Attribution: "a|b"}},
	}, "text/markdown; charset=utf-8")
	for _, want := range []string{
		`**\[label\]\(uri\)** \/ipa\/`,
		`prefix \# heading &lt;div&gt;literal&lt;\/div&gt;`,
		`\*text\* /  *(a\|b)*`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("markdown = %q, want substring %q", body, want)
		}
	}
}

func TestMarkdownKeepsControlOnlyFieldsFromEmittingDelimiters(t *testing.T) {
	body := renderBody(t, formatter.FormatMarkdown, &lexicon.Word{
		Word: "\n\x00", CEFR: "\x00",
	}, "text/markdown; charset=utf-8")
	if body != "\n" {
		t.Errorf("markdown = %q, want no emphasis or code delimiters", body)
	}
	body = renderBody(t, formatter.FormatMarkdown, &lexicon.Word{
		Word: "\tword\n", CEFR: " A``2 ",
	}, "text/markdown; charset=utf-8")
	if want := "**word** ```  A``2  ```\n"; body != want {
		t.Errorf("markdown = %q, want %q", body, want)
	}
}
