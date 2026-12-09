package handler

import (
	"context"
	"sync"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

const dailyCacheCapacity = 32

type dailyCacheKey struct {
	date            string
	includeExamples bool
}

type dailyCacheEntry struct {
	key     dailyCacheKey
	edition lexicon.DailyEdition
}

type dailyCache struct {
	mu            sync.Mutex
	publicationID uint64
	entries       [dailyCacheCapacity]dailyCacheEntry
	next          int
}

func (a *API) resolveDailyEdition(ctx context.Context, targetDate, today string, snap *sampler.Snapshot, includeExamples bool) (lexicon.DailyResolution, error) {
	cache := &a.dailyCache
	publicationID := snap.PublicationID()
	if publicationID == 0 {
		return a.db.ResolveDailyEdition(ctx, targetDate, today, a.clk.TimezoneName(), a.salt, snap, includeExamples)
	}
	key := dailyCacheKey{date: targetDate, includeExamples: includeExamples}
	cache.mu.Lock()
	if cache.publicationID == publicationID {
		for _, entry := range &cache.entries {
			if entry.key == key {
				cache.mu.Unlock()
				return lexicon.DailyResolution{Edition: entry.edition, Persisted: true}, nil
			}
		}
	}
	cache.mu.Unlock()

	result, err := a.db.ResolveDailyEdition(ctx, targetDate, today, a.clk.TimezoneName(), a.salt, snap, includeExamples)
	if err != nil || !result.Persisted || result.FallbackFrom != "" || result.Edition.Date != targetDate {
		// A synthetic edition or historical gap may resolve differently later.
		return result, err
	}

	cache.mu.Lock()
	defer cache.mu.Unlock()
	if a.mgr.Snapshot().PublicationID() != publicationID {
		return result, nil // An in-flight request must not evict a newer generation.
	}
	if cache.publicationID != publicationID {
		clear(cache.entries[:])
		cache.publicationID = publicationID
		cache.next = 0
	}
	for _, entry := range &cache.entries {
		if entry.key == key {
			return result, nil // Another request populated the same key.
		}
	}
	// Keep the unprojected edition. ProjectWord never mutates its input.
	cache.entries[cache.next] = dailyCacheEntry{key: key, edition: result.Edition}
	cache.next = (cache.next + 1) % len(cache.entries)
	return result, nil
}
