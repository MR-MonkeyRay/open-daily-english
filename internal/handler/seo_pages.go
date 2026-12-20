package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

const seoHomeKeywords = "每日一词,英语单词,英语学习,双语词典,English word of the day"

type webSiteLD struct {
	Type        string   `json:"@type"`
	Name        string   `json:"name"`
	URL         string   `json:"url"`
	Description string   `json:"description"`
	InLanguage  []string `json:"inLanguage"`
}

type seoRecentItem struct {
	Date string
	Word string
}

type seoHomeBodyData struct {
	Word        seoWordBodyData
	WordHref    string
	QuoteEN     string
	QuoteZH     string
	QuoteAuthor string
	Recent      []seoRecentItem
}

func isStrictDate(s string) bool {
	if len(s) != len(time.DateOnly) {
		return false
	}
	t, err := time.Parse(time.DateOnly, s)
	return err == nil && t.Format(time.DateOnly) == s
}

func legacyHomeRedirectTarget(rawQuery string) (string, bool) {
	if rawQuery == "" {
		return "", false
	}
	q, err := url.ParseQuery(rawQuery)
	if err != nil {
		return "", false
	}
	if !q.Has("view") && !q.Has("word") && !q.Has("date") {
		return "", false
	}

	view := strings.TrimSpace(q.Get("view"))
	word := strings.TrimSpace(q.Get("word"))
	dateStr := strings.TrimSpace(q.Get("date"))

	q.Del("view")
	q.Del("word")
	q.Del("date")

	var targetPath string
	switch view {
	case "explore":
		if word != "" && word != "." && word != ".." && utf8.ValidString(word) && len(word) <= seoWordMaxBytes {
			targetPath = "/word/" + url.PathEscape(word)
		} else {
			targetPath = "/explore"
		}
	case "quiz", "stats", "docs":
		targetPath = "/" + view
	default:
		if isStrictDate(dateStr) {
			targetPath = "/daily/" + dateStr
		} else {
			targetPath = "/"
		}
	}

	if enc := q.Encode(); enc != "" {
		return targetPath + "?" + enc, true
	}
	return targetPath, true
}

func (a *API) handleHomePage(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	if target, ok := legacyHomeRedirectTarget(r.URL.RawQuery); ok {
		w.Header().Set("Cache-Control", "public, max-age=600")
		http.Redirect(w, r, target, http.StatusMovedPermanently)
		return
	}

	now := a.clk.Now()
	today := clock.FormatDate(now)
	rollover := clock.SecondsUntilNextMidnight(now)

	resolved, err := a.resolveDailyEdition(r.Context(), today, today, snap, true)
	if err != nil {
		slog.WarnContext(r.Context(), "Home page daily edition lookup failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	var recentItems []seoRecentItem
	y, m, d := now.Date()
	yesterday := time.Date(y, m, d-1, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
	recent, err := a.db.FetchDailyHistory(r.Context(), yesterday, 7)
	if err != nil {
		slog.WarnContext(r.Context(), "Home page history fetch failed", "request_id", requestID(r.Context()), "error", err)
	} else {
		for _, item := range recent {
			if item.Date == "" || item.Date == today || item.Word.Word == "" {
				continue
			}
			recentItems = append(recentItems, seoRecentItem{
				Date: item.Date,
				Word: item.Word.Word,
			})
			if len(recentItems) == 7 {
				break
			}
		}
	}

	shell, err := a.seo.fetchShell(r.Context(), a.clk.Now)
	if err != nil {
		slog.WarnContext(r.Context(), "Home page shell unavailable", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	ed := resolved.Edition
	canonical := a.seo.absOrRel("/")
	ogURL := ""
	if a.seo.baseURL != "" {
		ogURL = canonical
	}
	wordPath := "/word/" + url.PathEscape(ed.Word.Word)

	title := fmt.Sprintf("Open Daily English — 每日一词：%s", ed.Word.Word)
	brief, _ := buildWordBrief(ed.Word)
	desc := truncateRunes("今日单词 "+brief+"。开源中英双语每日一词、词典探索与多格式公共 API。", seoDescMaxRunes)

	ldBytes, err := json.Marshal(ldGraph{
		Context: "https://schema.org",
		Graph: []any{
			webSiteLD{
				Type:        "WebSite",
				Name:        "Open Daily English",
				URL:         canonical,
				Description: desc,
				InLanguage:  []string{"zh-CN", "en"},
			},
			definedTermLD{
				Type:        "DefinedTerm",
				Name:        ed.Word.Word,
				Description: buildWordDescription(ed.Word),
				InLanguage:  "en",
				URL:         a.seo.absOrRel(wordPath),
			},
		},
	})
	if err != nil {
		slog.WarnContext(r.Context(), "Home page JSON-LD marshal failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	var headBuf bytes.Buffer
	if err := seoHeadTmpl.Execute(&headBuf, seoHeadData{
		Title:       title,
		Description: desc,
		Keywords:    seoHomeKeywords,
		Canonical:   canonical,
		OGURL:       ogURL,
		OGImage:     a.seo.ogImageURL,
		JSONLD:      template.JS(ldBytes), //nolint:gosec // JSON-LD marshaled by encoding/json (escapes <, >, &).
	}); err != nil {
		slog.WarnContext(r.Context(), "Home page head template failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	bodyData := seoHomeBodyData{
		Word:        buildWordBodyData(ed.Word),
		WordHref:    wordPath,
		QuoteEN:     strings.TrimSpace(ed.Quote.EN),
		QuoteZH:     strings.TrimSpace(ed.Quote.ZH),
		QuoteAuthor: strings.TrimSpace(ed.Quote.Author),
		Recent:      recentItems,
	}

	var bodyBuf bytes.Buffer
	if err := seoBodyTmpl.ExecuteTemplate(&bodyBuf, "home-page", bodyData); err != nil {
		slog.WarnContext(r.Context(), "Home page body template failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	page, ok := injectShell(shell, headBuf.Bytes(), bodyBuf.Bytes())
	if !ok {
		slog.WarnContext(r.Context(), "SEO shell markers missing; serving unmodified shell", "request_id", requestID(r.Context()))
	}
	cacheControl := fmt.Sprintf("public, max-age=0, s-maxage=%d", min(600, rollover))
	writeHTMLPage(w, r, http.StatusOK, page, cacheControl)
}
