// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"log/slog"
	"sync"
	"time"
)

type pythonLogHandler struct {
	writer io.Writer
	mu     *sync.Mutex
	attrs  []slog.Attr
	group  string
}

func (h pythonLogHandler) Enabled(_ context.Context, level slog.Level) bool {
	return level >= slog.LevelInfo
}

func (h pythonLogHandler) Handle(_ context.Context, record slog.Record) error {
	when := record.Time
	if when.IsZero() {
		when = time.Now()
	}
	message := record.Message
	for _, attr := range h.attrs {
		message += " " + attr.Key + "=" + attr.Value.String()
	}
	record.Attrs(func(attr slog.Attr) bool {
		message += " " + h.group + attr.Key + "=" + attr.Value.String()
		return true
	})
	h.mu.Lock()
	defer h.mu.Unlock()
	_, err := fmt.Fprintf(h.writer, "%s %s [ode-etl] %s\n",
		when.Local().Format("2006-01-02 15:04:05,000"), pythonLevel(record.Level), message)
	return err
}

func (h pythonLogHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	h.attrs = append([]slog.Attr(nil), h.attrs...)
	for _, attr := range attrs {
		attr.Key = h.group + attr.Key
		h.attrs = append(h.attrs, attr)
	}
	return h
}

func (h pythonLogHandler) WithGroup(name string) slog.Handler {
	if name != "" {
		h.group += name + "."
	}
	return h
}

func pythonLevel(level slog.Level) string {
	switch {
	case level >= slog.LevelError:
		return "ERROR"
	case level >= slog.LevelWarn:
		return "WARNING"
	default:
		return "INFO"
	}
}

func configureLogging(stderr io.Writer) func() {
	priorSlog := slog.Default()
	priorWriter, priorFlags, priorPrefix := log.Writer(), log.Flags(), log.Prefix()
	// SetDefault routes the standard logger used by source through this handler.
	priorLevel := slog.SetLogLoggerLevel(slog.LevelInfo)
	slog.SetDefault(slog.New(pythonLogHandler{writer: stderr, mu: new(sync.Mutex)}))
	log.SetPrefix("")
	return func() {
		slog.SetDefault(priorSlog)
		slog.SetLogLoggerLevel(priorLevel)
		log.SetOutput(priorWriter)
		log.SetFlags(priorFlags)
		log.SetPrefix(priorPrefix)
	}
}
