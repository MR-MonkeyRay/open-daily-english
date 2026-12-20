// Package handler implements the HTTP routing, validation, and rate-limiting layer.
package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

type ctxKey string

const pathExtKey ctxKey = "ode_path_ext"

const queryParamsKey ctxKey = "ode_query_params"

func requestQuery(r *http.Request) url.Values {
	params, _ := r.Context().Value(queryParamsKey).(url.Values)
	return params
}

// LicenseNotice summarizes upstream open-license corpus attributions in response metadata.
const LicenseNotice = "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."

var (
	allFormatsSet  = stringSet(formatter.AllFormats)
	historyFmtSet  = stringSet([]string{"json", "csv", "xml", "yaml", "markdown"})
	calendarFmtSet = stringSet([]string{"json", "csv", "yaml"})
	metaFmtSet     = stringSet([]string{"json", "yaml"})
	wordFmtSet     = stringSet([]string{"json", "text", "markdown", "xml", "yaml", "svg"})
	searchFmtSet   = stringSet([]string{formatter.FormatJSON})
	validInclude   = stringSet([]string{"ipa", "senses", "zh", "en", "examples", "exchange", "tags"})
	extEndpoints   = map[string]bool{
		"/api/v1/daily":          true,
		"/api/v1/daily/history":  true,
		"/api/v1/daily/calendar": true,
		"/api/v1/words/random":   true,
		quizPath:                 true,
		"/api/v1/quotes/random":  true,
		"/api/v1/meta":           true,
		"/api/v1/stats":          true,
	}
)

// clockSource is a consumer-side minimal interface satisfied by *clock.Host and test fakes.
type clockSource interface {
	Now() time.Time
	TimezoneName() string
}

// dataStore is the consumer-side persistence contract satisfied by *store.MySQL and unit-test fakes.
type dataStore interface {
	Ping(ctx context.Context) error
	ResolveDailyEdition(
		ctx context.Context,
		targetDate, todayDate, serverTZ, salt string,
		snap *sampler.Snapshot,
		includeExamples bool,
	) (lexicon.DailyResolution, error)
	FetchDailyHistory(ctx context.Context, beforeDate string, days int) ([]lexicon.DailyEdition, error)
	FetchEditionsSummary(ctx context.Context, today string) (*lexicon.EditionsSummary, error)
	FetchDailyCalendar(ctx context.Context, fromDate, toDate, maxDate string) (lexicon.DailyCalendar, error)
	FetchWordsByIDs(ctx context.Context, ids []uint32, includeExamples bool) ([]lexicon.Word, error)
	WithQuizRead(ctx context.Context, snapshotVersion uint64, read func(quiz.Reader) error) error
	FetchQuotesByIDs(ctx context.Context, ids []uint32) ([]lexicon.Quote, error)
	FetchWordByHeadword(ctx context.Context, headword string, includeExamples bool) (*lexicon.Word, error)
	SearchWords(ctx context.Context, query string, limit int) ([]lexicon.Word, error)
}

// snapshotProvider returns the active lock-free lexical snapshot (satisfied by *store.Reloader).
type snapshotProvider interface {
	Snapshot() *sampler.Snapshot
	SnapshotReloadFailures() uint64
}

// Options configures security, CORS, and optional application-level rate limiting on API.
type Options struct {
	QueryTimeout         time.Duration
	Salt                 string
	CORSAllowOrigin      string
	TrustedProxyPrefixes []netip.Prefix
	RateLimitEnabled     bool
	RateLimitRPS         float64
	RateLimitBurst       int
	UsageStats           *usagestats.Collector
	StatsRefreshInterval time.Duration
	SEOBaseURL           string
	SEOShellURL          string
	SEOOGImageURL        string
	SEOShellFetcher      func(context.Context) ([]byte, error)
}

// API serves the auth-free public REST endpoints for Open Daily English.
type API struct {
	queryTimeout   time.Duration
	db             dataStore
	mgr            snapshotProvider
	clk            clockSource
	salt           string
	corsOrigin     string
	trustedProxies []netip.Prefix
	limiter        *ipLimiter
	health         healthState
	dailyCache     dailyCache
	metrics        apiMetrics
	usageStats     *usagestats.Collector
	stats          statsState
	seo            seoState
}

// New constructs an API handler wired to db, mgr, clk, and opts.
// Application-level rate limiting is disabled unless opts.RateLimitEnabled is true.
func New(
	db dataStore,
	mgr snapshotProvider,
	clk clockSource,
	opts Options,
) *API {
	corsOrigin := strings.TrimSpace(opts.CORSAllowOrigin)
	if corsOrigin == "" {
		corsOrigin = "*"
	}
	salt := strings.TrimSpace(opts.Salt)
	if salt == "" {
		salt = config.DefaultDailySecretSalt
	}
	var lim *ipLimiter
	if opts.RateLimitEnabled {
		lim = newIPLimiter(opts.RateLimitRPS, opts.RateLimitBurst)
	}
	if opts.StatsRefreshInterval <= 0 {
		opts.StatsRefreshInterval = config.Default().Stats.RefreshInterval
	}
	return &API{
		queryTimeout:   opts.QueryTimeout,
		db:             db,
		mgr:            mgr,
		clk:            clk,
		salt:           salt,
		corsOrigin:     corsOrigin,
		trustedProxies: opts.TrustedProxyPrefixes,
		limiter:        lim,
		usageStats:     opts.UsageStats,
		stats:          statsState{interval: opts.StatsRefreshInterval},
		seo:            newSEOState(opts.SEOBaseURL, opts.SEOShellURL, opts.SEOOGImageURL, opts.SEOShellFetcher),
		metrics: apiMetrics{
			requests:  make(map[requestSeries]uint64),
			durations: make(map[string]*durationHistogram),
		},
	}
}

// Routes returns the configured HTTP handler with CORS, rate-limiting, and extension routing.
func (a *API) Routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /metrics", a.handleMetrics)
	mux.HandleFunc("GET /livez", a.handleLivez)
	mux.HandleFunc("GET /readyz", a.handleReadyz)
	mux.HandleFunc("GET /healthz", a.handleReadyz)
	mux.HandleFunc("GET /api/v1/meta", a.handleMeta)
	mux.HandleFunc("GET /api/v1/stats", a.handleStats)

	mux.HandleFunc("GET /api/v1/daily", a.requireDataset(a.handleDaily))
	mux.HandleFunc("GET /api/v1/daily/history", a.requireDataset(a.handleDailyHistory))
	mux.HandleFunc("GET /api/v1/daily/calendar", a.requireDataset(a.handleDailyCalendar))

	mux.HandleFunc("GET /api/v1/words/random", a.requireDataset(a.handleRandomWords))
	mux.HandleFunc("GET "+quizPath, a.requireDataset(a.handleQuiz))

	mux.HandleFunc("GET /api/v1/quotes/random", a.requireDataset(a.handleRandomQuotes))

	mux.HandleFunc("GET /api/v1/dictionary", a.requireDataset(a.handleWordSearch))
	mux.HandleFunc("GET /api/v1/dictionary/{word}", a.requireDataset(a.handleWordLookup))
	mux.HandleFunc("GET /api/v1/words/{word}", a.requireDataset(a.handleWordLookup))

	mux.HandleFunc("GET /{$}", a.requireDataset(a.handleHomePage))
	mux.HandleFunc("GET /daily/{date}", a.requireDataset(a.handleDailyPage))
	mux.HandleFunc("GET /daily/{date}/{$}", a.handleDailyTrailingSlash)
	mux.HandleFunc("GET /word/{word}", a.requireDataset(a.handleWordPage))
	mux.HandleFunc("GET /word/{word}/{$}", a.handleWordTrailingSlash)
	mux.HandleFunc("GET /robots.txt", a.handleRobots)
	mux.HandleFunc("GET /sitemap.xml", a.requireDataset(a.handleSitemapIndex))
	mux.HandleFunc("GET /sitemaps/{file}", a.requireDataset(a.handleSitemapFile))

	return a.observeRequest(mux)
}

// requireDataset checks readiness once and passes the same snapshot to the data handler.
func (a *API) requireDataset(next func(http.ResponseWriter, *http.Request, *sampler.Snapshot)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		snap := a.mgr.Snapshot()
		if !datasetReady(snap) {
			writeDatasetNotReady(w, r)
			return
		}
		w.Header().Set("X-Dataset-Version", strconv.FormatUint(snap.Version, 10))
		next(w, r, snap)
	}
}

func datasetReady(snap *sampler.Snapshot) bool {
	return snap != nil && snap.Version > 0 && snap.HasWords() && len(snap.Quotes) > 0
}

func writeDatasetNotReady(w http.ResponseWriter, r *http.Request) {
	writeServerError(w, r, http.StatusServiceUnavailable, "Dataset Not Ready", "snapshot readiness", nil)
}

func pathExtFromContext(r *http.Request) string {
	ext, _ := r.Context().Value(pathExtKey).(string)
	return ext
}

func (a *API) handleLivez(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = fmt.Fprintln(w, `{"status":"ok"}`)
}

func (a *API) handleReadyz(w http.ResponseWriter, r *http.Request) {
	snap := a.mgr.Snapshot()
	if !datasetReady(snap) {
		writeDatasetNotReady(w, r)
		return
	}
	if !a.databaseReady(r.Context()) {
		// The shared probe has its own failure log; waiters only write a response.
		writeServerError(w, r, http.StatusServiceUnavailable, "Database Unavailable", healthProbeOp, nil)
		return
	}
	w.Header().Set("X-Dataset-Version", strconv.FormatUint(snap.Version, 10))
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = fmt.Fprintf(w, `{"status":"ok","version":%q,"dataset_version":%d,"server_timezone":%q}`+"\n", version.Current().Version, snap.Version, a.clk.TimezoneName())
}

func (a *API) handleMeta(w http.ResponseWriter, r *http.Request) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "format"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), pathExtFromContext(r), metaFmtSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}

	snap := a.mgr.Snapshot()
	if snap == nil {
		formatter.WriteProblem(w, http.StatusServiceUnavailable, "Snapshot Not Ready", "lexical snapshot is not initialized")
		return
	}

	now := a.clk.Now()
	payload := lexicon.ServiceMeta{
		Service:         "open-daily-english",
		Version:         version.Current().Version,
		DatasetVersion:  snap.Version,
		WordCount:       snap.WordCount,
		ExampleCount:    snap.ExampleCount,
		QuoteCount:      snap.QuoteCount,
		UpdatedAt:       snap.UpdatedAt,
		ServerDate:      clock.FormatDate(now),
		ServerTimezone:  a.clk.TimezoneName(),
		UTCOffset:       clock.FormatUTCOffset(now),
		Formats:         formatter.AllFormats,
		CEFRLevels:      snap.CEFRStats,
		POSList:         snap.POSStats,
		Tags:            snap.TagStats,
		QuoteCategories: snap.QuoteCatStats,
		Attributions: []string{
			"skywind3000/ECDICT (MIT License)",
			"Kaikki.org / Wiktionary via Wiktextract (CC BY-SA 4.0)",
			"Open English WordNet (CC BY 4.0)",
			"CEFR-J Vocabulary Profile v1.5 (Tono Lab, TUFS; attribution required)",
			"Octanove Vocabulary Profile C1/C2 v1.0 (CC BY-SA 4.0)",
			"New General Service List 1.2 (CC BY-SA 4.0)",
			"Tatoeba & ManyThings.org bilingual sentences (CC BY 2.0 FR)",
			"CC-CEDICT, MDBG (CC BY-SA 4.0)",
			"chinese-poetry/chinese-poetry Analects text (MIT License)",
			"The Analects, tr. James Legge (public domain), Standard Ebooks edition (CC0 1.0)",
			"English Wikiquote (CC BY-SA 4.0)",
			"Open Daily English curated entries (CC0 1.0 / public domain where marked)",
		},
	}

	w.Header().Set("Cache-Control", "public, max-age=60")
	env := lexicon.Envelope{
		Data: payload,
		Meta: a.buildMeta(now, snap.Version, 0, "", ""),
	}
	renderResponse(w, r, format, env, formatter.Options{})
}

func (a *API) handleDaily(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "date", "include", "ipa_variant", "format", "theme", "select", "examples"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), pathExtFromContext(r), allFormatsSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}
	setUsageRoute(r, "daily", format)

	includeSet, ipaVar, includeEx, err := parseProjectionParams(query)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Projection Parameter", err.Error())
		return
	}

	now := a.clk.Now()
	today := clock.FormatDate(now)
	targetDate := strings.TrimSpace(query.Get("date"))
	if targetDate == "" {
		targetDate = today
	} else {
		if _, err := time.Parse(time.DateOnly, targetDate); err != nil {
			formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Date Format", "date parameter must follow YYYY-MM-DD")
			return
		}
		if targetDate > today {
			formatter.WriteProblem(
				w,
				http.StatusBadRequest,
				"Future Date Forbidden",
				fmt.Sprintf("requested date %s exceeds server local date %s (%s)", targetDate, today, a.clk.TimezoneName()),
			)
			return
		}
	}

	resolved, err := a.resolveDailyEdition(r.Context(), targetDate, today, snap, includeEx)
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Daily Resolution Error", "daily resolve", err)
		return
	}

	ed := resolved.Edition
	ed.Word = lexicon.ProjectWord(ed.Word, includeSet, ipaVar)

	nextRollover := clock.NextRollover(now)
	rollover := clock.SecondsUntilNextMidnight(now)
	if targetDate == today {
		w.Header().Set("Cache-Control", publicCache(min(60, rollover), min(600, rollover)))
	} else if resolved.Persisted && resolved.FallbackFrom == "" && ed.Date == targetDate {
		w.Header().Set("Cache-Control", "public, max-age=86400, immutable")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=60")
	}

	meta := a.buildMeta(now, snap.Version, 1, "", resolved.FallbackFrom)
	meta.NextRolloverInSec = rollover //nolint:staticcheck // Retained for backwards compatibility.
	meta.NextRolloverAt = nextRollover.Format(time.RFC3339)

	renderResponse(w, r, format, lexicon.Envelope{Data: &ed, Meta: meta}, formatter.Options{
		Selector: query.Get("select"),
		Theme:    query.Get("theme"),
	})
}

func (a *API) handleDailyHistory(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "days", "before", "format"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), pathExtFromContext(r), historyFmtSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}
	setUsageRoute(r, "daily_history", format)

	now := a.clk.Now()
	today := clock.FormatDate(now)

	days, err := parseIntParam(query, "days", 7, 1, 30)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Days Parameter", err.Error())
		return
	}

	before := strings.TrimSpace(query.Get("before"))
	if before == "" {
		before = today
	} else {
		if _, err := time.Parse(time.DateOnly, before); err != nil || before > today {
			formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Before Parameter", "before must be YYYY-MM-DD not exceeding server local date")
			return
		}
	}

	if before == today {
		a.warmUpToday(r, today, snap, "Daily history warm-up failed")
	}

	items, err := a.db.FetchDailyHistory(r.Context(), before, days)
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "History Query Error", "daily history query", err)
		return
	}

	rollover := clock.SecondsUntilNextMidnight(now)
	w.Header().Set("Cache-Control", publicCache(min(60, rollover), min(600, rollover)))
	meta := a.buildMeta(now, snap.Version, len(items), "", "")
	renderResponse(w, r, format, lexicon.Envelope{Data: items, Meta: meta}, formatter.Options{})
}

func (a *API) handleDailyCalendar(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "month", "format"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), pathExtFromContext(r), calendarFmtSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}
	setUsageRoute(r, "daily_calendar", format)

	now := a.clk.Now()
	today := clock.FormatDate(now)
	currentMonth := today[:len("2006-01")]

	month := strings.TrimSpace(query.Get("month"))
	if month == "" {
		month = currentMonth
	}
	monthStart, err := time.Parse("2006-01", month)
	if err != nil || month > currentMonth {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Month Parameter", "month must be YYYY-MM not exceeding server local month")
		return
	}
	fromDate := month + "-01"
	toDate := min(clock.FormatDate(monthStart.AddDate(0, 1, -1)), today)

	if month == currentMonth {
		a.warmUpToday(r, today, snap, "Daily calendar warm-up failed")
	}

	cal, err := a.db.FetchDailyCalendar(r.Context(), fromDate, toDate, today)
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Calendar Query Error", "daily calendar query", err)
		return
	}
	cal.Month = month

	rollover := clock.SecondsUntilNextMidnight(now)
	w.Header().Set("Cache-Control", publicCache(min(60, rollover), min(600, rollover)))
	meta := a.buildMeta(now, snap.Version, len(cal.Days), "", "")
	renderResponse(w, r, format, lexicon.Envelope{Data: &cal, Meta: meta}, formatter.Options{})
}

// warmUpToday materializes today's edition so a listing that ends today
// includes it. A failure is logged and the listing shows what is stored.
func (a *API) warmUpToday(r *http.Request, today string, snap *sampler.Snapshot, msg string) {
	if _, err := a.db.ResolveDailyEdition(r.Context(), today, today, a.clk.TimezoneName(), a.salt, snap, false); err != nil {
		slog.WarnContext(r.Context(), msg, "request_id", requestID(r.Context()), "error", err)
	}
}

func (a *API) handleRandomWords(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	if err := validateAllowedParams(
		query,
		"pool", "count", "seed", "cefr", "tag", "pos", "diff",
		"min_len", "max_len", "include", "examples", "ipa_variant",
		"format", "theme", "select",
	); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), pathExtFromContext(r), allFormatsSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}
	setUsageRoute(r, "random_words", format)

	pool, specified := query["pool"]
	if specified && (len(pool) != 1 || (pool[0] != "core" && pool[0] != "all")) {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Pool Parameter", "pool must be core or all")
		return
	}
	coreOnly := !specified || pool[0] == "core"

	count, err := parseIntParam(query, "count", 1, 1, 50)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Count Parameter", err.Error())
		return
	}
	diff, err := parseIntParam(query, "diff", 0, 0, 5)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Diff Parameter", err.Error())
		return
	}
	minLen, err := parseIntParam(query, "min_len", 0, 0, 64)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Min Length Parameter", err.Error())
		return
	}
	maxLen, err := parseIntParam(query, "max_len", 0, 0, 64)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Max Length Parameter", err.Error())
		return
	}
	if maxLen > 0 && minLen > maxLen {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Length Range", "min_len cannot exceed max_len")
		return
	}

	posMask, err := parsePOSMask(query.Get("pos"))
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid POS Parameter", err.Error())
		return
	}
	cefrSet, err := parseCEFRSet(query.Get("cefr"))
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid CEFR Parameter", err.Error())
		return
	}
	tagSet := parseCSVSet(query.Get("tag"))
	includeSet, ipaVar, includeEx, err := parseProjectionParams(query)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Projection Parameter", err.Error())
		return
	}

	seed := strings.TrimSpace(query.Get("seed"))
	ids := snap.SampleWords(sampler.WordFilter{
		CoreOnly: coreOnly,
		Count:    count,
		Seed:     seed,
		CEFRs:    cefrSet,
		Tags:     tagSet,
		POSMask:  posMask,
		Diff:     diff,
		MinLen:   minLen,
		MaxLen:   maxLen,
	})

	words, err := a.db.FetchWordsByIDs(r.Context(), ids, includeEx)
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Word Query Error", "random words query", err)
		return
	}
	if len(words) > 0 {
		if u := usageForRequest(r); u != nil {
			u.event.CEFR = mapKeys(cefrSet)
			u.event.Tags = mapKeys(tagSet)
		}
	}
	for i := range words {
		words[i] = lexicon.ProjectWord(words[i], includeSet, ipaVar)
	}

	if seed != "" {
		w.Header().Set("Cache-Control", "public, max-age=86400")
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}

	now := a.clk.Now()
	meta := a.buildMeta(now, snap.Version, len(words), seed, "")
	renderResponse(w, r, format, lexicon.Envelope{Data: words, Meta: meta}, formatter.Options{
		Selector: query.Get("select"),
		Theme:    query.Get("theme"),
	})
}

func (a *API) handleRandomQuotes(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "count", "seed", "category", "min_len", "max_len", "format", "theme", "select"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), pathExtFromContext(r), allFormatsSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}
	setUsageRoute(r, "random_quotes", format)

	count, err := parseIntParam(query, "count", 1, 1, 20)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Count Parameter", err.Error())
		return
	}
	minLen, err := parseIntParam(query, "min_len", 0, 0, 1000)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Min Length Parameter", err.Error())
		return
	}
	maxLen, err := parseIntParam(query, "max_len", 0, 0, 1000)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Max Length Parameter", err.Error())
		return
	}
	if maxLen > 0 && minLen > maxLen {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Length Range", "min_len cannot exceed max_len")
		return
	}

	seed := strings.TrimSpace(query.Get("seed"))
	cats := parseCSVSet(query.Get("category"))
	ids := snap.SampleQuotes(sampler.QuoteFilter{
		Count:      count,
		Seed:       seed,
		Categories: cats,
		MinLen:     minLen,
		MaxLen:     maxLen,
	})

	quotes, err := a.db.FetchQuotesByIDs(r.Context(), ids)
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Quote Query Error", "random quotes query", err)
		return
	}

	if seed != "" {
		w.Header().Set("Cache-Control", "public, max-age=86400")
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}

	now := a.clk.Now()
	meta := a.buildMeta(now, snap.Version, len(quotes), seed, "")
	renderResponse(w, r, format, lexicon.Envelope{Data: quotes, Meta: meta}, formatter.Options{
		Selector: query.Get("select"),
		Theme:    query.Get("theme"),
	})
}

func countASCIILetters(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') {
			n++
		}
	}
	return n
}

func (a *API) handleWordSearch(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "q", "limit", "ipa_variant"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), "", searchFmtSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}
	setUsageRoute(r, "dictionary_search", format)

	rawQ := strings.TrimSpace(query.Get("q"))
	if utf8.RuneCountInString(rawQ) > 64 {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", "q must contain at most 64 characters after trimming")
		return
	}
	if countASCIILetters(rawQ) < 3 {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", "q must contain at least 3 letters")
		return
	}

	limit := 8
	if rawLimit := strings.TrimSpace(query.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v < 1 || v > 20 {
			formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", "limit must be an integer between 1 and 20")
			return
		}
		limit = v
	}

	includeSet, ipaVar, _, err := parseProjectionParams(query)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Projection Parameter", err.Error())
		return
	}

	items, err := a.db.SearchWords(r.Context(), rawQ, limit)
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Lookup Error", "word search", err)
		return
	}

	projected := make([]lexicon.Word, 0, len(items))
	for _, item := range items {
		projected = append(projected, lexicon.ProjectWord(item, includeSet, ipaVar))
	}

	w.Header().Set("Cache-Control", "public, max-age=300")
	now := a.clk.Now()
	meta := a.buildMeta(now, snap.Version, len(projected), "", "")
	renderResponse(w, r, format, lexicon.Envelope{Data: projected, Meta: meta}, formatter.Options{})
}

func (a *API) handleWordLookup(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "include", "examples", "ipa_variant", "format", "theme"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}

	rawParam := strings.TrimSpace(r.PathValue("word"))
	ext := ""
	if dotExt := path.Ext(rawParam); dotExt != "" {
		if _, ok := formatter.Normalize(dotExt); ok {
			ext = dotExt
			rawParam = strings.TrimSuffix(rawParam, dotExt)
		}
	}

	format, err := formatter.Resolve(r, query.Get("format"), ext, wordFmtSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}
	setUsageRoute(r, "dictionary_lookup", format)

	includeSet, ipaVar, includeEx, err := parseProjectionParams(query)
	if err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Projection Parameter", err.Error())
		return
	}

	item, err := a.db.FetchWordByHeadword(r.Context(), rawParam, includeEx)
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Lookup Error", "word lookup", err)
		return
	}
	if item == nil {
		formatter.WriteProblem(w, http.StatusNotFound, "Word Not Found", fmt.Sprintf("no entry matched %q", rawParam))
		return
	}
	if u := usageForRequest(r); u != nil {
		if snap.IsCoreWordID(item.ID) {
			u.event.Word = &usagestats.WordHit{Headword: item.Word, CEFR: item.CEFR}
		}
	}

	projected := lexicon.ProjectWord(*item, includeSet, ipaVar)
	w.Header().Set("Cache-Control", publicCache(3600, 86400))
	now := a.clk.Now()
	meta := a.buildMeta(now, snap.Version, 1, "", "")
	renderResponse(w, r, format, lexicon.Envelope{Data: &projected, Meta: meta}, formatter.Options{
		Theme: query.Get("theme"),
	})
}

func publicCache(browser, shared int) string {
	if browser == shared {
		return fmt.Sprintf("public, max-age=%d", browser)
	}
	return fmt.Sprintf("public, max-age=%d, s-maxage=%d", browser, shared)
}

func (a *API) buildMeta(now time.Time, ver uint64, count int, seed, fallback string) lexicon.ResponseMeta {
	return lexicon.ResponseMeta{
		DatasetVersion:   ver,
		ServerDate:       clock.FormatDate(now),
		ServerTimezone:   a.clk.TimezoneName(),
		UTCOffset:        clock.FormatUTCOffset(now),
		Count:            count,
		Seed:             seed,
		FallbackFromDate: fallback,
		LicenseNotice:    LicenseNotice,
	}
}

// allowedMethods lists every method the API serves, for CORS preflight and 405 responses.
const allowedMethods = "GET, HEAD, OPTIONS"

func (a *API) serveRequest(w http.ResponseWriter, r *http.Request, clientIP string, mux *http.ServeMux) {
	w.Header().Set("Access-Control-Allow-Origin", a.corsOrigin)
	w.Header().Set("Access-Control-Allow-Methods", allowedMethods)
	w.Header().Set("Access-Control-Allow-Headers", "Accept, Content-Type, If-None-Match")
	w.Header().Set("Access-Control-Max-Age", "86400")
	if a.limiter != nil {
		w.Header().Set("Access-Control-Expose-Headers", "RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After, X-Dataset-Version, X-Server-Timezone, X-Service-Version, ETag, X-Request-ID")
	} else {
		w.Header().Set("Access-Control-Expose-Headers", "X-Dataset-Version, X-Server-Timezone, X-Service-Version, ETag, X-Request-ID")
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Server-Timezone", a.clk.TimezoneName())
	w.Header().Set("X-Service-Version", version.Current().Version)
	// Unclean paths can still have a suffix: withPathExtension only strips it
	// from an exact endpoint match. Cover ServeMux redirects without rerouting.
	if clean := path.Clean(r.URL.Path); strings.TrimSuffix(clean, path.Ext(clean)) == quizPath {
		w.Header().Set("Cache-Control", "no-store")
	}
	if snap := a.mgr.Snapshot(); snap != nil {
		w.Header().Set("X-Dataset-Version", strconv.FormatUint(snap.Version, 10))
	}

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", allowedMethods)
		formatter.WriteProblem(w, http.StatusMethodNotAllowed, "Method Not Allowed", "only GET, HEAD, and OPTIONS are supported")
		return
	}

	if a.limiter != nil && !rateLimitExempt(r.URL.Path) {
		ok, rem, resetSeconds := a.limiter.allow(clientIP)
		w.Header().Set("RateLimit-Limit", strconv.Itoa(a.limiter.burst))
		w.Header().Set("RateLimit-Remaining", strconv.Itoa(rem))
		reset := strconv.Itoa(resetSeconds)
		w.Header().Set("RateLimit-Reset", reset)
		if !ok {
			w.Header().Set("Retry-After", reset)
			formatter.WriteProblem(w, http.StatusTooManyRequests, "Too Many Requests", "rate limit exceeded; respect Retry-After")
			return
		}
	}

	_, pattern := mux.Handler(r)
	if strings.HasPrefix(pattern, "GET /api/v1/") {
		params, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", "malformed query string")
			return
		}
		// Preserve the request pointer so the observer can read ServeMux's
		// matched pattern after dispatch.
		*r = *r.WithContext(context.WithValue(r.Context(), queryParamsKey, params))
	}
	mux.ServeHTTP(w, r)
}

func withPathExtension(r *http.Request) *http.Request {
	if dotExt := path.Ext(r.URL.Path); dotExt != "" {
		basePath := strings.TrimSuffix(r.URL.Path, dotExt)
		if extEndpoints[basePath] {
			r = r.Clone(context.WithValue(r.Context(), pathExtKey, dotExt))
			r.URL.Path = basePath
		}
	}
	return r
}

func rateLimitExempt(path string) bool {
	switch path {
	case "/livez", "/readyz", "/healthz", "/metrics":
		return true
	}
	return false
}

func validateAllowedParams(query url.Values, allowed ...string) error {
	allowMap := stringSet(allowed)
	for k := range query {
		if !allowMap[k] {
			return fmt.Errorf("unknown query parameter %q", k)
		}
	}
	return nil
}

func parseIntParam(query url.Values, name string, defVal, minVal, maxVal int) (int, error) {
	raw := strings.TrimSpace(query.Get(name))
	if raw == "" {
		return defVal, nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < minVal || v > maxVal {
		return 0, fmt.Errorf("parameter %s must be an integer between %d and %d", name, minVal, maxVal)
	}
	return v, nil
}

func parsePOSMask(raw string) (uint16, error) {
	var mask uint16
	for p := range strings.SplitSeq(raw, ",") {
		p = strings.TrimSpace(strings.ToLower(p))
		if p == "" {
			continue
		}
		bit := lexicon.POSBit(p)
		if bit == 0 {
			return 0, fmt.Errorf("unsupported pos %q", p)
		}
		mask |= bit
	}
	return mask, nil
}

func parseCEFRSet(raw string) (map[string]bool, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	valid := map[string]bool{"A1": true, "A2": true, "B1": true, "B2": true, "C1": true, "C2": true}
	out := map[string]bool{}
	for c := range strings.SplitSeq(raw, ",") {
		c = strings.TrimSpace(strings.ToUpper(c))
		if c == "" {
			continue
		}
		if !valid[c] {
			return nil, fmt.Errorf("unsupported cefr %q", c)
		}
		out[c] = true
	}
	return out, nil
}

func parseProjectionParams(query url.Values) (map[string]bool, string, bool, error) {
	ipaVar := strings.ToLower(strings.TrimSpace(query.Get("ipa_variant")))
	if ipaVar == "" {
		ipaVar = "both"
	}
	if ipaVar != "us" && ipaVar != "uk" && ipaVar != "both" {
		return nil, "", false, errors.New("ipa_variant must be us, uk, or both")
	}

	var includeEx bool
	exStr := strings.ToLower(strings.TrimSpace(query.Get("examples")))
	switch exStr {
	case "", "true", "1":
		includeEx = true
	case "false", "0":
	default:
		return nil, "", false, errors.New("examples must be true or false")
	}

	incRaw := strings.TrimSpace(query.Get("include"))
	if incRaw == "" {
		return nil, ipaVar, includeEx, nil
	}
	incSet := map[string]bool{}
	for tok := range strings.SplitSeq(incRaw, ",") {
		tok = strings.TrimSpace(strings.ToLower(tok))
		if tok == "" {
			continue
		}
		if !validInclude[tok] {
			return nil, "", false, fmt.Errorf("unsupported include field %q", tok)
		}
		incSet[tok] = true
	}
	if exStr == "" {
		includeEx = incSet["examples"]
	} else if includeEx {
		incSet["examples"] = true
	}
	return incSet, ipaVar, includeEx, nil
}

func parseCSVSet(raw string) map[string]bool {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	out := map[string]bool{}
	for s := range strings.SplitSeq(raw, ",") {
		s = strings.ToLower(strings.TrimSpace(s))
		if s != "" {
			out[s] = true
		}
	}
	return out
}

func mapKeys(set map[string]bool) []string {
	if len(set) == 0 {
		return nil
	}
	out := make([]string, 0, len(set))
	for key := range set {
		out = append(out, key)
	}
	return out
}

func writeNegotiationProblem(w http.ResponseWriter, err error) {
	if errors.Is(err, formatter.ErrNotAcceptable) {
		formatter.WriteProblem(w, http.StatusNotAcceptable, "Not Acceptable", err.Error())
		return
	}
	formatter.WriteProblem(w, http.StatusBadRequest, "Unsupported Format", err.Error())
}

func writeServerError(w http.ResponseWriter, r *http.Request, status int, title, operation string, err error) {
	if err != nil {
		slog.ErrorContext(r.Context(), "API operation failed", "operation", operation, "status", status,
			"request_id", requestID(r.Context()), "error", err)
	}
	detail := "An internal error occurred."
	if status == http.StatusServiceUnavailable {
		detail = "The service is temporarily unavailable."
	}
	formatter.WriteProblem(w, status, title, detail)
}

func stringSet(items []string) map[string]bool {
	m := make(map[string]bool, len(items))
	for _, item := range items {
		m[item] = true
	}
	return m
}
