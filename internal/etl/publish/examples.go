// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

type headwordMatch struct {
	id    int64
	exact bool
}

type alignment struct {
	ids      map[string]headwordMatch // A zero match records an ambiguous spelling.
	exchange map[string]string
	lemmas   map[string]string
}

func (a alignment) lookupLemma(token string) (string, bool) {
	if lemma, ok := a.exchange[token]; ok {
		return lemma, true
	}
	lemma, ok := a.lemmas[token]
	return lemma, ok
}

func (a alignment) isKnown(token string) bool {
	_, known := a.ids[token]
	return known
}

func (w writtenKeys) aligned(id int64) bool {
	return w.words == nil || w.words.has(id) || contains(w.alignedEditions, id)
}

func loadAlignment(ctx context.Context, conn *sql.Conn, lemmaLookup map[string]string, written writtenKeys) (alignment, error) {
	a := alignment{make(map[string]headwordMatch), make(map[string]string), lemmaLookup}
	err := batch(ctx, conn, func(sqlCtx context.Context, tx *sql.Tx) (err error) {
		if written.words != nil {
			if err := forEachEditionWord(sqlCtx, tx, func(id int64) error {
				written.alignedEditions[id] = struct{}{}
				return nil
			}); err != nil {
				return err
			}
		}
		rows, err := tx.QueryContext(sqlCtx, "SELECT id, word, exchange_json FROM words_staging ORDER BY id")
		if err != nil {
			return err
		}
		defer func() { err = errors.Join(err, rows.Close()) }()
		for rows.Next() {
			if err := ctx.Err(); err != nil {
				return err
			}
			var word string
			var raw sql.NullString
			var id int64
			if err := rows.Scan(&id, &word, &raw); err != nil {
				return err
			}
			if !written.aligned(id) {
				continue
			}
			lower := pystr.Lower(word)
			match, known := a.ids[lower]
			switch {
			case word == lower:
				a.ids[lower] = headwordMatch{id, true}
			case !known:
				a.ids[lower] = headwordMatch{id, false}
			case !match.exact:
				a.ids[lower] = headwordMatch{} // two or more non-lowercase variants
			}
			if raw.Valid {
				if err := overrideLemmas(a.exchange, raw.String, lower); err != nil {
					return fmt.Errorf("exchange_json for %q: %w", word, err)
				}
			}
		}
		return rows.Err()
	})
	return a, err
}

// Check every edition, including words already pruned from staging. Restoring
// those words alone would not fix links to the wrong case variant.
func (w writtenKeys) verifyAlignment(ctx context.Context, tx *sql.Tx) error {
	return forEachEditionWord(ctx, tx, func(id int64) error {
		if !w.aligned(id) {
			return fmt.Errorf("daily_editions added word %d after example alignment; retry the full import", id)
		}
		return nil
	})
}

func forEachEditionWord(ctx context.Context, tx *sql.Tx, visit func(int64) error) (err error) {
	rows, err := tx.QueryContext(ctx, "SELECT DISTINCT word_id FROM daily_editions")
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return err
		}
		if err := visit(id); err != nil {
			return err
		}
	}
	return rows.Err()
}

func overrideLemmas(lemmas map[string]string, raw, headword string) error {
	var exchange map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &exchange); err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			return errors.New("expected an object")
		}
		return nil // Python ignores malformed JSON.
	}
	if exchange == nil && strings.TrimSpace(raw) == "null" {
		return errors.New("expected an object")
	}
	for key, value := range exchange {
		switch key {
		case "p", "d", "i", "3", "r", "t", "s":
			var form string
			if len(value) > 0 && value[0] == '"' && json.Unmarshal(value, &form) == nil {
				lemmas[pystr.Lower(form)] = headword
			}
		}
	}
	return nil
}

type scoredExample struct {
	corpus.Example
	count, score int
}

func upsertExamples(ctx context.Context, conn *sql.Conn, examples corpus.Examples, lemmaLookup map[string]string, written writtenKeys, budget packetBudget) (count, links int, err error) {
	if examples == nil {
		return 0, 0, nil
	}
	var a alignment
	buffer := make([]scoredExample, 0, batchSize)
	flush := func() error {
		n, err := flushExamples(ctx, conn, buffer, a, written.examples, budget)
		links += n
		return err
	}
	for record, err := range examples {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return count, links, ctxErr
		}
		if err != nil {
			return count, links, err
		}
		wc, score := normalize.ScoreExampleSentence(record.EN, record.ZH)
		if score == 0 {
			continue
		}
		if count == 0 {
			a, err = loadAlignment(ctx, conn, lemmaLookup, written)
			if err != nil {
				return count, links, err
			}
		}
		buffer = append(buffer, scoredExample{record, wc, score})
		count++
		if len(buffer) == batchSize {
			if err := flush(); err != nil {
				return count, links, err
			}
			buffer = buffer[:0]
		}
	}
	if len(buffer) != 0 {
		err = flush()
	}
	return count, links, err
}

func flushExamples(ctx context.Context, conn *sql.Conn, examples []scoredExample, a alignment, written map[string]struct{}, budget packetBudget) (int, error) {
	params := make([][]any, 0, len(examples))
	keys := make([][]any, 0, len(examples))
	for _, ex := range examples {
		params = append(params, []any{ex.SourceKey, ex.EN, ex.ZH, ex.count,
			ex.Source, ex.RefID, ex.Attribution, ex.License, ex.AudioURL})
		keys = append(keys, []any{ex.SourceKey})
	}
	var ids map[string]int64
	var links [][]any
	err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		if err := insertExamples.exec(ctx, tx, params, budget); err != nil {
			return err
		}
		var err error
		ids, err = lookupIDs(ctx, tx, "examples_staging", "source_key", keys, budget)
		if err != nil {
			return err
		}
		for _, ex := range examples {
			if id := ids[ex.SourceKey]; id != 0 {
				for token := range normalize.TokenizeAndLemmatizeWithLookups(ex.EN, a.lookupLemma, a.isKnown) {
					if word := a.ids[token]; word.id != 0 {
						links = append(links, []any{word.id, id, ex.score})
					}
				}
			}
		}
		keys := make([][]any, 0, len(ids))
		for _, id := range ids {
			keys = append(keys, []any{id})
		}
		removeLinks := batchSQL{"DELETE FROM word_example_map_staging WHERE example_id IN (", "?", ")"}
		if err := removeLinks.exec(ctx, tx, keys, budget); err != nil {
			return err
		}
		return insertLinks.exec(ctx, tx, links, budget)
	})
	if err != nil {
		return 0, err
	}
	if written != nil {
		for key := range ids {
			written[key] = struct{}{}
		}
	}
	return len(links), nil
}
