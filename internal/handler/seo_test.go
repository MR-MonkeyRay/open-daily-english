package handler_test

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
)

const testSEOShell = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <!--ode:head-->
    <title>Open Daily English</title>
    <!--/ode:head-->
    <script type="module" src="/assets/index-abc.js"></script>
  </head>
  <body>
    <div id="app"><!--ode:body--></div>
  </body>
</html>
`

type mutableClock struct {
	now time.Time
	tz  string
}

func (c *mutableClock) Now() time.Time       { return c.now }
func (c *mutableClock) TimezoneName() string { return c.tz }

func staticShellFetcher(html string) func(context.Context) ([]byte, error) {
	return func(context.Context) ([]byte, error) {
		return []byte(html), nil
	}
}

func extractJSONLD(t *testing.T, html string) string {
	t.Helper()
	const startTag = `<script type="application/ld+json">`
	const endTag = `</script>`
	i := strings.Index(html, startTag)
	if i < 0 {
		t.Fatalf("missing JSON-LD script tag in:\n%s", html)
	}
	rest := html[i+len(startTag):]
	j := strings.Index(rest, endTag)
	if j < 0 {
		t.Fatalf("unterminated JSON-LD script tag in:\n%s", html)
	}
	return rest[:j]
}

func TestWordPageRenderAndNegotiation(t *testing.T) {
	st := newMemStore()
	st.words[2] = lexicon.Word{
		ID:   2,
		Word: "and/or",
		IPA:  &lexicon.IPA{UK: "/ændɔː/", US: "/ændɔːr/"},
		CEFR: "B2",
		Senses: []lexicon.Sense{
			{POS: "conj", ZH: "和/或", EN: "used to link alternatives"},
		},
	}
	st.words[3] = lexicon.Word{
		ID:   3,
		Word: "xss</script><img",
		Senses: []lexicon.Sense{
			{POS: "n", ZH: "测试</script><b>标签</b>", EN: "a <test> & \"quote\""},
		},
	}

	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}

	t.Run("200_with_base_url", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOBaseURL:      "https://ode.example.com",
			SEOOGImageURL:   "https://ode.example.com/og-image.png",
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		rec := get(mux, "/word/serendipity?utm_source=test")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /word/serendipity = %d, want 200; body=%s", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
			t.Errorf("Content-Type = %q", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=600" {
			t.Errorf("Cache-Control = %q", got)
		}
		tag := rec.Header().Get("ETag")
		if !strings.HasPrefix(tag, `"`) || !strings.HasSuffix(tag, `"`) {
			t.Errorf("ETag = %q, want strong ETag", tag)
		}
		if got := rec.Header().Get("Vary"); got != "Accept-Encoding" {
			t.Errorf("Vary = %q, want Accept-Encoding", got)
		}

		body := rec.Body.String()
		for _, want := range []string{
			`<title>serendipity — 释义、音标与例句 | Open Daily English</title>`,
			`<meta name="keywords" content="serendipity,serendipity 意思,serendipity 音标,serendipity 例句,英语单词">`,
			`<link rel="canonical" href="https://ode.example.com/word/serendipity">`,
			`<meta property="og:url" content="https://ode.example.com/word/serendipity">`,
			`<meta property="og:image" content="https://ode.example.com/og-image.png">`,
			`<meta name="twitter:card" content="summary_large_image">`,
			`<article class="ode-ssr ode-ssr-word"`,
			`<h1>serendipity</h1>`,
			`UK /ˌser.ənˈdɪp.ə.ti/`,
			`US /ˌser.ənˈdɪp.ə.t̬i/`,
			`src="/assets/index-abc.js"`,
		} {
			if !strings.Contains(body, want) {
				t.Errorf("body missing %q", want)
			}
		}
		if strings.Contains(body, `UK //`) || strings.Contains(body, `US //`) {
			t.Error("IPA must not be wrapped in duplicate slashes")
		}
		if strings.Contains(body, `style="`) {
			t.Error("rendered HTML must not contain inline style attributes (violates CSP)")
		}
		if strings.Contains(body, `name="robots" content="noindex"`) {
			t.Error("200 word page must not have noindex")
		}

		rawLD := extractJSONLD(t, body)
		var ld struct {
			Context string            `json:"@context"`
			Graph   []json.RawMessage `json:"@graph"`
		}
		if err := json.Unmarshal([]byte(rawLD), &ld); err != nil {
			t.Fatalf("JSON-LD is not valid JSON: %v\nraw: %s", err, rawLD)
		}
		if ld.Context != "https://schema.org" || len(ld.Graph) != 2 {
			t.Fatalf("JSON-LD = %+v, want @context schema.org and 2 @graph nodes", ld)
		}
		var term struct {
			Type        string `json:"@type"`
			Name        string `json:"name"`
			Description string `json:"description"`
			InLanguage  string `json:"inLanguage"`
			URL         string `json:"url"`
		}
		if err := json.Unmarshal(ld.Graph[0], &term); err != nil {
			t.Fatalf("unmarshal DefinedTerm: %v", err)
		}
		if term.Type != "DefinedTerm" || term.Name != "serendipity" || term.InLanguage != "en" || term.URL != "https://ode.example.com/word/serendipity" {
			t.Errorf("DefinedTerm = %+v", term)
		}
		if strings.Contains(term.Description, "//") {
			t.Errorf("JSON-LD description contains duplicate slashes: %q", term.Description)
		}
		var crumb struct {
			Type            string `json:"@type"`
			ItemListElement []struct {
				Type     string `json:"@type"`
				Position int    `json:"position"`
				Name     string `json:"name"`
				Item     string `json:"item"`
			} `json:"itemListElement"`
		}
		if err := json.Unmarshal(ld.Graph[1], &crumb); err != nil {
			t.Fatalf("unmarshal BreadcrumbList: %v", err)
		}
		if crumb.Type != "BreadcrumbList" || len(crumb.ItemListElement) != 3 {
			t.Fatalf("BreadcrumbList = %+v", crumb)
		}
		wantCrumbs := []struct {
			pos  int
			name string
			item string
		}{
			{1, "首页", "https://ode.example.com/"},
			{2, "探索", "https://ode.example.com/explore"},
			{3, "serendipity", "https://ode.example.com/word/serendipity"},
		}
		for i, want := range wantCrumbs {
			got := crumb.ItemListElement[i]
			if got.Type != "ListItem" || got.Position != want.pos || got.Name != want.name || got.Item != want.item {
				t.Errorf("crumb[%d] = %+v, want %+v", i, got, want)
			}
		}

		// Conditional GET 304
		req304 := httptest.NewRequest(http.MethodGet, "/word/serendipity", nil)
		req304.Header.Set("If-None-Match", tag)
		rec304 := httptest.NewRecorder()
		mux.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
			t.Errorf("conditional GET = (%d, %d bytes), want 304 empty", rec304.Code, rec304.Body.Len())
		}

		// HEAD
		reqHead := httptest.NewRequest(http.MethodHead, "/word/serendipity", nil)
		recHead := httptest.NewRecorder()
		mux.ServeHTTP(recHead, reqHead)
		if recHead.Code != http.StatusOK || recHead.Body.Len() != 0 || recHead.Header().Get("ETag") != tag {
			t.Errorf("HEAD = (%d, %d bytes, %q)", recHead.Code, recHead.Body.Len(), recHead.Header().Get("ETag"))
		}
	})

	t.Run("200_without_base_url_uses_relative_canonical", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		rec := get(mux, "/word/serendipity")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET = %d, want 200", rec.Code)
		}
		body := rec.Body.String()
		if !strings.Contains(body, `<link rel="canonical" href="/word/serendipity">`) {
			t.Errorf("expected relative canonical, got:\n%s", body)
		}
		if strings.Contains(body, `property="og:url"`) {
			t.Error("og:url must be omitted when base_url is empty")
		}
		if strings.Contains(body, `property="og:image"`) {
			t.Error("og:image must be omitted when og_image_url is empty")
		}
		if !strings.Contains(body, `<meta name="twitter:card" content="summary">`) {
			t.Error("twitter:card must default to summary when og_image_url is empty")
		}
		rawLD := extractJSONLD(t, body)
		var ld struct {
			Graph []json.RawMessage `json:"@graph"`
		}
		if err := json.Unmarshal([]byte(rawLD), &ld); err != nil || len(ld.Graph) != 2 {
			t.Fatalf("JSON-LD parse failed: err=%v len=%d", err, len(ld.Graph))
		}
		var crumb struct {
			ItemListElement []struct {
				Item string `json:"item"`
			} `json:"itemListElement"`
		}
		if err := json.Unmarshal(ld.Graph[1], &crumb); err != nil {
			t.Fatalf("unmarshal BreadcrumbList: %v", err)
		}
		wantItems := []string{"/", "/explore", "/word/serendipity"}
		if len(crumb.ItemListElement) != len(wantItems) {
			t.Fatalf("crumb len = %d, want %d", len(crumb.ItemListElement), len(wantItems))
		}
		for i, want := range wantItems {
			if crumb.ItemListElement[i].Item != want {
				t.Errorf("relative crumb[%d] = %q, want %q", i, crumb.ItemListElement[i].Item, want)
			}
		}
	})

	t.Run("slash_word_encoded_in_path", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		rec := get(mux, "/word/and%2For")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /word/and%%2For = %d, want 200; body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), `<h1>and/or</h1>`) {
			t.Errorf("expected and/or heading, got:\n%s", rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), `<link rel="canonical" href="/word/and%2For">`) {
			t.Errorf("expected encoded canonical, got:\n%s", rec.Body.String())
		}
	})

	t.Run("escapes_html_and_jsonld_angle_brackets", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		rec := get(mux, "/word/xss%3C%2Fscript%3E%3Cimg")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET = %d, want 200", rec.Code)
		}
		body := rec.Body.String()
		rawLD := extractJSONLD(t, body)
		if strings.Contains(rawLD, "<") {
			t.Errorf("JSON-LD contains unescaped '<': %s", rawLD)
		}
		if !strings.Contains(rawLD, `\u003c/script\u003e`) {
			t.Errorf("JSON-LD missing \\u003c escape: %s", rawLD)
		}
		var parsed map[string]any
		if err := json.Unmarshal([]byte(rawLD), &parsed); err != nil {
			t.Fatalf("JSON-LD failed to parse: %v\nraw: %s", err, rawLD)
		}
		if !strings.Contains(body, `<h1>xss&lt;/script&gt;&lt;img</h1>`) {
			t.Errorf("HTML body did not escape headword:\n%s", body)
		}
	})

	t.Run("case_variant_301_redirect", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		rec := get(mux, "/word/Serendipity")
		if rec.Code != http.StatusMovedPermanently {
			t.Fatalf("GET /word/Serendipity = %d, want 301", rec.Code)
		}
		if got := rec.Header().Get("Location"); got != "/word/serendipity" {
			t.Errorf("Location = %q, want /word/serendipity", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=600" {
			t.Errorf("Cache-Control = %q, want public, max-age=600", got)
		}
	})

	t.Run("trailing_slash_301_redirect", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		for _, tc := range []struct {
			path string
			want string
		}{
			{"/word/serendipity/", "/word/serendipity"},
			{"/word/and%2For/", "/word/and%2For"},
			{"/word/%20/", "/explore"},
			{"/word/%FF%FE/", "/explore"},
		} {
			rec := get(mux, tc.path)
			if rec.Code != http.StatusMovedPermanently {
				t.Errorf("GET %s = %d, want 301", tc.path, rec.Code)
			}
			if got := rec.Header().Get("Location"); got != tc.want {
				t.Errorf("GET %s Location = %q, want %q", tc.path, got, tc.want)
			}
			if got := rec.Header().Get("Cache-Control"); got != "public, max-age=600" {
				t.Errorf("GET %s Cache-Control = %q, want public, max-age=600", tc.path, got)
			}
		}
	})

	t.Run("unknown_word_404_with_noindex", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOOGImageURL:   "https://ode.example.com/og-image.png",
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		rec := get(mux, "/word/nonexistentword")
		if rec.Code != http.StatusNotFound {
			t.Fatalf("GET unknown = %d, want 404", rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=600" {
			t.Errorf("Cache-Control = %q", got)
		}
		body := rec.Body.String()
		if !strings.Contains(body, `<meta name="robots" content="noindex">`) {
			t.Error("404 word page must include noindex")
		}
		if strings.Contains(body, `name="keywords"`) {
			t.Error("404 word page must omit keywords")
		}
		if strings.Contains(body, `property="og:image"`) {
			t.Error("404 word page must omit og:image even when configured")
		}
		if !strings.Contains(body, `<meta name="twitter:card" content="summary">`) {
			t.Error("404 word page must use summary twitter:card")
		}
		if strings.Contains(body, `application/ld+json`) {
			t.Error("404 word page must omit JSON-LD")
		}
		if !strings.Contains(body, `词库中没有收录这个词。`) {
			t.Error("404 word page missing not-found copy")
		}
		tag := rec.Header().Get("ETag")
		if tag == "" {
			t.Fatal("404 word page missing ETag")
		}
		// RFC 9110 §13.1: preconditions are ignored for non-2xx responses.
		reqCond := httptest.NewRequest(http.MethodGet, "/word/nonexistentword", nil)
		reqCond.Header.Set("If-None-Match", tag)
		recCond := httptest.NewRecorder()
		mux.ServeHTTP(recCond, reqCond)
		if recCond.Code != http.StatusNotFound {
			t.Errorf("404 conditional GET = %d, want 404", recCond.Code)
		}
		reqHead := httptest.NewRequest(http.MethodHead, "/word/nonexistentword", nil)
		recHead := httptest.NewRecorder()
		mux.ServeHTTP(recHead, reqHead)
		if recHead.Code != http.StatusNotFound || recHead.Body.Len() != 0 {
			t.Errorf("404 HEAD = (%d, %d bytes), want 404 empty", recHead.Code, recHead.Body.Len())
		}
	})

	t.Run("validation_guards_db_error_caps_and_no_usage_stats", func(t *testing.T) {
		localSt := newMemStore()
		var senses []lexicon.Sense
		for i := range 10 {
			senses = append(senses, lexicon.Sense{POS: "n", ZH: fmt.Sprintf("义项%d", i+1)})
		}
		var examples []lexicon.Example
		for i := range 5 {
			examples = append(examples, lexicon.Example{EN: fmt.Sprintf("Example %d.", i+1), ZH: fmt.Sprintf("例句%d。", i+1)})
		}
		localSt.words[4] = lexicon.Word{ID: 4, Word: "verbose", Senses: senses, Examples: examples}

		usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
		mux := handler.New(localSt, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
			UsageStats:      usage,
		}).Routes()

		// Whitespace-only, >100B (including padded valid word), and invalid UTF-8 must 404 without hitting DB.
		beforeCalls := localSt.storeCalls.Load()
		for _, target := range []string{
			"/word/%20%20",
			"/word/" + strings.Repeat("a", 101),
			"/word/" + strings.Repeat("%20", 100) + "serendipity",
			"/word/%FF%FE",
		} {
			rec := get(mux, target)
			if rec.Code != http.StatusNotFound {
				t.Errorf("GET %q = %d, want 404", target, rec.Code)
			}
		}
		if localSt.storeCalls.Load() != beforeCalls {
			t.Errorf("invalid/oversized word paths hit DB: calls went from %d to %d", beforeCalls, localSt.storeCalls.Load())
		}

		// Senses capped at 8, examples capped at 3.
		rec := get(mux, "/word/verbose")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /word/verbose = %d, want 200", rec.Code)
		}
		body := rec.Body.String()
		if !strings.Contains(body, "义项8") || strings.Contains(body, "义项9") {
			t.Error("word page senses should be capped at 8")
		}
		if !strings.Contains(body, "Example 3.") || strings.Contains(body, "Example 4.") {
			t.Error("word page examples should be capped at 3")
		}

		// Word pages must not increment usage stats.
		if got := usage.Snapshot().TodayRequests(clk.Now()); got != 0 {
			t.Errorf("word page incremented usage stats: TodayRequests = %d, want 0", got)
		}

		// DB error -> 503.
		localSt.lookupErr = errors.New("db down")
		if recErr := get(mux, "/word/serendipity"); recErr.Code != http.StatusServiceUnavailable {
			t.Errorf("DB error = %d, want 503", recErr.Code)
		}

		// Unready dataset -> 503 on word page & sitemap, 200 on robots.txt.
		unreadyMux := handler.New(localSt, memSnapProvider{snap: nil}, clk, handler.Options{
			SEOBaseURL:      "https://ode.example.com",
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()
		if rec := get(unreadyMux, "/word/serendipity"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("unready /word/serendipity = %d, want 503", rec.Code)
		}
		if rec := get(unreadyMux, "/sitemap.xml"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("unready /sitemap.xml = %d, want 503", rec.Code)
		}
		if rec := get(unreadyMux, "/robots.txt"); rec.Code != http.StatusOK {
			t.Errorf("unready /robots.txt = %d, want 200", rec.Code)
		}
	})

	t.Run("shell_fetch_failure_returns_503", func(t *testing.T) {
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: func(context.Context) ([]byte, error) {
				return nil, errors.New("gateway down")
			},
		}).Routes()

		rec := get(mux, "/word/serendipity")
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("GET with shell error = %d, want 503", rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("503 Cache-Control = %q, want no-store", got)
		}
	})

	t.Run("missing_shell_markers_returns_unmodified_shell_200", func(t *testing.T) {
		plain := "<!doctype html><html><head><title>Plain</title></head><body><div id=\"app\"></div></body></html>"
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(plain),
		}).Routes()

		rec := get(mux, "/word/serendipity")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET with unmarked shell = %d, want 200", rec.Code)
		}
		if rec.Body.String() != plain {
			t.Errorf("expected unmodified shell, got %q", rec.Body.String())
		}
	})
}

func TestSEOShellHTTPCacheFallbackAndRevalidation(t *testing.T) {
	var mode atomic.Int32 // 0=200, 1=304, 2=500, 3=empty, 4=oversized
	var hits atomic.Int32
	shellSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch mode.Load() {
		case 0:
			w.Header().Set("ETag", `"shell-v1"`)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(testSEOShell))
		case 1:
			if r.Header.Get("If-None-Match") == `"shell-v1"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(testSEOShell))
		case 3:
			w.WriteHeader(http.StatusOK)
		case 4:
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(strings.Repeat("x", (1<<20)+10)))
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer shellSrv.Close()

	clk := &mutableClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
		SEOShellURL: shellSrv.URL,
	}).Routes()

	// 1st request populates cache
	if rec := get(mux, "/word/serendipity"); rec.Code != http.StatusOK {
		t.Fatalf("1st GET = %d, want 200", rec.Code)
	}
	if hits.Load() != 1 {
		t.Fatalf("hits = %d, want 1", hits.Load())
	}

	// Within 30s TTL -> uses memory cache without hitting shellSrv
	clk.now = clk.now.Add(10 * time.Second)
	if rec := get(mux, "/word/serendipity"); rec.Code != http.StatusOK {
		t.Fatalf("cached GET = %d, want 200", rec.Code)
	}
	if hits.Load() != 1 {
		t.Fatalf("hits = %d, want 1 (still within TTL)", hits.Load())
	}

	// After 30s TTL -> revalidates with If-None-Match and receives 304
	mode.Store(1)
	clk.now = clk.now.Add(31 * time.Second)
	if rec := get(mux, "/word/serendipity"); rec.Code != http.StatusOK {
		t.Fatalf("revalidated 304 GET = %d, want 200", rec.Code)
	}
	if hits.Load() != 2 {
		t.Fatalf("hits = %d, want 2", hits.Load())
	}

	// After another 30s TTL, shellSrv returns 500 -> reuses stale cached shell and still returns 200
	mode.Store(2)
	clk.now = clk.now.Add(31 * time.Second)
	if rec := get(mux, "/word/serendipity"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `<h1>serendipity</h1>`) {
		t.Fatalf("stale fallback GET = %d, want 200 with rendered word", rec.Code)
	}
	if hits.Load() != 3 {
		t.Fatalf("hits = %d, want 3", hits.Load())
	}

	// Within the 5s error backoff window, subsequent requests must reuse stale cache without hitting shellSrv again.
	clk.now = clk.now.Add(2 * time.Second)
	if rec := get(mux, "/word/serendipity"); rec.Code != http.StatusOK {
		t.Fatalf("backoff GET = %d, want 200", rec.Code)
	}
	if hits.Load() != 3 {
		t.Fatalf("hits during backoff = %d, want 3", hits.Load())
	}

	// After the 5s backoff expires, empty and >1MiB bodies retry upstream and fall back to stale cache.
	mode.Store(3)
	clk.now = clk.now.Add(4 * time.Second)
	if rec := get(mux, "/word/serendipity"); rec.Code != http.StatusOK {
		t.Fatalf("stale empty fallback GET = %d, want 200", rec.Code)
	}
	if hits.Load() != 4 {
		t.Fatalf("hits after empty retry = %d, want 4", hits.Load())
	}

	mode.Store(4)
	clk.now = clk.now.Add(6 * time.Second)
	if rec := get(mux, "/word/serendipity"); rec.Code != http.StatusOK {
		t.Fatalf("stale oversized fallback GET = %d, want 200", rec.Code)
	}
	if hits.Load() != 5 {
		t.Fatalf("hits after oversized retry = %d, want 5", hits.Load())
	}

	// Cold-cache failure modes return 503.
	oversizedSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/empty":
			w.WriteHeader(http.StatusOK)
		case "/huge":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(strings.Repeat("x", (1<<20)+10)))
		case "/err":
			w.WriteHeader(http.StatusBadGateway)
		}
	}))
	defer oversizedSrv.Close()

	for _, tc := range []struct {
		name     string
		shellURL string
	}{
		{"disabled_shell_url", ""},
		{"cold_non_200", oversizedSrv.URL + "/err"},
		{"cold_empty_body", oversizedSrv.URL + "/empty"},
		{"cold_oversized_body", oversizedSrv.URL + "/huge"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
				SEOShellURL: tc.shellURL,
			}).Routes()
			if rec := get(m, "/word/serendipity"); rec.Code != http.StatusServiceUnavailable {
				t.Errorf("%s: got %d, want 503", tc.name, rec.Code)
			}
		})
	}
}

func TestRobotsAndSitemaps(t *testing.T) {
	clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}

	// Build snapshot with > 50000 core words? Test 2 words + verify exact XML; also test chunking math via >50000 entries.
	t.Run("without_base_url", func(t *testing.T) {
		mux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()

		robots := get(mux, "/robots.txt")
		if robots.Code != http.StatusOK || robots.Header().Get("Cache-Control") != "public, max-age=3600" {
			t.Fatalf("GET /robots.txt = (%d, %q)", robots.Code, robots.Header().Get("Cache-Control"))
		}
		if strings.Contains(robots.Body.String(), "Sitemap:") {
			t.Errorf("robots.txt should omit Sitemap when base_url is empty: %q", robots.Body.String())
		}
		if rec := get(mux, "/sitemap.xml"); rec.Code != http.StatusNotFound {
			t.Errorf("GET /sitemap.xml without base_url = %d, want 404", rec.Code)
		}
		if rec := get(mux, "/sitemaps/pages.xml"); rec.Code != http.StatusNotFound {
			t.Errorf("GET /sitemaps/pages.xml without base_url = %d, want 404", rec.Code)
		}
	})

	t.Run("with_base_url_and_chunking", func(t *testing.T) {
		const totalCore = 50002
		entries := make([]sampler.WordEntry, totalCore+1)
		for i := range totalCore {
			entries[i] = sampler.WordEntry{
				ID:            uint32(i + 1),
				Headword:      fmt.Sprintf("w%05d", i),
				DailyEligible: true,
			}
		}
		// Include one headword needing URL & XML escaping, and one non-core word excluded from sitemap.
		entries[0].Headword = "a&b/c"
		entries[totalCore] = sampler.WordEntry{
			ID:            totalCore + 1,
			Headword:      "noncore",
			DailyEligible: false,
		}
		snap := sampler.NewSnapshot(2, totalCore+1, 0, 1, "2026-11-29T00:00:00Z", entries, []sampler.QuoteEntry{{ID: 10}})
		mux := handler.New(newMemStore(), memSnapProvider{snap: snap}, clk, handler.Options{
			SEOBaseURL: "https://ode.example.com",
		}).Routes()

		robots := get(mux, "/robots.txt")
		if robots.Code != http.StatusOK || !strings.Contains(robots.Body.String(), "Sitemap: https://ode.example.com/sitemap.xml\n") {
			t.Fatalf("robots.txt = (%d, %q)", robots.Code, robots.Body.String())
		}

		idx := get(mux, "/sitemap.xml")
		if idx.Code != http.StatusOK || idx.Header().Get("Content-Type") != "application/xml; charset=utf-8" ||
			idx.Header().Get("Cache-Control") != "public, max-age=3600" {
			t.Fatalf("GET /sitemap.xml = (%d, %v)", idx.Code, idx.Header())
		}
		var parsedIdx struct {
			Sitemaps []struct {
				Loc string `xml:"loc"`
			} `xml:"sitemap"`
		}
		if err := xml.Unmarshal(idx.Body.Bytes(), &parsedIdx); err != nil {
			t.Fatalf("xml.Unmarshal sitemap.xml: %v", err)
		}
		wantIdx := []string{
			"https://ode.example.com/sitemaps/pages.xml",
			"https://ode.example.com/sitemaps/words-1.xml",
			"https://ode.example.com/sitemaps/words-2.xml",
		}
		if len(parsedIdx.Sitemaps) != len(wantIdx) {
			t.Fatalf("sitemap index count = %d, want %d: %+v", len(parsedIdx.Sitemaps), len(wantIdx), parsedIdx.Sitemaps)
		}
		for i, want := range wantIdx {
			if parsedIdx.Sitemaps[i].Loc != want {
				t.Errorf("sitemap[%d] = %q, want %q", i, parsedIdx.Sitemaps[i].Loc, want)
			}
		}

		pages := get(mux, "/sitemaps/pages.xml")
		if pages.Code != http.StatusOK {
			t.Fatalf("GET /sitemaps/pages.xml = %d", pages.Code)
		}
		var parsedPages struct {
			URLs []struct {
				Loc string `xml:"loc"`
			} `xml:"url"`
		}
		if err := xml.Unmarshal(pages.Body.Bytes(), &parsedPages); err != nil {
			t.Fatalf("xml.Unmarshal pages.xml: %v", err)
		}
		wantPages := []string{
			"https://ode.example.com/",
			"https://ode.example.com/explore",
			"https://ode.example.com/quiz",
			"https://ode.example.com/stats",
			"https://ode.example.com/docs",
		}
		if len(parsedPages.URLs) != len(wantPages) {
			t.Fatalf("pages count = %d, want %d", len(parsedPages.URLs), len(wantPages))
		}
		for i, want := range wantPages {
			if parsedPages.URLs[i].Loc != want {
				t.Errorf("page[%d] = %q, want %q", i, parsedPages.URLs[i].Loc, want)
			}
		}

		w1 := get(mux, "/sitemaps/words-1.xml")
		if w1.Code != http.StatusOK {
			t.Fatalf("GET words-1.xml = %d", w1.Code)
		}
		if !strings.Contains(w1.Body.String(), "https://ode.example.com/word/a&amp;b%2Fc") {
			t.Errorf("words-1.xml missing escaped URL for a&b/c")
		}
		if strings.Contains(w1.Body.String(), "noncore") {
			t.Error("words-1.xml must exclude non-core words")
		}

		w2 := get(mux, "/sitemaps/words-2.xml")
		if w2.Code != http.StatusOK {
			t.Fatalf("GET words-2.xml = %d", w2.Code)
		}
		var parsedW2 struct {
			URLs []struct {
				Loc string `xml:"loc"`
			} `xml:"url"`
		}
		if err := xml.Unmarshal(w2.Body.Bytes(), &parsedW2); err != nil {
			t.Fatalf("xml.Unmarshal words-2.xml: %v", err)
		}
		if len(parsedW2.URLs) != 2 {
			t.Errorf("words-2.xml count = %d, want 2", len(parsedW2.URLs))
		}

		// Out of range, overflowing, and malformed names -> 404
		for _, bad := range []string{
			"words-0.xml",
			"words-01.xml",
			"words-3.xml",
			"words-184467440737097.xml",
			"words-368934881474193.xml",
			"other.xml",
		} {
			if rec := get(mux, "/sitemaps/"+bad); rec.Code != http.StatusNotFound {
				t.Errorf("GET /sitemaps/%s = %d, want 404", bad, rec.Code)
			}
		}
	})

	t.Run("daily_pool_fallback_lists_only_pages", func(t *testing.T) {
		snap := sampler.NewSnapshot(2, 1, 0, 1, "2026-11-29T00:00:00Z", []sampler.WordEntry{
			{ID: 1, Headword: "onlyword", DailyEligible: false},
		}, []sampler.QuoteEntry{{ID: 10}})
		mux := handler.New(newMemStore(), memSnapProvider{snap: snap}, clk, handler.Options{
			SEOBaseURL: "https://ode.example.com",
		}).Routes()

		idx := get(mux, "/sitemap.xml")
		if idx.Code != http.StatusOK {
			t.Fatalf("GET /sitemap.xml = %d, want 200", idx.Code)
		}
		if !strings.Contains(idx.Body.String(), "pages.xml") || strings.Contains(idx.Body.String(), "words-1.xml") {
			t.Errorf("fallback sitemap index = %s, want only pages.xml", idx.Body.String())
		}
		if rec := get(mux, "/sitemaps/words-1.xml"); rec.Code != http.StatusNotFound {
			t.Errorf("fallback words-1.xml = %d, want 404", rec.Code)
		}
	})
}

func TestHomePageRenderAndLegacyRedirects(t *testing.T) {
	st := newMemStore()
	st.history = []lexicon.DailyEdition{
		{Date: "2026-11-29", Word: st.words[1]},
		{Date: "2026-11-28", Word: lexicon.Word{Word: "ephemeral"}},
		{Date: "2026-11-27", Word: lexicon.Word{Word: "luminous"}},
		{Date: "2026-11-26", Word: lexicon.Word{Word: "resilient"}},
		{Date: "2026-11-25", Word: lexicon.Word{Word: "eloquent"}},
		{Date: "2026-11-24", Word: lexicon.Word{Word: "candor"}},
		{Date: "2026-11-23", Word: lexicon.Word{Word: "alacrity"}},
		{Date: "2026-11-22", Word: lexicon.Word{Word: "halcyon"}},
		{Date: "2026-11-21", Word: lexicon.Word{Word: "veracity"}},
	}

	t.Run("200_noon_and_near_midnight_and_304", func(t *testing.T) {
		clk := &mutableClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
		usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOBaseURL:      "https://ode.example.com",
			SEOOGImageURL:   "https://ode.example.com/og-image.png",
			SEOShellFetcher: staticShellFetcher(testSEOShell),
			UsageStats:      usage,
		}).Routes()

		rec := get(mux, "/")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET / = %d, want 200; body=%s", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
			t.Errorf("Content-Type = %q", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=600" {
			t.Errorf("noon Cache-Control = %q, want s-maxage=600", got)
		}
		tag := rec.Header().Get("ETag")
		if tag == "" {
			t.Fatal("missing ETag on home page")
		}

		body := rec.Body.String()
		for _, want := range []string{
			`<title>Open Daily English — 每日一词：serendipity</title>`,
			`<link rel="canonical" href="https://ode.example.com/">`,
			`<meta property="og:url" content="https://ode.example.com/">`,
			`<meta property="og:image" content="https://ode.example.com/og-image.png">`,
			`<meta name="twitter:card" content="summary_large_image">`,
			`<meta name="keywords" content="每日一词,英语单词,英语学习,双语词典,English word of the day">`,
			`<article class="ode-ssr ode-ssr-home" lang="zh-CN">`,
			`<h1>Open Daily English 每日一词</h1>`,
			`<a href="/word/serendipity">查看完整词条</a>`,
			`Fortune favors the bold.`,
			`天道酬勇。`,
			`Virgil`,
			`<a href="/daily/2026-11-28">2026-11-28 — ephemeral</a>`,
			`<a href="/daily/2026-11-22">2026-11-22 — halcyon</a>`,
			`<a href="/explore">探索词库</a>`,
			`<a href="/quiz">词汇测验</a>`,
			`<a href="/stats">公开统计</a>`,
			`<a href="/docs">API 文档</a>`,
		} {
			if !strings.Contains(body, want) {
				t.Errorf("home body missing %q", want)
			}
		}
		if strings.Contains(body, `href="/daily/2026-11-29"`) {
			t.Error("recent list on home page must skip today's date")
		}
		if strings.Contains(body, `href="/daily/2026-11-21"`) {
			t.Error("recent list on home page must cap at 7 prior editions")
		}
		if strings.Contains(body, `style="`) {
			t.Error("home page must not contain inline style attributes")
		}

		rawLD := extractJSONLD(t, body)
		var ld struct {
			Context string            `json:"@context"`
			Graph   []json.RawMessage `json:"@graph"`
		}
		if err := json.Unmarshal([]byte(rawLD), &ld); err != nil {
			t.Fatalf("home JSON-LD invalid: %v", err)
		}
		if ld.Context != "https://schema.org" || len(ld.Graph) != 2 {
			t.Fatalf("home JSON-LD = %+v", ld)
		}
		var site struct {
			Type        string   `json:"@type"`
			Name        string   `json:"name"`
			URL         string   `json:"url"`
			Description string   `json:"description"`
			InLanguage  []string `json:"inLanguage"`
		}
		if err := json.Unmarshal(ld.Graph[0], &site); err != nil {
			t.Fatalf("unmarshal WebSite: %v", err)
		}
		if site.Type != "WebSite" || site.Name != "Open Daily English" || site.URL != "https://ode.example.com/" || len(site.InLanguage) != 2 {
			t.Errorf("WebSite LD = %+v", site)
		}
		var term struct {
			Type       string `json:"@type"`
			Name       string `json:"name"`
			URL        string `json:"url"`
			InLanguage string `json:"inLanguage"`
		}
		if err := json.Unmarshal(ld.Graph[1], &term); err != nil {
			t.Fatalf("unmarshal DefinedTerm: %v", err)
		}
		if term.Type != "DefinedTerm" || term.Name != "serendipity" || term.URL != "https://ode.example.com/word/serendipity" || term.InLanguage != "en" {
			t.Errorf("DefinedTerm LD = %+v", term)
		}

		// Conditional GET 304 and HEAD
		req304 := httptest.NewRequest(http.MethodGet, "/", nil)
		req304.Header.Set("If-None-Match", tag)
		rec304 := httptest.NewRecorder()
		mux.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
			t.Errorf("GET / 304 = (%d, %d bytes)", rec304.Code, rec304.Body.Len())
		}
		reqHead := httptest.NewRequest(http.MethodHead, "/", nil)
		recHead := httptest.NewRecorder()
		mux.ServeHTTP(recHead, reqHead)
		if recHead.Code != http.StatusOK || recHead.Body.Len() != 0 || recHead.Header().Get("ETag") != tag {
			t.Errorf("HEAD / = (%d, %d bytes, %q)", recHead.Code, recHead.Body.Len(), recHead.Header().Get("ETag"))
		}

		// Near midnight (23:55 -> R = 300s)
		clk.now = time.Date(2026, 11, 29, 23, 55, 0, 0, time.UTC)
		recLate := get(mux, "/")
		if recLate.Code != http.StatusOK {
			t.Fatalf("near-midnight GET / = %d, want 200", recLate.Code)
		}
		if got := recLate.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=300" {
			t.Errorf("near-midnight Cache-Control = %q, want s-maxage=300", got)
		}

		// Must not record usage stats
		if got := usage.Snapshot().TodayRequests(clk.Now()); got != 0 {
			t.Errorf("home page recorded usage stats: %d", got)
		}
	})

	t.Run("legacy_query_301_redirects_and_passthrough", func(t *testing.T) {
		clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		for _, tc := range []struct {
			path string
			want string
		}{
			{"/?view=explore&word=a%2Fb", "/word/a%2Fb"},
			{"/?view=explore&word=%20", "/explore"},
			{"/?view=explore&word=..", "/explore"},
			{"/?view=explore&word=.", "/explore"},
			{"/?view=explore&word=" + strings.Repeat("a", 101), "/explore"},
			{"/?view=explore&word=%FF%FE", "/explore"},
			{"/?view=stats&range=30d&ref=nav", "/stats?range=30d&ref=nav"},
			{"/?view=quiz&tab=history", "/quiz?tab=history"},
			{"/?view=docs&date=2026-11-28", "/docs"},
			{"/?date=2026-11-28", "/daily/2026-11-28"},
			{"/?date=2026-11-28&ref=nav", "/daily/2026-11-28?ref=nav"},
			{"/?view=today&date=2026-02-30&ref=nav", "/?ref=nav"},
			{"/?view=foo", "/"},
			{"/?word=serendipity", "/"},
		} {
			rec := get(mux, tc.path)
			if rec.Code != http.StatusMovedPermanently {
				t.Errorf("GET %s = %d, want 301", tc.path, rec.Code)
			}
			if got := rec.Header().Get("Location"); got != tc.want {
				t.Errorf("GET %s Location = %q, want %q", tc.path, got, tc.want)
			}
			if got := rec.Header().Get("Cache-Control"); got != "public, max-age=600" {
				t.Errorf("GET %s Cache-Control = %q, want public, max-age=600", tc.path, got)
			}
		}

		// Non-legacy params and malformed query render 200 directly.
		for _, target := range []string{"/?ref=nav", "/?a=%ZZ"} {
			rec := get(mux, target)
			if rec.Code != http.StatusOK {
				t.Errorf("GET %s = %d, want 200", target, rec.Code)
			}
			if !strings.Contains(rec.Body.String(), `<h1>Open Daily English 每日一词</h1>`) {
				t.Errorf("GET %s did not render home page", target)
			}
		}
	})

	t.Run("history_error_degrades_gracefully_and_fatal_errors_return_503", func(t *testing.T) {
		clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}

		histErrSt := newMemStore()
		histErrSt.histErr = errors.New("history down")
		mux := handler.New(histErrSt, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()
		rec := get(mux, "/")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET / with history error = %d, want 200", rec.Code)
		}
		if strings.Contains(rec.Body.String(), `ode-ssr-recent`) {
			t.Error("recent section should be omitted when history query fails")
		}

		// Unready dataset -> 503
		unreadyMux := handler.New(st, memSnapProvider{snap: nil}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()
		if rec := get(unreadyMux, "/"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("unready GET / = %d, want 503", rec.Code)
		}

		// Daily lookup error -> 503
		dailyErrSt := newMemStore()
		dailyErrSt.dailyErr = errors.New("daily down")
		dailyErrMux := handler.New(dailyErrSt, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()
		if rec := get(dailyErrMux, "/"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("daily error GET / = %d, want 503", rec.Code)
		}

		// Shell error -> 503
		shellErrMux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: func(context.Context) ([]byte, error) { return nil, errors.New("shell down") },
		}).Routes()
		if rec := get(shellErrMux, "/"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("shell error GET / = %d, want 503", rec.Code)
		}
	})
}

func TestDailyPagesAndDailySitemap(t *testing.T) {
	t.Run("persisted_daily_page_neighbors_jsonld_etag_and_midnight_ttl", func(t *testing.T) {
		st := newMemStore()
		st.calendarDays = []lexicon.CalendarDay{
			{Date: "2026-11-20", Word: "amber"},
			{Date: "2026-11-28", Word: "serendipity"},
			{Date: "2026-11-29", Word: "luminous"},
		}
		clk := &mutableClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
		usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOBaseURL:      "https://ode.example.com",
			SEOOGImageURL:   "https://ode.example.com/og-image.png",
			SEOShellFetcher: staticShellFetcher(testSEOShell),
			UsageStats:      usage,
		}).Routes()

		rec := get(mux, "/daily/2026-11-28")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /daily/2026-11-28 = %d, want 200; body=%s", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
			t.Errorf("Content-Type = %q", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=600" {
			t.Errorf("Cache-Control = %q, want s-maxage=600", got)
		}
		tag := rec.Header().Get("ETag")
		if tag == "" {
			t.Fatal("missing ETag")
		}

		body := rec.Body.String()
		for _, want := range []string{
			`<title>2026-11-28 每日一词：serendipity — 释义、音标与例句 | Open Daily English</title>`,
			`<link rel="canonical" href="https://ode.example.com/daily/2026-11-28">`,
			`<meta property="og:url" content="https://ode.example.com/daily/2026-11-28">`,
			`<meta property="og:image" content="https://ode.example.com/og-image.png">`,
			`<meta name="twitter:card" content="summary_large_image">`,
			`<meta name="keywords" content="serendipity,每日一词,2026-11-28,英语单词">`,
			`<article class="ode-ssr ode-ssr-daily" lang="zh-CN">`,
			`<h1>2026-11-28 每日一词</h1>`,
			`<a href="/word/serendipity">查看完整词条</a>`,
			`Fortune favors the bold.`,
			`天道酬勇。`,
			`Virgil`,
			`<a href="/daily/2026-11-20">上一期（2026-11-20）</a>`,
			`<a href="/daily/2026-11-29">下一期（2026-11-29）</a>`,
			`<a href="/">今日单词</a>`,
			`<a href="/explore">探索词库</a>`,
		} {
			if !strings.Contains(body, want) {
				t.Errorf("daily page body missing %q", want)
			}
		}
		if strings.Contains(body, `name="robots" content="noindex"`) {
			t.Error("persisted daily page must not have noindex")
		}
		if strings.Contains(body, `style="`) {
			t.Error("daily page must not contain inline style attributes")
		}

		rawLD := extractJSONLD(t, body)
		var ld struct {
			Context string            `json:"@context"`
			Graph   []json.RawMessage `json:"@graph"`
		}
		if err := json.Unmarshal([]byte(rawLD), &ld); err != nil {
			t.Fatalf("daily JSON-LD invalid: %v", err)
		}
		if ld.Context != "https://schema.org" || len(ld.Graph) != 2 {
			t.Fatalf("daily JSON-LD = %+v", ld)
		}
		var crumb struct {
			Type            string `json:"@type"`
			ItemListElement []struct {
				Position int    `json:"position"`
				Name     string `json:"name"`
				Item     string `json:"item"`
			} `json:"itemListElement"`
		}
		if err := json.Unmarshal(ld.Graph[0], &crumb); err != nil {
			t.Fatalf("unmarshal BreadcrumbList: %v", err)
		}
		if crumb.Type != "BreadcrumbList" || len(crumb.ItemListElement) != 2 ||
			crumb.ItemListElement[0].Item != "https://ode.example.com/" ||
			crumb.ItemListElement[1].Item != "https://ode.example.com/daily/2026-11-28" {
			t.Errorf("BreadcrumbList = %+v", crumb)
		}
		var pageLD struct {
			Type          string `json:"@type"`
			DatePublished string `json:"datePublished"`
			InLanguage    string `json:"inLanguage"`
			About         struct {
				Type       string `json:"@type"`
				Name       string `json:"name"`
				URL        string `json:"url"`
				InLanguage string `json:"inLanguage"`
			} `json:"about"`
			Mentions struct {
				Type   string `json:"@type"`
				Text   string `json:"text"`
				Author struct {
					Type string `json:"@type"`
					Name string `json:"name"`
				} `json:"author"`
			} `json:"mentions"`
		}
		if err := json.Unmarshal(ld.Graph[1], &pageLD); err != nil {
			t.Fatalf("unmarshal WebPage: %v", err)
		}
		if pageLD.Type != "WebPage" || pageLD.DatePublished != "2026-11-28" || pageLD.InLanguage != "zh-CN" ||
			pageLD.About.Type != "DefinedTerm" || pageLD.About.Name != "serendipity" ||
			pageLD.About.URL != "https://ode.example.com/word/serendipity" ||
			pageLD.Mentions.Type != "Quotation" || pageLD.Mentions.Text != "Fortune favors the bold." ||
			pageLD.Mentions.Author.Name != "Virgil" {
			t.Errorf("WebPage LD = %+v", pageLD)
		}

		// Conditional GET 304 and HEAD
		req304 := httptest.NewRequest(http.MethodGet, "/daily/2026-11-28", nil)
		req304.Header.Set("If-None-Match", tag)
		rec304 := httptest.NewRecorder()
		mux.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
			t.Errorf("conditional GET = (%d, %d bytes), want 304 empty", rec304.Code, rec304.Body.Len())
		}
		reqHead := httptest.NewRequest(http.MethodHead, "/daily/2026-11-28", nil)
		recHead := httptest.NewRecorder()
		mux.ServeHTTP(recHead, reqHead)
		if recHead.Code != http.StatusOK || recHead.Body.Len() != 0 || recHead.Header().Get("ETag") != tag {
			t.Errorf("HEAD /daily/2026-11-28 = (%d, %d bytes, %q)", recHead.Code, recHead.Body.Len(), recHead.Header().Get("ETag"))
		}

		// Near midnight (23:55 -> R = 300s): today and future date cap s-maxage at 300.
		clk.now = time.Date(2026, 11, 29, 23, 55, 0, 0, time.UTC)
		recToday := get(mux, "/daily/2026-11-29")
		if recToday.Code != http.StatusOK || recToday.Header().Get("Cache-Control") != "public, max-age=0, s-maxage=300" {
			t.Errorf("today near-midnight = (%d, %q)", recToday.Code, recToday.Header().Get("Cache-Control"))
		}

		recFuture := get(mux, "/daily/2026-11-30")
		if recFuture.Code != http.StatusNotFound ||
			recFuture.Header().Get("Cache-Control") != "public, max-age=0, s-maxage=300" ||
			!strings.Contains(recFuture.Body.String(), `<meta name="robots" content="noindex">`) {
			t.Errorf("future date = (%d, %q, hasNoindex=%v)", recFuture.Code, recFuture.Header().Get("Cache-Control"), strings.Contains(recFuture.Body.String(), "noindex"))
		}

		// Must not record usage stats.
		if got := usage.Snapshot().TodayRequests(clk.Now()); got != 0 {
			t.Errorf("daily pages recorded usage stats: %d", got)
		}
	})

	t.Run("malformed_unpersisted_trailing_slash_and_errors", func(t *testing.T) {
		st := newMemStore()
		clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes()

		// Malformed dates -> 404 + noindex + s-maxage=600
		for _, bad := range []string{"2026-1-5", "2026-02-30", "abc"} {
			rec := get(mux, "/daily/"+bad)
			if rec.Code != http.StatusNotFound {
				t.Errorf("GET /daily/%s = %d, want 404", bad, rec.Code)
			}
			if got := rec.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=600" {
				t.Errorf("GET /daily/%s Cache-Control = %q", bad, got)
			}
			if !strings.Contains(rec.Body.String(), `<meta name="robots" content="noindex">`) {
				t.Errorf("GET /daily/%s missing noindex", bad)
			}
		}

		// Fallback (2026-10-15) and synthetic (2026-09-01) -> 200 + noindex + s-maxage=60
		for _, unpersisted := range []string{"2026-10-15", "2026-09-01"} {
			rec := get(mux, "/daily/"+unpersisted)
			if rec.Code != http.StatusOK {
				t.Errorf("GET /daily/%s = %d, want 200", unpersisted, rec.Code)
			}
			if got := rec.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=60" {
				t.Errorf("GET /daily/%s Cache-Control = %q, want s-maxage=60", unpersisted, got)
			}
			body := rec.Body.String()
			if !strings.Contains(body, `<meta name="robots" content="noindex">`) || !strings.Contains(body, "该日期无存档") {
				t.Errorf("GET /daily/%s missing noindex or no-archive copy", unpersisted)
			}
			if strings.Contains(body, `application/ld+json`) {
				t.Errorf("GET /daily/%s must omit JSON-LD", unpersisted)
			}
		}

		// Trailing slash 301s
		for _, tc := range []struct {
			path string
			want string
		}{
			{"/daily/2026-11-28/", "/daily/2026-11-28"},
			{"/daily/%20/", "/"},
			{"/daily/%FF%FE/", "/"},
		} {
			rec := get(mux, tc.path)
			if rec.Code != http.StatusMovedPermanently || rec.Header().Get("Location") != tc.want || rec.Header().Get("Cache-Control") != "public, max-age=600" {
				t.Errorf("GET %s = (%d, loc=%q, cc=%q), want 301 -> %q", tc.path, rec.Code, rec.Header().Get("Location"), rec.Header().Get("Cache-Control"), tc.want)
			}
		}

		// Calendar neighbor lookup error degrades to 200 without prev/next links.
		calErrDailySt := newMemStore()
		calErrDailySt.calendarErr = errors.New("calendar down")
		recCalErr := get(handler.New(calErrDailySt, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes(), "/daily/2026-11-28")
		if recCalErr.Code != http.StatusOK || strings.Contains(recCalErr.Body.String(), "上一期") || strings.Contains(recCalErr.Body.String(), "下一期") {
			t.Errorf("calendarErr /daily/2026-11-28 = %d, want 200 without neighbor links", recCalErr.Code)
		}

		// Fatal errors -> 503
		dailyErrSt := newMemStore()
		dailyErrSt.dailyErr = errors.New("db down")
		if rec := get(handler.New(dailyErrSt, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes(), "/daily/2026-11-28"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("dailyErr = %d, want 503", rec.Code)
		}

		if rec := get(handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOShellFetcher: func(context.Context) ([]byte, error) { return nil, errors.New("shell down") },
		}).Routes(), "/daily/2026-11-28"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("shellErr = %d, want 503", rec.Code)
		}

		if rec := get(handler.New(st, memSnapProvider{snap: nil}, clk, handler.Options{
			SEOShellFetcher: staticShellFetcher(testSEOShell),
		}).Routes(), "/daily/2026-11-28"); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("unready snapshot = %d, want 503", rec.Code)
		}
	})

	t.Run("daily_sitemap_pages_lastmod_and_robots_disallow", func(t *testing.T) {
		st := newMemStore()
		st.calendarDays = []lexicon.CalendarDay{
			{Date: "2026-11-27", Word: "luminous"},
			{Date: "2026-11-28", Word: "serendipity"},
		}
		clk := fakeClock{now: time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC), tz: "UTC"}
		mux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOBaseURL: "https://ode.example.com",
		}).Routes()

		// robots.txt disallows /api/v1/quiz
		robots := get(mux, "/robots.txt")
		if robots.Code != http.StatusOK || !strings.Contains(robots.Body.String(), "Disallow: /api/v1/quiz\n") {
			t.Fatalf("robots.txt = (%d, %q)", robots.Code, robots.Body.String())
		}

		// /sitemaps/daily.xml parses cleanly with loc + lastmod
		dailyXML := get(mux, "/sitemaps/daily.xml")
		if dailyXML.Code != http.StatusOK || dailyXML.Header().Get("Content-Type") != "application/xml; charset=utf-8" {
			t.Fatalf("GET /sitemaps/daily.xml = (%d, %q)", dailyXML.Code, dailyXML.Header().Get("Content-Type"))
		}
		var parsedDaily struct {
			URLs []struct {
				Loc     string `xml:"loc"`
				Lastmod string `xml:"lastmod"`
			} `xml:"url"`
		}
		if err := xml.Unmarshal(dailyXML.Body.Bytes(), &parsedDaily); err != nil {
			t.Fatalf("xml.Unmarshal daily.xml: %v", err)
		}
		if len(parsedDaily.URLs) != 2 ||
			parsedDaily.URLs[0].Loc != "https://ode.example.com/daily/2026-11-27" || parsedDaily.URLs[0].Lastmod != "2026-11-27" ||
			parsedDaily.URLs[1].Loc != "https://ode.example.com/daily/2026-11-28" || parsedDaily.URLs[1].Lastmod != "2026-11-28" {
			t.Errorf("parsed daily.xml = %+v", parsedDaily.URLs)
		}

		// /sitemap.xml lists daily.xml right after pages.xml
		idx := get(mux, "/sitemap.xml")
		if idx.Code != http.StatusOK {
			t.Fatalf("GET /sitemap.xml = %d", idx.Code)
		}
		var parsedIdx struct {
			Sitemaps []struct {
				Loc string `xml:"loc"`
			} `xml:"sitemap"`
		}
		if err := xml.Unmarshal(idx.Body.Bytes(), &parsedIdx); err != nil {
			t.Fatalf("xml.Unmarshal sitemap.xml: %v", err)
		}
		if len(parsedIdx.Sitemaps) < 2 ||
			parsedIdx.Sitemaps[0].Loc != "https://ode.example.com/sitemaps/pages.xml" ||
			parsedIdx.Sitemaps[1].Loc != "https://ode.example.com/sitemaps/daily.xml" {
			t.Errorf("sitemap index = %+v, want pages.xml then daily.xml", parsedIdx.Sitemaps)
		}

		// pages.xml includes lastmod on /
		pages := get(mux, "/sitemaps/pages.xml")
		if pages.Code != http.StatusOK {
			t.Fatalf("GET /sitemaps/pages.xml = %d", pages.Code)
		}
		var parsedPages struct {
			URLs []struct {
				Loc     string `xml:"loc"`
				Lastmod string `xml:"lastmod"`
			} `xml:"url"`
		}
		if err := xml.Unmarshal(pages.Body.Bytes(), &parsedPages); err != nil {
			t.Fatalf("xml.Unmarshal pages.xml: %v", err)
		}
		if len(parsedPages.URLs) == 0 || parsedPages.URLs[0].Loc != "https://ode.example.com/" || parsedPages.URLs[0].Lastmod != "2026-11-29" {
			t.Errorf("pages.xml[0] = %+v, want / with lastmod 2026-11-29", parsedPages.URLs)
		}
		if len(parsedPages.URLs) > 1 && parsedPages.URLs[1].Lastmod != "" {
			t.Errorf("pages.xml[1] unexpected lastmod = %q", parsedPages.URLs[1].Lastmod)
		}

		// Calendar error: index omits daily.xml (200 with short 60s cache), daily.xml returns 503 no-store
		calErrSt := newMemStore()
		calErrSt.calendarErr = errors.New("calendar down")
		calErrMux := handler.New(calErrSt, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOBaseURL: "https://ode.example.com",
		}).Routes()
		idxErr := get(calErrMux, "/sitemap.xml")
		if idxErr.Code != http.StatusOK || strings.Contains(idxErr.Body.String(), "daily.xml") || idxErr.Header().Get("Cache-Control") != "public, max-age=60" {
			t.Errorf("calendarErr /sitemap.xml = (%d, cc=%q, hasDaily=%v)", idxErr.Code, idxErr.Header().Get("Cache-Control"), strings.Contains(idxErr.Body.String(), "daily.xml"))
		}
		dailyErr := get(calErrMux, "/sitemaps/daily.xml")
		if dailyErr.Code != http.StatusServiceUnavailable || dailyErr.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("calendarErr /sitemaps/daily.xml = (%d, %q)", dailyErr.Code, dailyErr.Header().Get("Cache-Control"))
		}

		// Empty archive: daily.xml returns 404 no-store
		emptyMux := handler.New(newMemStore(), memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{
			SEOBaseURL: "https://ode.example.com",
		}).Routes()
		if rec := get(emptyMux, "/sitemaps/daily.xml"); rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("empty archive /sitemaps/daily.xml = (%d, %q), want 404 no-store", rec.Code, rec.Header().Get("Cache-Control"))
		}

		// >50,000 archive entries: daily.xml caps at latest 50,000
		bigSt := newMemStore()
		bigSt.calendarDays = make([]lexicon.CalendarDay, 50002)
		baseDate := time.Date(1970, 1, 1, 0, 0, 0, 0, time.UTC)
		for i := range bigSt.calendarDays {
			bigSt.calendarDays[i] = lexicon.CalendarDay{Date: baseDate.AddDate(0, 0, i).Format(time.DateOnly)}
		}
		bigClk := fakeClock{now: baseDate.AddDate(0, 0, 50002), tz: "UTC"}
		bigMux := handler.New(bigSt, memSnapProvider{snap: buildMemSnapshot()}, bigClk, handler.Options{
			SEOBaseURL: "https://ode.example.com",
		}).Routes()
		bigDaily := get(bigMux, "/sitemaps/daily.xml")
		if bigDaily.Code != http.StatusOK {
			t.Fatalf("large daily.xml = %d, want 200", bigDaily.Code)
		}
		if strings.Contains(bigDaily.Body.String(), "1970-01-01") || strings.Contains(bigDaily.Body.String(), "1970-01-02") {
			t.Error("large daily.xml must drop oldest entries beyond 50,000")
		}
		if !strings.Contains(bigDaily.Body.String(), "1970-01-03") || !strings.Contains(bigDaily.Body.String(), bigSt.calendarDays[50001].Date) {
			t.Error("large daily.xml must retain latest 50,000 entries")
		}

		// Without base_url: daily.xml -> 404
		noBaseMux := handler.New(st, memSnapProvider{snap: buildMemSnapshot()}, clk, handler.Options{}).Routes()
		if rec := get(noBaseMux, "/sitemaps/daily.xml"); rec.Code != http.StatusNotFound {
			t.Errorf("no base_url /sitemaps/daily.xml = %d, want 404", rec.Code)
		}
	})
}
