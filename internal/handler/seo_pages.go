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

type personLD struct {
	Type string `json:"@type"`
	Name string `json:"name"`
}

type quotationLD struct {
	Type   string    `json:"@type"`
	Text   string    `json:"text"`
	Author *personLD `json:"author,omitempty"`
}

type webPageLD struct {
	Type          string        `json:"@type"`
	Name          string        `json:"name"`
	URL           string        `json:"url"`
	DatePublished string        `json:"datePublished"`
	InLanguage    string        `json:"inLanguage"`
	About         definedTermLD `json:"about"`
	Mentions      *quotationLD  `json:"mentions,omitempty"`
}

type seoDailyBodyData struct {
	Date        string
	Word        seoWordBodyData
	WordHref    string
	QuoteEN     string
	QuoteZH     string
	QuoteAuthor string
	PrevDate    string
	NextDate    string
}

type seoDailyUnavailableData struct {
	Heading string
	Message string
}

func (a *API) handleDailyTrailingSlash(w http.ResponseWriter, r *http.Request) {
	rawVal := r.PathValue("date")
	trimmed := strings.TrimSpace(rawVal)
	if !utf8.ValidString(rawVal) || len(rawVal) > seoWordMaxBytes || trimmed == "" || rawVal == "." || rawVal == ".." {
		w.Header().Set("Cache-Control", "public, max-age=600")
		http.Redirect(w, r, "/", http.StatusMovedPermanently)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=600")
	http.Redirect(w, r, "/daily/"+url.PathEscape(rawVal), http.StatusMovedPermanently)
}

func (a *API) handleDailyPage(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	now := a.clk.Now()
	today := clock.FormatDate(now)
	rollover := clock.SecondsUntilNextMidnight(now)

	rawDate := r.PathValue("date")
	if !isStrictDate(rawDate) {
		a.serveDailyUnavailablePage(w, r, http.StatusNotFound, "/", "无效日期 | Open Daily English", "请求的日期格式无效，请访问今日每日一词。", "无效日期", "请求的日期格式无效（需为 YYYY-MM-DD）。", "public, max-age=0, s-maxage=600")
		return
	}
	if rawDate > today {
		cc := fmt.Sprintf("public, max-age=0, s-maxage=%d", min(600, rollover))
		a.serveDailyUnavailablePage(w, r, http.StatusNotFound, "/daily/"+rawDate, rawDate+" 尚未发布 | Open Daily English", rawDate+" 的每日一词尚未发布。", rawDate+" 每日一词", "该日期的每日一词尚未发布。", cc)
		return
	}

	resolved, err := a.resolveDailyEdition(r.Context(), rawDate, today, snap, true)
	if err != nil {
		slog.WarnContext(r.Context(), "Daily page edition lookup failed", "request_id", requestID(r.Context()), "date", rawDate, "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	persisted := resolved.Persisted && resolved.FallbackFrom == "" && resolved.Edition.Date == rawDate
	if !persisted {
		a.serveDailyUnavailablePage(w, r, http.StatusOK, "/daily/"+rawDate, rawDate+" 无存档 | Open Daily English", rawDate+" 暂无每日一词历史存档。", rawDate+" 每日一词", "该日期无存档，你可以查看今日单词或浏览词库。", "public, max-age=0, s-maxage=60")
		return
	}

	shell, err := a.seo.fetchShell(r.Context(), a.clk.Now)
	if err != nil {
		slog.WarnContext(r.Context(), "Daily page shell unavailable", "request_id", requestID(r.Context()), "date", rawDate, "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	var prevDate, nextDate string
	if dTime, err := time.Parse(time.DateOnly, rawDate); err == nil {
		fromDate := dTime.AddDate(0, 0, -45).Format(time.DateOnly)
		toDate := min(dTime.AddDate(0, 0, 45).Format(time.DateOnly), today)
		cal, calErr := a.db.FetchDailyCalendar(r.Context(), fromDate, toDate, today)
		if calErr != nil {
			slog.WarnContext(r.Context(), "Daily page neighbor lookup failed", "request_id", requestID(r.Context()), "date", rawDate, "error", calErr)
		} else {
			for _, day := range cal.Days {
				if day.Date == "" {
					continue
				}
				if day.Date < rawDate && (prevDate == "" || day.Date > prevDate) {
					prevDate = day.Date
				}
				if day.Date > rawDate && (nextDate == "" || day.Date < nextDate) {
					nextDate = day.Date
				}
			}
		}
	}

	ed := resolved.Edition
	canonicalPath := "/daily/" + rawDate
	canonical := a.seo.absOrRel(canonicalPath)
	ogURL := ""
	if a.seo.baseURL != "" {
		ogURL = canonical
	}
	wordPath := "/word/" + url.PathEscape(ed.Word.Word)

	title := fmt.Sprintf("%s 每日一词：%s — 释义、音标与例句 | Open Daily English", rawDate, ed.Word.Word)
	brief, _ := buildWordBrief(ed.Word)
	desc := truncateRunes(fmt.Sprintf("%s 的每日一词 %s", rawDate, brief), seoDescMaxRunes)
	keywords := fmt.Sprintf("%s,每日一词,%s,英语单词", ed.Word.Word, rawDate)

	quoteEN := strings.TrimSpace(ed.Quote.EN)
	quoteZH := strings.TrimSpace(ed.Quote.ZH)
	quoteAuthor := strings.TrimSpace(ed.Quote.Author)

	var mentions *quotationLD
	if quoteEN != "" {
		mentions = &quotationLD{
			Type: "Quotation",
			Text: quoteEN,
		}
		if quoteAuthor != "" {
			mentions.Author = &personLD{Type: "Person", Name: quoteAuthor}
		}
	}

	ldBytes, err := json.Marshal(ldGraph{
		Context: "https://schema.org",
		Graph: []any{
			breadcrumbListLD{
				Type: "BreadcrumbList",
				ItemListElement: []breadcrumbItemLD{
					{Type: "ListItem", Position: 1, Name: "首页", Item: a.seo.absOrRel("/")},
					{Type: "ListItem", Position: 2, Name: rawDate + " 每日一词", Item: canonical},
				},
			},
			webPageLD{
				Type:          "WebPage",
				Name:          title,
				URL:           canonical,
				DatePublished: rawDate,
				InLanguage:    "zh-CN",
				About: definedTermLD{
					Type:       "DefinedTerm",
					Name:       ed.Word.Word,
					URL:        a.seo.absOrRel(wordPath),
					InLanguage: "en",
				},
				Mentions: mentions,
			},
		},
	})
	if err != nil {
		slog.WarnContext(r.Context(), "Daily page JSON-LD marshal failed", "request_id", requestID(r.Context()), "date", rawDate, "error", err)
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
		slog.WarnContext(r.Context(), "Daily page head template failed", "request_id", requestID(r.Context()), "date", rawDate, "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	bodyData := seoDailyBodyData{
		Date:        rawDate,
		Word:        buildWordBodyData(ed.Word),
		WordHref:    wordPath,
		QuoteEN:     quoteEN,
		QuoteZH:     quoteZH,
		QuoteAuthor: quoteAuthor,
		PrevDate:    prevDate,
		NextDate:    nextDate,
	}

	var bodyBuf bytes.Buffer
	if err := seoBodyTmpl.ExecuteTemplate(&bodyBuf, "daily-page", bodyData); err != nil {
		slog.WarnContext(r.Context(), "Daily page body template failed", "request_id", requestID(r.Context()), "date", rawDate, "error", err)
		writeSEOUnavailable(w, r)
		return
	}

	page, ok := injectShell(shell, headBuf.Bytes(), bodyBuf.Bytes())
	if !ok {
		slog.WarnContext(r.Context(), "SEO shell markers missing; serving unmodified shell", "request_id", requestID(r.Context()))
	}
	cacheControl := "public, max-age=0, s-maxage=600"
	if rawDate == today {
		cacheControl = fmt.Sprintf("public, max-age=0, s-maxage=%d", min(600, rollover))
	}
	writeHTMLPage(w, r, http.StatusOK, page, cacheControl)
}

func (a *API) serveDailyUnavailablePage(w http.ResponseWriter, r *http.Request, status int, canonicalPath, title, desc, heading, message, cacheControl string) {
	shell, err := a.seo.fetchShell(r.Context(), a.clk.Now)
	if err != nil {
		slog.WarnContext(r.Context(), "Daily unavailable shell fetch failed", "request_id", requestID(r.Context()), "error", err)
		writeSEOUnavailable(w, r)
		return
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

	var bodyBuf bytes.Buffer
	if err := seoBodyTmpl.ExecuteTemplate(&bodyBuf, "daily-unavailable-page", seoDailyUnavailableData{
		Heading: heading,
		Message: message,
	}); err != nil {
		writeSEOUnavailable(w, r)
		return
	}

	page, ok := injectShell(shell, headBuf.Bytes(), bodyBuf.Bytes())
	if !ok {
		slog.WarnContext(r.Context(), "SEO shell markers missing; serving unmodified shell", "request_id", requestID(r.Context()))
	}
	writeHTMLPage(w, r, status, page, cacheControl)
}
