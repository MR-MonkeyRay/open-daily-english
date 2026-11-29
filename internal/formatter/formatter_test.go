package formatter_test

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

func TestResolve(t *testing.T) {
	tests := []struct {
		name    string
		target  string
		pathExt string
		accept  string
		want    string
		wantErr error
	}{
		{
			name:   "query_format_overrides_accept",
			target: "/api/v1/daily?format=csv",
			accept: "application/json",
			want:   formatter.FormatCSV,
		},
		{
			name:    "path_extension_takes_highest_priority",
			target:  "/api/v1/daily?format=text",
			pathExt: ".svg",
			accept:  "application/json",
			want:    formatter.FormatSVG,
		},
		{
			name:   "accept_header_markdown",
			target: "/api/v1/daily",
			accept: "text/markdown; q=0.9, application/json; q=0.8",
			want:   formatter.FormatMarkdown,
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
			got, err := formatter.Resolve(req, tc.pathExt, nil)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("Resolve(%q) error = %v, want errors.Is(_, %v)", tc.target, err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("Resolve(%q) unexpected error: %v", tc.target, err)
			}
			if got != tc.want {
				t.Errorf("Resolve(%q) = %q, want %q", tc.target, got, tc.want)
			}
		})
	}
}

func TestRenderSecurityEscaping(t *testing.T) {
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

	t.Run("csv_formula_injection_prefixed", func(t *testing.T) {
		rec := httptest.NewRecorder()
		if err := formatter.Render(rec, formatter.FormatCSV, env, formatter.Options{}); err != nil {
			t.Fatalf("Render(csv) unexpected error: %v", err)
		}
		got := rec.Body.String()
		if !strings.Contains(got, "'=cmd|") || !strings.Contains(got, "'+dangerous") {
			t.Errorf("Render(csv) = %q, want formula cells prefixed with single quote", got)
		}
	})

	t.Run("svg_and_js_escape_script_tags", func(t *testing.T) {
		recSVG := httptest.NewRecorder()
		if err := formatter.Render(recSVG, formatter.FormatSVG, env, formatter.Options{Theme: "dark"}); err != nil {
			t.Fatalf("Render(svg) unexpected error: %v", err)
		}
		if got := recSVG.Body.String(); strings.Contains(got, "<script>") {
			t.Errorf("Render(svg) contained unescaped <script>: %q", got)
		}
		if gotVary := recSVG.Header().Get("Vary"); gotVary != "Accept" {
			t.Errorf("Render(svg) Header[Vary] = %q, want %q", gotVary, "Accept")
		}

		recJS := httptest.NewRecorder()
		if err := formatter.Render(recJS, formatter.FormatJS, env, formatter.Options{Selector: "#target"}); err != nil {
			t.Fatalf("Render(js) unexpected error: %v", err)
		}
		if got := recJS.Body.String(); strings.Contains(got, "<script>") || !strings.Contains(got, "textContent") {
			t.Errorf("Render(js) = %q, want JSON-escaped textContent assignment", got)
		}
	})
}
