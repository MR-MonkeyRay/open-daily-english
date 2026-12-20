package handler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

const (
	seoShellCacheTTL     = 30 * time.Second
	seoShellErrorBackoff = 5 * time.Second
	seoShellMaxBytes     = 1 << 20 // 1 MiB
	seoWordMaxBytes      = 100
	seoDescMaxRunes      = 160
	seoMaxSenses         = 8
	seoMaxExamples       = 3
	sitemapChunkSize     = 50000
	xmlNamespace         = "http://www.sitemaps.org/schemas/sitemap/0.9"
)

var (
	odeHeadStartMarker = []byte("<!--ode:head-->")
	odeHeadEndMarker   = []byte("<!--/ode:head-->")
	odeBodyMarker      = []byte("<!--ode:body-->")

	seoStaticPages = []string{"/", "/explore", "/quiz", "/stats", "/docs"}

	seoHeadTmpl = template.Must(template.New("seo-head").Parse(
		`<title>{{.Title}}</title>
    <meta name="description" content="{{.Description}}">
{{- if .Keywords}}
    <meta name="keywords" content="{{.Keywords}}">
{{- end}}
    <link rel="canonical" href="{{.Canonical}}">
    <meta property="og:title" content="{{.Title}}">
    <meta property="og:description" content="{{.Description}}">
    <meta property="og:type" content="website">
{{- if .OGURL}}
    <meta property="og:url" content="{{.OGURL}}">
{{- end}}
{{- if .OGImage}}
    <meta property="og:image" content="{{.OGImage}}">
    <meta name="twitter:card" content="summary_large_image">
{{- else}}
    <meta name="twitter:card" content="summary">
{{- end}}
{{- if .NoIndex}}
    <meta name="robots" content="noindex">
{{- end}}
{{- if .JSONLD}}
    <script type="application/ld+json">{{.JSONLD}}</script>
{{- end}}`))

	seoBodyTmpl = template.Must(template.New("seo-bodies").Parse(`
{{- define "word-details" -}}
{{- if or .IPAUK .IPAUS .CEFR}}
    <p class="ode-ssr-meta">
{{- if .IPAUK}} <span class="ode-ssr-ipa">UK {{.IPAUK}}</span>{{end}}
{{- if .IPAUS}} <span class="ode-ssr-ipa">US {{.IPAUS}}</span>{{end}}
{{- if .CEFR}} <span class="ode-ssr-badge">{{.CEFR}}</span>{{end}}
    </p>
{{- end}}
{{- if .Senses}}
  <ol class="ode-ssr-senses">
{{- range .Senses}}
    <li>{{if .POS}}<span class="ode-ssr-pos">{{.POS}}</span> {{end}}{{if .ZH}}<span class="ode-ssr-zh" lang="zh-CN">{{.ZH}}</span>{{end}}{{if and .ZH .EN}} {{end}}{{if .EN}}<span class="ode-ssr-en">{{.EN}}</span>{{end}}</li>
{{- end}}
  </ol>
{{- end}}
{{- if .Examples}}
  <section class="ode-ssr-examples">
    <h2 lang="zh-CN">例句</h2>
    <ul>
{{- range .Examples}}
      <li>
        <p>{{.EN}}</p>
{{- if .ZH}}
        <p lang="zh-CN">{{.ZH}}</p>
{{- end}}
      </li>
{{- end}}
    </ul>
  </section>
{{- end}}
{{- end -}}

{{- define "quote-block" -}}
{{- if or .QuoteEN .QuoteZH}}
  <blockquote class="ode-ssr-quote">
{{- if .QuoteEN}}
    <p lang="en">{{.QuoteEN}}</p>
{{- end}}
{{- if .QuoteZH}}
    <p>{{.QuoteZH}}</p>
{{- end}}
{{- if .QuoteAuthor}}
    <footer>— {{.QuoteAuthor}}</footer>
{{- end}}
  </blockquote>
{{- end}}
{{- end -}}

{{- define "word-page" -}}
<article class="ode-ssr ode-ssr-word" lang="en">
  <header class="ode-ssr-head">
    <h1>{{.Word}}</h1>
  </header>
{{template "word-details" .}}
  <nav class="ode-ssr-nav" lang="zh-CN">
    <a href="/">每日一词</a>
    <a href="/explore">探索词库</a>
  </nav>
</article>
{{- end -}}

{{- define "home-page" -}}
<article class="ode-ssr ode-ssr-home" lang="zh-CN">
  <header class="ode-ssr-head">
    <h1>Open Daily English 每日一词</h1>
  </header>
  <section class="ode-ssr-word" lang="en">
    <h2><a href="{{.WordHref}}">{{.Word.Word}}</a></h2>
{{template "word-details" .Word}}
    <p lang="zh-CN"><a href="{{.WordHref}}">查看完整词条</a></p>
  </section>
{{template "quote-block" .}}
{{- if .Recent}}
  <section class="ode-ssr-recent">
    <h2>近期每日一词</h2>
    <ul>
{{- range .Recent}}
      <li><a href="/daily/{{.Date}}">{{.Date}} — {{.Word}}</a></li>
{{- end}}
    </ul>
  </section>
{{- end}}
  <nav class="ode-ssr-nav">
    <a href="/explore">探索词库</a>
    <a href="/quiz">词汇测验</a>
    <a href="/stats">公开统计</a>
    <a href="/docs">API 文档</a>
  </nav>
</article>
{{- end -}}

{{- define "daily-page" -}}
<article class="ode-ssr ode-ssr-daily" lang="zh-CN">
  <header class="ode-ssr-head">
    <h1>{{.Date}} 每日一词</h1>
  </header>
  <section class="ode-ssr-word" lang="en">
    <h2><a href="{{.WordHref}}">{{.Word.Word}}</a></h2>
{{template "word-details" .Word}}
    <p lang="zh-CN"><a href="{{.WordHref}}">查看完整词条</a></p>
  </section>
{{template "quote-block" .}}
  <nav class="ode-ssr-nav">
{{- if .PrevDate}}
    <a href="/daily/{{.PrevDate}}">上一期（{{.PrevDate}}）</a>
{{- end}}
{{- if .NextDate}}
    <a href="/daily/{{.NextDate}}">下一期（{{.NextDate}}）</a>
{{- end}}
    <a href="/">今日单词</a>
    <a href="/explore">探索词库</a>
  </nav>
</article>
{{- end -}}

{{- define "daily-unavailable-page" -}}
<article class="ode-ssr ode-ssr-daily ode-ssr-notfound" lang="zh-CN">
  <h1>{{.Heading}}</h1>
  <p>{{.Message}}</p>
  <nav class="ode-ssr-nav">
    <a href="/">今日单词</a>
    <a href="/explore">探索词库</a>
  </nav>
</article>
{{- end -}}

{{- define "notfound-page" -}}
<article class="ode-ssr ode-ssr-word ode-ssr-notfound" lang="zh-CN">
  <h1>{{.Word}}</h1>
  <p>词库中没有收录这个词。</p>
  <nav class="ode-ssr-nav">
    <a href="/explore">探索词库</a>
    <a href="/">每日一词</a>
  </nav>
</article>
{{- end -}}
`))
)

type seoState struct {
	baseURL      string
	shellURL     string
	ogImageURL   string
	shellFetcher func(context.Context) ([]byte, error)
	client       *http.Client

	refreshMu sync.Mutex
	mu        sync.Mutex
	shellBody []byte
	shellETag string
	expiresAt time.Time
}

func newSEOState(baseURL, shellURL, ogImageURL string, fetcher func(context.Context) ([]byte, error)) seoState {
	return seoState{
		baseURL:      strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		shellURL:     strings.TrimSpace(shellURL),
		ogImageURL:   strings.TrimSpace(ogImageURL),
		shellFetcher: fetcher,
		client:       &http.Client{Timeout: 2 * time.Second},
	}
}

func (s *seoState) absOrRel(path string) string {
	if s.baseURL != "" {
		return s.baseURL + path
	}
	return path
}

func (s *seoState) fetchShell(ctx context.Context, nowFn func() time.Time) ([]byte, error) {
	if s.shellFetcher != nil {
		data, err := s.shellFetcher(ctx)
		if err != nil {
			return nil, err
		}
		if len(data) == 0 || len(data) > seoShellMaxBytes {
			return nil, fmt.Errorf("shell size %d out of bounds", len(data))
		}
		return data, nil
	}
	if s.shellURL == "" {
		return nil, errors.New("seo shell URL is disabled")
	}

	if body := s.freshCachedShell(nowFn()); body != nil {
		return body, nil
	}

	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()

	if body := s.freshCachedShell(nowFn()); body != nil {
		return body, nil
	}

	s.mu.Lock()
	cachedBody := s.shellBody
	cachedETag := s.shellETag
	s.mu.Unlock()

	fallbackOrErr := func(err error) ([]byte, error) {
		if len(cachedBody) > 0 {
			s.mu.Lock()
			s.expiresAt = nowFn().Add(seoShellErrorBackoff)
			s.mu.Unlock()
			return cachedBody, nil
		}
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.shellURL, nil)
	if err != nil {
		return fallbackOrErr(err)
	}
	if cachedETag != "" && len(cachedBody) > 0 {
		req.Header.Set("If-None-Match", cachedETag)
	}

	resp, err := s.client.Do(req)
	if err != nil {
		if len(cachedBody) > 0 {
			slog.WarnContext(ctx, "SEO shell fetch failed; reusing cached shell", "error", err)
		}
		return fallbackOrErr(err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode == http.StatusNotModified && len(cachedBody) > 0 {
		s.mu.Lock()
		s.expiresAt = nowFn().Add(seoShellCacheTTL)
		s.mu.Unlock()
		return cachedBody, nil
	}
	if resp.StatusCode != http.StatusOK {
		if len(cachedBody) > 0 {
			slog.WarnContext(ctx, "SEO shell returned non-200; reusing cached shell", "status", resp.StatusCode)
		}
		return fallbackOrErr(fmt.Errorf("seo shell returned HTTP %d", resp.StatusCode))
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, seoShellMaxBytes+1))
	if err != nil || len(data) == 0 || len(data) > seoShellMaxBytes {
		if len(cachedBody) > 0 {
			slog.WarnContext(ctx, "SEO shell body invalid; reusing cached shell", "bytes", len(data), "error", err)
		}
		if err != nil {
			return fallbackOrErr(err)
		}
		return fallbackOrErr(fmt.Errorf("seo shell body size %d out of bounds", len(data)))
	}

	s.mu.Lock()
	s.shellBody = data
	s.shellETag = resp.Header.Get("ETag")
	s.expiresAt = nowFn().Add(seoShellCacheTTL)
	s.mu.Unlock()
	return data, nil
}

func (s *seoState) freshCachedShell(now time.Time) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.shellBody) > 0 && now.Before(s.expiresAt) {
		return s.shellBody
	}
	return nil
}

func injectShell(shell, head, body []byte) ([]byte, bool) {
	hs := bytes.Index(shell, odeHeadStartMarker)
	if hs < 0 {
		return shell, false
	}
	heRel := bytes.Index(shell[hs+len(odeHeadStartMarker):], odeHeadEndMarker)
	if heRel < 0 {
		return shell, false
	}
	heEnd := hs + len(odeHeadStartMarker) + heRel + len(odeHeadEndMarker)

	bm := bytes.Index(shell, odeBodyMarker)
	if bm < 0 || (bm >= hs && bm < heEnd) {
		return shell, false
	}

	var out bytes.Buffer
	out.Grow(len(shell) + len(head) + len(body))
	if bm > hs {
		out.Write(shell[:hs])
		out.Write(head)
		out.Write(shell[heEnd:bm])
		out.Write(body)
		out.Write(shell[bm+len(odeBodyMarker):])
	} else {
		out.Write(shell[:bm])
		out.Write(body)
		out.Write(shell[bm+len(odeBodyMarker) : hs])
		out.Write(head)
		out.Write(shell[heEnd:])
	}
	return out.Bytes(), true
}

type seoHeadData struct {
	Title       string
	Description string
	Keywords    string
	Canonical   string
	OGURL       string
	OGImage     string
	NoIndex     bool
	JSONLD      template.JS
}

type seoWordBodyData struct {
	Word     string
	IPAUK    string
	IPAUS    string
	CEFR     string
	Senses   []lexicon.Sense
	Examples []lexicon.Example
}

type ldGraph struct {
	Context string `json:"@context"`
	Graph   []any  `json:"@graph"`
}

type breadcrumbItemLD struct {
	Type     string `json:"@type"`
	Position int    `json:"position"`
	Name     string `json:"name"`
	Item     string `json:"item"`
}

type breadcrumbListLD struct {
	Type            string             `json:"@type"`
	ItemListElement []breadcrumbItemLD `json:"itemListElement"`
}

type definedTermSetLD struct {
	Type string `json:"@type"`
	Name string `json:"name"`
}

type definedTermLD struct {
	Type             string            `json:"@type"`
	Name             string            `json:"name"`
	Description      string            `json:"description,omitempty"`
	InLanguage       string            `json:"inLanguage,omitempty"`
	InDefinedTermSet *definedTermSetLD `json:"inDefinedTermSet,omitempty"`
	URL              string            `json:"url"`
}

func (a *API) handleWordTrailingSlash(w http.ResponseWriter, r *http.Request) {
	rawVal := r.PathValue("word")
	if !utf8.ValidString(rawVal) || len(rawVal) > seoWordMaxBytes || strings.TrimSpace(rawVal) == "" {
		w.Header().Set("Cache-Control", "public, max-age=600")
		http.Redirect(w, r, "/explore", http.StatusMovedPermanently)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=600")
	http.Redirect(w, r, "/word/"+url.PathEscape(rawVal), http.StatusMovedPermanently)
}

func (a *API) handleWordPage(w http.ResponseWriter, r *http.Request, _ *sampler.Snapshot) {
	rawVal := r.PathValue("word")
	if !utf8.ValidString(rawVal) || len(rawVal) > seoWordMaxBytes {
		a.serveWordNotFoundPage(w, r, "")
		return
	}
	trimmed := strings.TrimSpace(rawVal)
	if trimmed == "" {
		a.serveWordNotFoundPage(w, r, "")
		return
	}

	item, err := a.db.FetchWordByHeadword(r.Context(), trimmed, true)
	if err != nil {
		slog.WarnContext(r.Context(), "Word page lookup failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}
	if item == nil {
		a.serveWordNotFoundPage(w, r, trimmed)
		return
	}
	if item.Word != rawVal {
		w.Header().Set("Cache-Control", "public, max-age=600")
		http.Redirect(w, r, "/word/"+url.PathEscape(item.Word), http.StatusMovedPermanently)
		return
	}

	shell, err := a.seo.fetchShell(r.Context(), a.clk.Now)
	if err != nil {
		slog.WarnContext(r.Context(), "Word page shell unavailable", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	canonicalPath := "/word/" + url.PathEscape(item.Word)
	canonical := a.seo.absOrRel(canonicalPath)
	ogURL := ""
	if a.seo.baseURL != "" {
		ogURL = canonical
	}

	title := fmt.Sprintf("%s — 释义、音标与例句 | Open Daily English", item.Word)
	desc := buildWordDescription(*item)
	keywords := fmt.Sprintf("%s,%s 意思,%s 音标,%s 例句,英语单词", item.Word, item.Word, item.Word, item.Word)
	ldBytes, err := json.Marshal(ldGraph{
		Context: "https://schema.org",
		Graph: []any{
			definedTermLD{
				Type:        "DefinedTerm",
				Name:        item.Word,
				Description: desc,
				InLanguage:  "en",
				InDefinedTermSet: &definedTermSetLD{
					Type: "DefinedTermSet",
					Name: "Open Daily English",
				},
				URL: canonical,
			},
			breadcrumbListLD{
				Type: "BreadcrumbList",
				ItemListElement: []breadcrumbItemLD{
					{Type: "ListItem", Position: 1, Name: "首页", Item: a.seo.absOrRel("/")},
					{Type: "ListItem", Position: 2, Name: "探索", Item: a.seo.absOrRel("/explore")},
					{Type: "ListItem", Position: 3, Name: item.Word, Item: canonical},
				},
			},
		},
	})
	if err != nil {
		slog.WarnContext(r.Context(), "Word page JSON-LD marshal failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	var headBuf bytes.Buffer
	if err := seoHeadTmpl.Execute(&headBuf, seoHeadData{
		Title:       title,
		Description: desc,
		Keywords:    keywords,
		Canonical:   canonical,
		OGURL:       ogURL,
		OGImage:     a.seo.ogImageURL,
		JSONLD:      template.JS(ldBytes), //nolint:gosec // JSON-LD marshaled by encoding/json (escapes <, >, &).
	}); err != nil {
		slog.WarnContext(r.Context(), "Word page head template failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	bodyData := buildWordBodyData(*item)

	var bodyBuf bytes.Buffer
	if err := seoBodyTmpl.ExecuteTemplate(&bodyBuf, "word-page", bodyData); err != nil {
		slog.WarnContext(r.Context(), "Word page body template failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	page, ok := injectShell(shell, headBuf.Bytes(), bodyBuf.Bytes())
	if !ok {
		slog.WarnContext(r.Context(), "SEO shell markers missing; serving unmodified shell", "request_id", requestID(r.Context()))
	}
	writeHTMLPage(w, r, http.StatusOK, page, "public, max-age=0, s-maxage=600")
}

func buildWordBodyData(w lexicon.Word) seoWordBodyData {
	data := seoWordBodyData{
		Word:     w.Word,
		CEFR:     w.CEFR,
		Senses:   w.Senses[:min(len(w.Senses), seoMaxSenses)],
		Examples: w.Examples[:min(len(w.Examples), seoMaxExamples)],
	}
	if w.IPA != nil {
		data.IPAUK = strings.TrimSpace(w.IPA.UK)
		data.IPAUS = strings.TrimSpace(w.IPA.US)
	}
	return data
}

func (a *API) serveWordNotFoundPage(w http.ResponseWriter, r *http.Request, word string) {
	shell, err := a.seo.fetchShell(r.Context(), a.clk.Now)
	if err != nil {
		slog.WarnContext(r.Context(), "Word 404 shell unavailable", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	display := truncateRunes(word, 64)
	title := "未找到词条 | Open Daily English"
	desc := "Open Daily English 词库中未收录该词。"
	canonicalPath := "/explore"
	if display != "" {
		title = fmt.Sprintf("%s — 未找到词条 | Open Daily English", display)
		desc = truncateRunes(fmt.Sprintf("Open Daily English 词库中未收录“%s”。", display), seoDescMaxRunes)
		canonicalPath = "/word/" + url.PathEscape(display)
	}
	canonical := a.seo.absOrRel(canonicalPath)
	ogURL := ""
	if a.seo.baseURL != "" {
		ogURL = canonical
	}

	var headBuf bytes.Buffer
	if err := seoHeadTmpl.Execute(&headBuf, seoHeadData{
		Title:       title,
		Description: desc,
		Canonical:   canonical,
		OGURL:       ogURL,
		NoIndex:     true,
	}); err != nil {
		writeSEOUnavailable(w, r)
		return
	}

	bodyWord := display
	if bodyWord == "" {
		bodyWord = "未找到词条"
	}
	var bodyBuf bytes.Buffer
	if err := seoBodyTmpl.ExecuteTemplate(&bodyBuf, "notfound-page", struct{ Word string }{Word: bodyWord}); err != nil {
		writeSEOUnavailable(w, r)
		return
	}

	page, ok := injectShell(shell, headBuf.Bytes(), bodyBuf.Bytes())
	if !ok {
		slog.WarnContext(r.Context(), "SEO shell markers missing; serving unmodified shell", "request_id", requestID(r.Context()))
	}
	writeHTMLPage(w, r, http.StatusNotFound, page, "public, max-age=0, s-maxage=600")
}

func writeHTMLPage(w http.ResponseWriter, r *http.Request, status int, page []byte, cacheControl string) {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%d\x00", status)
	h.Write(page)
	tag := fmt.Sprintf(`"%x"`, h.Sum(nil))
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("ETag", tag)
	w.Header().Add("Vary", "Accept-Encoding")
	if status == http.StatusOK && matchesETag(r.Header.Values("If-None-Match"), tag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Length", strconv.Itoa(len(page)))
		w.WriteHeader(status)
		return
	}
	w.WriteHeader(status)
	_, _ = w.Write(page)
}

func writeSEOUnavailable(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusServiceUnavailable)
	if r.Method != http.MethodHead {
		_, _ = io.WriteString(w, "page temporarily unavailable\n")
	}
}

func buildWordBrief(w lexicon.Word) (brief, firstEN string) {
	var b strings.Builder
	b.WriteString(w.Word)
	if w.IPA != nil {
		ipa := strings.TrimSpace(w.IPA.US)
		if ipa == "" {
			ipa = strings.TrimSpace(w.IPA.UK)
		}
		if ipa != "" {
			b.WriteByte(' ')
			b.WriteString(ipa)
		}
	}

	var glosses []string
	for _, s := range w.Senses {
		if firstEN == "" && strings.TrimSpace(s.EN) != "" {
			firstEN = strings.TrimSpace(s.EN)
		}
		if len(glosses) >= 3 {
			continue
		}
		zh := strings.TrimSpace(s.ZH)
		en := strings.TrimSpace(s.EN)
		text := zh
		if text == "" {
			text = en
		}
		if text == "" {
			continue
		}
		if pos := strings.TrimSpace(s.POS); pos != "" {
			glosses = append(glosses, pos+" "+text)
		} else {
			glosses = append(glosses, text)
		}
	}

	if len(glosses) > 0 {
		b.WriteString("：")
		b.WriteString(strings.Join(glosses, "；"))
	}
	return b.String(), firstEN
}

func buildWordDescription(w lexicon.Word) string {
	brief, firstEN := buildWordBrief(w)
	if firstEN != "" && !strings.Contains(brief, firstEN) && utf8.RuneCountInString(brief) < seoDescMaxRunes-10 {
		brief += " — " + firstEN
	}
	return truncateRunes(brief, seoDescMaxRunes)
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	if maxRunes == 1 {
		return "…"
	}
	return string(runes[:maxRunes-1]) + "…"
}

func (a *API) handleRobots(w http.ResponseWriter, r *http.Request) {
	var b strings.Builder
	b.WriteString("User-agent: *\nAllow: /\nDisallow: /api/v1/quiz\n")
	if a.seo.baseURL != "" {
		b.WriteString("Sitemap: ")
		b.WriteString(a.seo.baseURL)
		b.WriteString("/sitemap.xml\n")
	}
	body := []byte(b.String())
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		return
	}
	_, _ = w.Write(body)
}

func (a *API) handleSitemapIndex(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	if a.seo.baseURL == "" {
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}

	today := clock.FormatDate(a.clk.Now())
	hasDaily := false
	cacheControl := "public, max-age=3600"
	cal, err := a.db.FetchDailyCalendar(r.Context(), "1970-01-01", today, today)
	if err != nil {
		slog.WarnContext(r.Context(), "Sitemap index daily calendar query failed", "request_id", requestID(r.Context()), "error", err)
		cacheControl = "public, max-age=60"
	} else if len(cal.Days) > 0 {
		hasDaily = true
	}

	words := snap.CoreHeadwords()
	chunks := (len(words) + sitemapChunkSize - 1) / sitemapChunkSize

	var buf bytes.Buffer
	buf.WriteString(xml.Header)
	buf.WriteString(`<sitemapindex xmlns="` + xmlNamespace + `">` + "\n")
	writeSitemapEntry(&buf, "sitemap", a.seo.baseURL+"/sitemaps/pages.xml", "")
	if hasDaily {
		writeSitemapEntry(&buf, "sitemap", a.seo.baseURL+"/sitemaps/daily.xml", "")
	}
	for i := 1; i <= chunks; i++ {
		writeSitemapEntry(&buf, "sitemap", fmt.Sprintf("%s/sitemaps/words-%d.xml", a.seo.baseURL, i), "")
	}
	buf.WriteString("</sitemapindex>\n")

	writeXMLResponse(w, r, buf.Bytes(), cacheControl)
}

type sitemapURL struct {
	loc     string
	lastmod string
}

func (a *API) handleSitemapFile(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	if a.seo.baseURL == "" {
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}

	file := r.PathValue("file")
	var urls []sitemapURL
	switch {
	case file == "pages.xml":
		today := clock.FormatDate(a.clk.Now())
		urls = make([]sitemapURL, 0, len(seoStaticPages))
		for _, p := range seoStaticPages {
			lm := ""
			if p == "/" {
				lm = today
			}
			urls = append(urls, sitemapURL{loc: a.seo.baseURL + p, lastmod: lm})
		}
	case file == "daily.xml":
		today := clock.FormatDate(a.clk.Now())
		cal, err := a.db.FetchDailyCalendar(r.Context(), "1970-01-01", today, today)
		if err != nil {
			slog.WarnContext(r.Context(), "Daily sitemap calendar query failed", "request_id", requestID(r.Context()), "error", err)
			writeSEOUnavailable(w, r)
			return
		}
		days := cal.Days
		if len(days) > sitemapChunkSize {
			days = days[len(days)-sitemapChunkSize:]
		}
		urls = make([]sitemapURL, 0, len(days))
		for _, d := range days {
			if d.Date == "" {
				continue
			}
			urls = append(urls, sitemapURL{
				loc:     a.seo.baseURL + "/daily/" + d.Date,
				lastmod: d.Date,
			})
		}
		if len(urls) == 0 {
			w.Header().Set("Cache-Control", "no-store")
			http.NotFound(w, r)
			return
		}
	case strings.HasPrefix(file, "words-") && strings.HasSuffix(file, ".xml"):
		numStr := strings.TrimSuffix(strings.TrimPrefix(file, "words-"), ".xml")
		n, err := strconv.Atoi(numStr)
		if err != nil || n < 1 || strconv.Itoa(n) != numStr {
			w.Header().Set("Cache-Control", "no-store")
			http.NotFound(w, r)
			return
		}
		words := snap.CoreHeadwords()
		chunks := (len(words) + sitemapChunkSize - 1) / sitemapChunkSize
		if n > chunks {
			w.Header().Set("Cache-Control", "no-store")
			http.NotFound(w, r)
			return
		}
		start := (n - 1) * sitemapChunkSize
		end := min(start+sitemapChunkSize, len(words))
		urls = make([]sitemapURL, 0, end-start)
		for _, hw := range words[start:end] {
			urls = append(urls, sitemapURL{loc: a.seo.baseURL + "/word/" + url.PathEscape(hw)})
		}
	default:
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}

	var buf bytes.Buffer
	buf.WriteString(xml.Header)
	buf.WriteString(`<urlset xmlns="` + xmlNamespace + `">` + "\n")
	for _, u := range urls {
		writeSitemapEntry(&buf, "url", u.loc, u.lastmod)
	}
	buf.WriteString("</urlset>\n")

	writeXMLResponse(w, r, buf.Bytes(), "public, max-age=3600")
}

func writeSitemapEntry(buf *bytes.Buffer, tag, loc, lastmod string) {
	buf.WriteString("  <")
	buf.WriteString(tag)
	buf.WriteString("><loc>")
	_ = xml.EscapeText(buf, []byte(loc))
	buf.WriteString("</loc>")
	if lastmod != "" {
		buf.WriteString("<lastmod>")
		_ = xml.EscapeText(buf, []byte(lastmod))
		buf.WriteString("</lastmod>")
	}
	buf.WriteString("</")
	buf.WriteString(tag)
	buf.WriteString(">\n")
}

func writeXMLResponse(w http.ResponseWriter, r *http.Request, body []byte, cacheControl string) {
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.Header().Set("Cache-Control", cacheControl)
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		return
	}
	_, _ = w.Write(body)
}
