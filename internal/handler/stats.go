package handler

import (
	"context"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
)

const (
	defaultStatsRange   = "7d"
	editionsReadTimeout = 2 * time.Second
)

var statsRanges = [...]string{"24h", "3d", defaultStatsRange, "14d", "30d", "90d", "180d", "1y", "year", "today", "week", "month"}

type statsUsage struct {
	Enabled                bool                   `json:"enabled" yaml:"enabled"`
	GeneratedAt            time.Time              `json:"generated_at" yaml:"generated_at"`
	RefreshIntervalSeconds int                    `json:"refresh_interval_seconds" yaml:"refresh_interval_seconds"`
	Persistence            usagestats.Persistence `json:"persistence" yaml:"persistence"`
	Since                  *time.Time             `json:"since" yaml:"since"`
	TodayRequests          uint64                 `json:"today_requests" yaml:"today_requests"`
	Summary                *usagestats.Summary    `json:"summary" yaml:"summary"`
}

type statsData struct {
	Corpus   lexicon.CorpusStats      `json:"corpus" yaml:"corpus"`
	Editions *lexicon.EditionsSummary `json:"editions" yaml:"editions"`
	Usage    statsUsage               `json:"usage" yaml:"usage"`
}

// A view is immutable after publication. The worker is its only writer.
type statsView struct {
	generation uint64
	editions   *lexicon.EditionsSummary
	usage      statsUsage
	summaries  [len(statsRanges)]*usagestats.Summary
}

type statsRepresentation struct {
	rangeIndex int
	format     string
}

type statsState struct {
	interval time.Duration
	view     atomic.Pointer[statsView]

	mu        sync.Mutex // Protects the startup view and encoded representations, never held over DB I/O.
	bootstrap *statsView
	cache     statsBodyCache
}

type statsBodyCache struct {
	generation    uint64
	publicationID uint64
	entries       map[statsRepresentation]encodedResponse // At most 12 ranges × 2 formats.
}

// RunStatsRefresher publishes stats once at startup, then on the configured
// cadence. Call it once per API; cancellation also bounds the editions query.
func (a *API) RunStatsRefresher(ctx context.Context) {
	ticker := time.NewTicker(a.stats.interval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		a.refreshStats(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *API) refreshStats(ctx context.Context) {
	view := a.buildStatsView(a.mgr.Snapshot())
	view.generation = 1
	if prev := a.stats.view.Load(); prev != nil {
		view.generation = prev.generation + 1
		view.editions = prev.editions
	}
	queryCtx, cancel := context.WithTimeout(ctx, editionsReadTimeout)
	editions, err := a.db.FetchEditionsSummary(queryCtx, clock.FormatDate(view.usage.GeneratedAt))
	cancel()
	if err == nil {
		view.editions = editions
	} else if ctx.Err() == nil {
		slog.WarnContext(ctx, "Editions statistics refresh failed", "error", err)
	}
	a.stats.view.Store(view)
}

func (a *API) buildStatsView(lexiconSnapshot *sampler.Snapshot) *statsView {
	now := a.clk.Now()
	view := &statsView{usage: statsUsage{
		GeneratedAt:            now,
		RefreshIntervalSeconds: int(a.stats.interval / time.Second),
		Persistence:            usagestats.PersistenceMemory,
	}}
	if a.usageStats == nil {
		return view
	}
	snap := a.usageStats.SnapshotAt(now)
	view.usage.Enabled = snap.Enabled()
	view.usage.Persistence = snap.Persistence()
	view.usage.Since = snap.Since(now)
	view.usage.TodayRequests = snap.TodayRequests(now)
	coreHeadword := lexiconSnapshot.IsCoreHeadword
	for i, name := range statsRanges {
		view.summaries[i] = snap.SummarizeWithWordFilter(name, now, coreHeadword)
	}
	return view
}

func (a *API) handleStats(w http.ResponseWriter, r *http.Request) {
	query := requestQuery(r)
	if err := validateAllowedParams(query, "range", "format"); err != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Query Parameter", err.Error())
		return
	}
	name := defaultStatsRange
	if values, specified := query["range"]; specified {
		if len(values) != 1 {
			formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Range Parameter", "range must be specified at most once")
			return
		}
		name = values[0]
	}
	rangeIndex := slices.Index(statsRanges[:], name)
	if rangeIndex < 0 {
		formatter.WriteProblem(w, http.StatusBadRequest, "Invalid Range Parameter",
			"range must be one of: "+strings.Join(statsRanges[:], ", "))
		return
	}
	format, err := formatter.Resolve(r, query.Get("format"), pathExtFromContext(r), metaFmtSet)
	if err != nil {
		writeNegotiationProblem(w, err)
		return
	}

	encoded, snap, err := a.encodedStats(statsRepresentation{rangeIndex, format})
	if snap == nil {
		formatter.WriteProblem(w, http.StatusServiceUnavailable, "Snapshot Not Ready", "lexical snapshot is not initialized")
		return
	}
	if err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Response Encoding Error", "stats response encoding", err)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	// A reload may have occurred since the middleware read the dataset version.
	w.Header().Set("X-Dataset-Version", strconv.FormatUint(snap.Version, 10))
	writeEncodedResponse(w, r, encoded)
}

func (a *API) encodedStats(key statsRepresentation) (encodedResponse, *sampler.Snapshot, error) {
	state := &a.stats
	state.mu.Lock()
	defer state.mu.Unlock()

	// Read the active snapshot and view inside the lock so a delayed request
	// cannot replace the cache with an older generation.
	snap := a.mgr.Snapshot()
	if snap == nil {
		return encodedResponse{}, nil, nil
	}
	view := state.view.Load()
	if view == nil {
		if state.bootstrap == nil {
			state.bootstrap = a.buildStatsView(snap)
		}
		view = state.bootstrap
	} else {
		state.bootstrap = nil
	}
	publicationID := snap.PublicationID()
	if publicationID != 0 {
		if state.cache.publicationID != publicationID || state.cache.generation != view.generation {
			state.cache = statsBodyCache{
				generation:    view.generation,
				publicationID: publicationID,
				entries:       make(map[statsRepresentation]encodedResponse),
			}
		}
		if encoded, ok := state.cache.entries[key]; ok {
			return encoded, snap, nil
		}
	}
	usage := view.usage
	usage.Summary = view.summaries[key.rangeIndex]
	payload := statsData{Corpus: statsCorpus(snap), Editions: view.editions, Usage: usage}
	env := lexicon.Envelope{
		Data: payload,
		Meta: a.buildMeta(usage.GeneratedAt, snap.Version, 0, "", ""),
	}
	encoded, err := encodeResponse(key.format, env, formatter.Options{})
	if err == nil && publicationID != 0 {
		state.cache.entries[key] = encoded
	}
	return encoded, snap, err
}

func statsCorpus(snap *sampler.Snapshot) lexicon.CorpusStats {
	return lexicon.CorpusStats{
		DatasetVersion:     snap.Version,
		UpdatedAt:          snap.UpdatedAt,
		WordCount:          snap.WordCount,
		ExampleCount:       snap.ExampleCount,
		QuoteCount:         snap.QuoteCount,
		DailyPoolWordCount: len(snap.DailyWordIDs),
		CEFRLevels:         snap.CEFRStatsByCount,
		POSList:            snap.POSStats,
		Tags:               snap.TagStats,
		QuoteCategories:    snap.QuoteCatStats,
		NGSLTiers:          snap.NGSLTierStats,
		CollinsStars:       snap.CollinsStarStats,
		WordLengthBuckets:  snap.WordLengthStats,
	}
}
