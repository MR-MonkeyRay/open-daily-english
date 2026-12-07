package usagestats

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/google/renameio/v2"
)

const schemaVersion = 1

type diskState struct {
	SchemaVersion       int                   `json:"schema_version"`
	Timezone            string                `json:"timezone"`
	SavedAt             time.Time             `json:"saved_at"`
	FirstCollectedAt    *time.Time            `json:"first_collected_at,omitempty"`
	HourlyCoverageFloor *time.Time            `json:"hourly_coverage_floor,omitempty"`
	Hours               map[string]*bucket    `json:"hours"`
	Days                map[string]*dayBucket `json:"days"`
}

func atomicWrite(path string, data []byte) error {
	pf, err := renameio.NewPendingFile(path, renameio.WithStaticPermissions(0o600), renameio.WithTempDir(filepath.Dir(path)))
	if err != nil {
		return fmt.Errorf("create pending stats file: %w", err)
	}
	// Cleanup is a no-op after a successful replace; on failure the write
	// error is what matters, and a leftover temp file is harmless.
	defer func() { _ = pf.Cleanup() }()

	if _, err := pf.Write(data); err != nil {
		return fmt.Errorf("write pending stats file: %w", err)
	}
	if err := pf.CloseAtomicallyReplace(); err != nil {
		return fmt.Errorf("replace stats file: %w", err)
	}
	return nil
}

func (c *Collector) markReadFailed() {
	c.loadFailures.Add(1)
	c.persistence.Store(PersistenceDegraded)
	c.readFailed = true
}

func (c *Collector) load() {
	raw, err := os.ReadFile(c.opts.DataFile)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	if err != nil {
		c.markReadFailed()
		slog.Warn("Usage statistics load failed", "path", c.opts.DataFile, "error", err)
		return
	}

	// Check the version before decoding fields a newer schema may have changed.
	var header struct {
		SchemaVersion int `json:"schema_version"`
	}
	var state diskState
	if err = json.Unmarshal(raw, &header); err == nil {
		switch {
		case header.SchemaVersion > schemaVersion:
			c.markReadFailed()
			slog.Warn("Usage statistics file uses a newer schema", "path", c.opts.DataFile,
				"file_schema_version", header.SchemaVersion, "supported_schema_version", schemaVersion)
			return
		case header.SchemaVersion < schemaVersion:
			err = fmt.Errorf("unsupported usage statistics schema %d", header.SchemaVersion)
		default:
			err = json.Unmarshal(raw, &state)
		}
	}
	if err != nil {
		c.loadFailures.Add(1)
		slog.Warn("Usage statistics file is invalid", "path", c.opts.DataFile, "error", err)
		if err := c.quarantine(); err != nil {
			c.quarantinePending = true
			c.persistence.Store(PersistenceDegraded)
			slog.Warn("Usage statistics quarantine failed", "path", c.opts.DataFile, "error", err)
		}
		return
	}
	now := c.opts.Clock.Now()
	if state.Timezone != c.timezone {
		slog.Info("Keeping usage statistics recorded in a different timezone", "stored_timezone", state.Timezone, "timezone", c.timezone)
	}
	if state.HourlyCoverageFloor != nil {
		c.hourlyCoverageFloor = *state.HourlyCoverageFloor
	}
	droppedHours := false
	hourCut := hoursBefore(hourStart(now), c.opts.HourlyRetentionHours-1)
	for key, b := range state.Hours {
		if b != nil {
			parsed, parseErr := time.Parse(time.RFC3339, key)
			if parseErr == nil && parsed.Before(hourCut) {
				c.revision++ // Persist pruning, as for expired buckets removed by prune.
				continue
			}
			// Reuse an existing bucket when the new clock has the same
			// hour boundary at this instant, even if its offset differs.
			if parseErr == nil {
				local := parsed.In(now.Location())
				if !hourStart(local).Equal(parsed) {
					droppedHours = true
					continue
				}
				key = local.Format(time.RFC3339)
			}
			b.restoreWordBytes()
			c.hours[key] = b
		}
	}
	if droppedHours {
		if floor := hourStart(now); floor.After(c.hourlyCoverageFloor) {
			c.hourlyCoverageFloor = floor
		}
		c.revision++ // Save the dropped buckets and new coverage even without new requests.
	}
	if state.FirstCollectedAt != nil {
		c.firstCollectedAt = *state.FirstCollectedAt
	}
	for key, b := range state.Days {
		if b != nil {
			b.restoreWordBytes()
			c.days[key] = b
			if !b.FirstHour.IsZero() && (c.firstCollectedAt.IsZero() || b.FirstHour.Before(c.firstCollectedAt)) {
				c.firstCollectedAt = b.FirstHour
			}
		}
	}
	c.prune(now)
}

func (c *Collector) quarantine() error {
	return os.Rename(c.opts.DataFile, c.opts.DataFile+".corrupt-"+c.opts.Clock.Now().UTC().Format("20060102T150405.000000000Z"))
}

func (c *Collector) copyBuckets() (map[string]*bucket, map[string]*dayBucket) {
	hours := make(map[string]*bucket, len(c.hours))
	for key, b := range c.hours {
		copy := b.clone()
		hours[key] = &copy
	}
	days := make(map[string]*dayBucket, len(c.days))
	for key, b := range c.days {
		copy := *b
		copy.bucket = b.clone()
		days[key] = &copy
	}
	return hours, days
}

// Snapshot copies the current retained aggregates. Its summaries do not read the collector.
func (c *Collector) Snapshot() Snapshot {
	return c.snapshot(time.Time{})
}

// SnapshotAt takes a snapshot using the same clock instant as the caller's
// derived view, so retention and window boundaries agree across rollovers.
func (c *Collector) SnapshotAt(now time.Time) Snapshot {
	return c.snapshot(now)
}

func (c *Collector) snapshot(now time.Time) Snapshot {
	if c == nil {
		return Snapshot{persistence: PersistenceMemory}
	}
	s := Snapshot{
		enabled:              c.Enabled(),
		timezone:             c.timezone,
		persistence:          c.Persistence(),
		retentionDays:        c.opts.RetentionDays,
		hourlyRetentionHours: c.opts.HourlyRetentionHours,
	}
	if !s.enabled {
		return s
	}
	c.mu.Lock()
	if now.IsZero() {
		now = c.opts.Clock.Now()
	}
	c.prune(now)
	s.firstCollectedAt = c.firstCollectedAt
	s.hourlyCoverageFloor = c.hourlyCoverageFloor
	s.hours, s.days = c.copyBuckets()
	c.mu.Unlock()
	return s
}

// Flush saves dirty data or retries degraded persistence, even during backoff. A canceled context
// prevents starting a save, but cannot interrupt an atomic filesystem write.
func (c *Collector) Flush(ctx context.Context) error {
	if !c.Enabled() || c.opts.DataFile == "" {
		return nil
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case c.flushGate <- struct{}{}:
		defer func() { <-c.flushGate }()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	now := c.opts.Clock.Now()
	c.mu.Lock()
	c.prune(now)
	if c.revision == c.saved && !c.readFailed && !c.quarantinePending && c.Persistence() == PersistenceFile {
		c.mu.Unlock()
		return nil
	}
	revision := c.revision
	hours, days := c.copyBuckets()
	state := diskState{SchemaVersion: schemaVersion, Timezone: c.timezone, SavedAt: now.UTC(), Hours: hours, Days: days}
	if !c.firstCollectedAt.IsZero() {
		first := c.firstCollectedAt
		state.FirstCollectedAt = &first
	}
	if !c.hourlyCoverageFloor.IsZero() {
		floor := c.hourlyCoverageFloor
		state.HourlyCoverageFloor = &floor
	}
	c.mu.Unlock()

	data, err := json.Marshal(state)
	if err == nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if c.readFailed {
			if _, err = os.Stat(c.opts.DataFile); errors.Is(err, os.ErrNotExist) {
				c.readFailed, err = false, nil
			} else if err == nil {
				err = errors.New("statistics file could not be loaded at startup; restart with access and a compatible version, or move the file aside")
			}
		}
		if err == nil && c.quarantinePending {
			err = c.quarantine()
			if err == nil || errors.Is(err, os.ErrNotExist) {
				c.quarantinePending, err = false, nil
			}
		}
		if err == nil {
			err = c.writeFile(c.opts.DataFile, data)
		}
	}
	if err != nil {
		c.logSaveError(err)
		return err
	}
	c.mu.Lock()
	c.saved = revision
	c.mu.Unlock()
	c.persistence.Store(PersistenceFile)
	return nil
}

// RunFlusher periodically persists dirty aggregates until ctx is canceled.
// The caller makes a final Flush after its HTTP server stops accepting requests
// and drains active handlers.
func (c *Collector) RunFlusher(ctx context.Context) {
	if !c.Enabled() || c.opts.DataFile == "" {
		return
	}
	interval := c.opts.FlushInterval
	maxBackoff := max(interval, time.Hour)
	delay := interval
	timer := time.NewTimer(delay)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			if err := c.Flush(ctx); err != nil {
				delay += min(delay, maxBackoff-delay)
			} else {
				delay = interval
			}
			timer.Reset(delay)
		}
	}
}
