package formatter_test

import (
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

func TestNormalize(t *testing.T) {
	tests := []struct {
		input string
		want  string
	}{
		{input: "JSON", want: formatter.FormatJSON},
		{input: " text ", want: formatter.FormatText},
		{input: ".TXT", want: formatter.FormatText},
		{input: "plain", want: formatter.FormatText},
		{input: ".CSV", want: formatter.FormatCSV},
		{input: "xml", want: formatter.FormatXML},
		{input: "yaml", want: formatter.FormatYAML},
		{input: ".YML", want: formatter.FormatYAML},
		{input: "markdown", want: formatter.FormatMarkdown},
		{input: ".MD", want: formatter.FormatMarkdown},
		{input: "svg", want: formatter.FormatSVG},
		{input: "js", want: formatter.FormatJS},
		{input: " JavaScript ", want: formatter.FormatJS},
		{input: ".protobuf"},
		{input: " . "},
	}
	for _, tc := range tests {
		t.Run(tc.input, func(t *testing.T) {
			got, ok := formatter.Normalize(tc.input)
			if wantOK := tc.want != ""; got != tc.want || ok != wantOK {
				t.Errorf("Normalize(%q) = (%q, %t), want (%q, %t)", tc.input, got, ok, tc.want, wantOK)
			}
		})
	}
}

func TestResolve(t *testing.T) {
	tests := []struct {
		name    string
		target  string
		pathExt string
		accept  string
		allowed map[string]bool
		want    string
		wantErr error
		wantMsg string
	}{
		{
			name:   "query_format_overrides_accept",
			target: "/api/v1/daily?format=yaml",
			accept: "text/csv",
			want:   formatter.FormatYAML,
		},
		{
			name:    "path_extension_overrides_query_and_accept",
			target:  "/api/v1/daily?format=yaml",
			pathExt: ".svg",
			accept:  "application/json",
			want:    formatter.FormatSVG,
		},
		{
			name:    "invalid_path_extension_does_not_fall_back_to_query",
			target:  "/api/v1/daily?format=yaml",
			pathExt: ".protobuf",
			wantErr: formatter.ErrUnsupportedFormat,
			wantMsg: `unsupported format parameter: ".protobuf"`,
		},
		{
			name:   "weighted_accept_picks_highest_q",
			target: "/api/v1/daily",
			accept: "text/csv;q=0.4, text/markdown;q=0.9, application/xml;q=0.7",
			want:   formatter.FormatMarkdown,
		},
		{
			name:   "wildcard_accept_defaults_to_json",
			target: "/api/v1/daily",
			accept: "*/*",
			want:   formatter.FormatJSON,
		},
		{
			name:   "blank_accept_and_empty_format_default_to_json",
			target: "/api/v1/daily?format=",
			accept: " \t ",
			want:   formatter.FormatJSON,
		},
		{
			name:   "invalid_weights_and_zero_are_skipped",
			target: "/api/v1/daily",
			accept: "image/svg+xml;q=bogus, application/json;q=-0.1, text/csv;q=1.1, text/xml;q=0, TEXT/PLAIN; charset=UTF-8; Q = 0.4",
			want:   formatter.FormatText,
		},
		{
			name:   "allowed_formats_filter_weighted_choices",
			target: "/api/v1/daily",
			accept: "text/csv, text/yaml;q=0.7, application/json;q=0.7",
			allowed: map[string]bool{
				formatter.FormatJSON: true,
				formatter.FormatYAML: true,
			},
			want: formatter.FormatYAML,
		},
		{
			name:   "zero_weight_does_not_exclude_wildcard",
			target: "/api/v1/daily",
			accept: "application/json;q=0, */*;q=1",
			want:   formatter.FormatJSON,
		},
		{
			name:   "svg_accept",
			target: "/api/v1/daily",
			accept: "image/svg+xml",
			want:   formatter.FormatSVG,
		},
		{
			name:   "javascript_accept",
			target: "/api/v1/daily",
			accept: "application/javascript",
			want:   formatter.FormatJS,
		},
		{
			name:    "all_supported_representations_excluded",
			target:  "/api/v1/daily",
			accept:  "application/json;q=0, text/plain",
			allowed: map[string]bool{formatter.FormatJSON: true},
			wantErr: formatter.ErrNotAcceptable,
			wantMsg: "requested accept media type is not supported",
		},
		{
			name:    "disallowed_format_on_endpoint_returns_unsupported",
			target:  "/api/v1/meta?format=svg",
			allowed: map[string]bool{"json": true, "yaml": true},
			wantErr: formatter.ErrUnsupportedFormat,
		},
		{
			name:    "invalid_format_param_returns_unsupported",
			target:  "/api/v1/daily?format=protobuf",
			wantErr: formatter.ErrUnsupportedFormat,
		},
		{
			name:    "unsupported_accept_returns_not_acceptable",
			target:  "/api/v1/daily",
			accept:  "image/png",
			wantErr: formatter.ErrNotAcceptable,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.target, nil)
			if tc.accept != "" {
				req.Header.Set("Accept", tc.accept)
			}
			got, err := formatter.Resolve(req, req.URL.Query().Get("format"), tc.pathExt, tc.allowed)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("Resolve(%q, %q, Accept=%q) error = %v, want %v", tc.target, tc.pathExt, tc.accept, err, tc.wantErr)
			}
			if tc.wantMsg != "" && err.Error() != tc.wantMsg {
				t.Errorf("Resolve(%q, %q, Accept=%q) error = %q, want %q", tc.target, tc.pathExt, tc.accept, err, tc.wantMsg)
			}
			if got != tc.want {
				t.Errorf("Resolve(%q, %q, Accept=%q) = %q, want %q", tc.target, tc.pathExt, tc.accept, got, tc.want)
			}
		})
	}
}

func TestRenderAllFormatsAndPayloads(t *testing.T) {
	word := lexicon.Word{
		ID:         7,
		Word:       "serendipity",
		IPA:        &lexicon.IPA{UK: "/ˌser.ənˈdɪp.ə.ti/", US: "/ˌser.ənˈdɪp.ə.t̬i/"},
		CEFR:       "C1",
		CEFRSource: "octanove",
		Senses:     []lexicon.Sense{{POS: "n", ZH: "机缘巧合", EN: "happy chance"}},
		Examples: []lexicon.Example{{
			EN: "Pure serendipity.", ZH: "纯属机缘。", Source: "tatoeba", Attribution: "CC BY", License: "CC-BY-2.0-FR",
		}},
	}
	quote := lexicon.Quote{
		ID: 3, EN: "Stay hungry, stay foolish.", ZH: "求知若饥，虚心若愚。",
		Author: "Whole Earth Catalog", Category: "wisdom", Source: "wikiquote", Attribution: "CC BY-SA", License: "CC-BY-SA-4.0",
	}
	daily := lexicon.DailyEdition{Date: "2026-11-29", ServerTZ: "Asia/Shanghai", Word: word, Quote: quote}
	meta := lexicon.ResponseMeta{DatasetVersion: 2, ServerDate: "2026-11-29", ServerTimezone: "Asia/Shanghai", UTCOffset: "+08:00"}

	payloads := []struct {
		name string
		data any
	}{
		{name: "daily_ptr", data: &daily},
		{name: "daily_slice", data: []lexicon.DailyEdition{daily}},
		{name: "word_ptr", data: &word},
		{name: "word_slice", data: []lexicon.Word{word}},
		{name: "quote_slice", data: []lexicon.Quote{quote}},
	}

	for _, p := range payloads {
		for _, fmtName := range formatter.AllFormats {
			if p.name == "daily_slice" && (fmtName == formatter.FormatText || fmtName == formatter.FormatSVG || fmtName == formatter.FormatJS) {
				continue
			}
			t.Run(p.name+"_"+fmtName, func(t *testing.T) {
				rec := httptest.NewRecorder()
				err := formatter.Render(rec, fmtName, lexicon.Envelope{Data: p.data, Meta: meta}, formatter.Options{
					Theme:    "light",
					Selector: "#ode-mount",
				})
				if err != nil {
					t.Fatalf("Render(%s, %s) unexpected error: %v", p.name, fmtName, err)
				}
				if rec.Body.Len() == 0 {
					t.Errorf("Render(%s, %s) produced empty body", p.name, fmtName)
				}
				if gotVary := rec.Header().Get("Vary"); gotVary != "Accept" {
					t.Errorf("Header[Vary] = %q, want Accept", gotVary)
				}
				if p.name != "quote_slice" && !strings.Contains(rec.Body.String(), "octanove") {
					t.Errorf("%s representation missing CEFR source: %s", p.name, rec.Body)
				}
				if fmtName == formatter.FormatCSV && p.name != "quote_slice" {
					rows, err := csv.NewReader(rec.Body).ReadAll()
					if err != nil || len(rows) != 2 {
						t.Fatalf("reading CSV yielded %d rows, err = %v; want 2 rows", len(rows), err)
					}
					last := len(rows[0]) - 1
					if rows[0][last] != "cefr_source" || rows[1][last] != "octanove" {
						t.Errorf("last CSV column = (%q, %q), want (cefr_source, octanove)", rows[0][last], rows[1][last])
					}
				}
			})
		}
	}
}

func TestRenderOmitsUnknownCEFRSource(t *testing.T) {
	env := lexicon.Envelope{Data: &lexicon.Word{ID: 1, Word: "legacy", CEFR: "A1"}}
	for _, format := range []string{formatter.FormatJSON, formatter.FormatXML, formatter.FormatYAML} {
		t.Run(format, func(t *testing.T) {
			rec := httptest.NewRecorder()
			if err := formatter.Render(rec, format, env, formatter.Options{}); err != nil {
				t.Fatalf("Render(%s) failed: %v", format, err)
			}
			if got := rec.Body.String(); strings.Contains(got, "cefr_source") || !strings.Contains(got, "A1") {
				t.Errorf("Render(%s) = %q, want legacy CEFR level without source", format, got)
			}
		})
	}
}

type failingYAMLValue struct{ err error }

func (v failingYAMLValue) MarshalYAML() (any, error) { return nil, v.err }

func TestRenderPreservesEncodingErrors(t *testing.T) {
	t.Run("YAML", func(t *testing.T) {
		cause := errors.New("cannot marshal test payload")
		env := lexicon.Envelope{Data: failingYAMLValue{err: cause}}
		err := formatter.Render(httptest.NewRecorder(), formatter.FormatYAML, env, formatter.Options{})
		if !errors.Is(err, cause) || !strings.HasPrefix(err.Error(), "marshal yaml: ") {
			t.Errorf("Render(yaml) = %v, want wrapped YAML marshal error", err)
		}
	})
	t.Run("XML", func(t *testing.T) {
		env := lexicon.Envelope{Data: map[string]string{"key": "value"}}
		err := formatter.Render(httptest.NewRecorder(), formatter.FormatXML, env, formatter.Options{})
		var cause *xml.UnsupportedTypeError
		if !errors.As(err, &cause) || !strings.HasPrefix(err.Error(), "encode xml: ") {
			t.Errorf("Render(xml) = %v, want wrapped *xml.UnsupportedTypeError", err)
		}
	})
}

func TestRenderSecurityEscapingAndProblemDetails(t *testing.T) {
	env := lexicon.Envelope{
		Data: []lexicon.Word{
			{
				ID:   1,
				Word: "=cmd|' /C calc'!A0",
				CEFR: "C1",
				Senses: []lexicon.Sense{
					{POS: "n", ZH: "<script>alert(1)</script>", EN: "+dangerous"},
				},
			},
		},
	}

	recCSV := httptest.NewRecorder()
	if err := formatter.Render(recCSV, formatter.FormatCSV, env, formatter.Options{}); err != nil {
		t.Fatalf("Render(csv) failed: %v", err)
	}
	if got := recCSV.Body.String(); !strings.Contains(got, "'=cmd|") || !strings.Contains(got, "'+dangerous") {
		t.Errorf("Render(csv) = %q, want formula cells prefixed with single quote", got)
	}

	recSVG := httptest.NewRecorder()
	if err := formatter.Render(recSVG, formatter.FormatSVG, env, formatter.Options{Theme: "dark"}); err != nil {
		t.Fatalf("Render(svg) failed: %v", err)
	}
	if got := recSVG.Body.String(); strings.Contains(got, "<script>") {
		t.Errorf("Render(svg) contained unescaped <script>: %q", got)
	}

	recJS := httptest.NewRecorder()
	if err := formatter.Render(recJS, formatter.FormatJS, env, formatter.Options{}); err != nil {
		t.Fatalf("Render(js) failed: %v", err)
	}
	if got := recJS.Body.String(); strings.Contains(got, "<script>") || !strings.Contains(got, ".open-daily-english") || !strings.Contains(got, "textContent") {
		t.Errorf("Render(js without selector) = %q, want safe fallback script", got)
	}

	probRec := httptest.NewRecorder()
	formatter.WriteProblem(probRec, http.StatusBadRequest, "Invalid Input", "bad query param")
	if probRec.Code != http.StatusBadRequest {
		t.Errorf("WriteProblem status = %d, want 400", probRec.Code)
	}
	var pd lexicon.ProblemDetails
	if err := json.Unmarshal(probRec.Body.Bytes(), &pd); err != nil || pd.Type != "about:blank" || pd.Status != 400 || pd.Title != "Invalid Input" {
		t.Errorf("WriteProblem body = %+v (err=%v)", pd, err)
	}
}

func FuzzResolve(f *testing.F) {
	f.Add("format=yaml", "", "text/csv", false)
	f.Add("", ".svg", "application/json", false)
	f.Add("", "", "text/csv;q=0.4, text/markdown;q=0.9, application/xml;q=0.7", false)
	f.Add("", "", "*/*", false)
	f.Add("format=svg", "", "", true)
	f.Add("format=protobuf", "", "", false)
	f.Add("", "", "image/png", false)
	f.Add("", "", "", false)

	all := make(map[string]bool, len(formatter.AllFormats))
	for _, format := range formatter.AllFormats {
		all[format] = true
	}
	meta := map[string]bool{formatter.FormatJSON: true, formatter.FormatYAML: true}

	f.Fuzz(func(t *testing.T, rawQuery, pathExt, accept string, metaOnly bool) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/daily", nil)
		req.URL.RawQuery = rawQuery
		req.Header.Set("Accept", accept)

		allowed := all
		if metaOnly {
			allowed = meta
		}
		got, err := formatter.Resolve(req, req.URL.Query().Get("format"), pathExt, allowed)
		switch {
		case pathExt == "" && req.URL.Query().Get("format") == "" && strings.TrimSpace(accept) == "":
			if got != formatter.FormatJSON || err != nil {
				t.Fatalf("Resolve without preferences = (%q, %v), want JSON fallback", got, err)
			}
		case err == nil:
			if !allowed[got] {
				t.Fatalf("Resolve returned unsupported format %q", got)
			}
		default:
			if got != "" || (!errors.Is(err, formatter.ErrUnsupportedFormat) && !errors.Is(err, formatter.ErrNotAcceptable)) {
				t.Fatalf("Resolve = (%q, %v), want empty format and a negotiation error", got, err)
			}
		}
	})
}

func TestResolveMultipleAcceptFields(t *testing.T) {
	for _, tc := range []struct {
		name   string
		fields []string
		want   string
	}{
		{"weighted", []string{"application/json;q=0.1", "text/plain;q=0.9"}, formatter.FormatText},
		{"all blank", []string{"", " \t"}, formatter.FormatJSON},
		{"leading blank", []string{"", "text/plain"}, formatter.FormatText},
		{"wildcard after rejection", []string{"application/json;q=0", "*/*;q=0.1"}, formatter.FormatJSON},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			for _, field := range tc.fields {
				req.Header.Add("Accept", field)
			}
			got, err := formatter.Resolve(req, "", "", nil)
			if err != nil || got != tc.want {
				t.Errorf("Resolve(%v) = (%q, %v), want %q", tc.fields, got, err, tc.want)
			}
		})
	}
}
