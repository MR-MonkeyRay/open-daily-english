// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

func guardShrink(ctx context.Context, conn *sql.Conn, written writtenKeys, copied copiedRows) error {
	// Leave the empty-input errors to pruneFull. An import without examples is
	// fine when the live table has none, so it must not skip the other checks.
	if written.words.count == 0 || len(written.quotes) == 0 || (copied.examples > 0 && len(written.examples) == 0) {
		return nil
	}
	return batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		for _, entry := range []struct {
			name, table string
			copied      int64
			written     int
			// referenced selects the id and key of staged rows that daily
			// editions cite; pruneFull keeps those that were not written.
			referenced string
			has        func(int64, string) bool
		}{
			{"words", "words_staging", copied.words, written.words.count,
				`SELECT DISTINCT w.id, '' FROM daily_editions d JOIN words_staging w ON w.id = d.word_id`,
				func(id int64, _ string) bool { return written.words.has(id) }},
			{"examples", "examples_staging", copied.examples, len(written.examples), "", nil},
			{"quotes", "daily_quotes_staging", copied.quotes, len(written.quotes),
				`SELECT DISTINCT q.id, q.quote_hash FROM daily_editions d JOIN daily_quotes_staging q ON q.id = d.quote_id`,
				func(_ int64, key string) bool { return contains(written.quotes, key) }},
		} {
			if entry.copied == 0 {
				continue
			}
			var total int64
			if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+entry.table).Scan(&total); err != nil {
				return err
			}
			deleted := total - int64(entry.written)
			if entry.referenced != "" && deleted > entry.copied/2 {
				rows, err := tx.QueryContext(ctx, entry.referenced)
				if err != nil {
					return err
				}
				for rows.Next() {
					var id int64
					var key string
					if err = rows.Scan(&id, &key); err != nil {
						break
					}
					if !entry.has(id, key) {
						deleted--
					}
				}
				if err := errors.Join(err, rows.Close(), rows.Err()); err != nil {
					return err
				}
			}
			if deleted > entry.copied/2 {
				return fmt.Errorf("full import would prune %d of %d live %s (over 50%%); use --allow-shrink to proceed", deleted, entry.copied, entry.name)
			}
		}
		return nil
	})
}

func pruneFull(ctx context.Context, conn *sql.Conn, written writtenKeys, budget packetBudget) error {
	if written.words.count == 0 || len(written.quotes) == 0 {
		return errors.New("a full import must write at least one word and one quote")
	}
	for _, entry := range []struct {
		table, key, editionKey string
		written                func(int64, string) bool
	}{
		{"words_staging", "", "word_id", func(id int64, _ string) bool { return written.words.has(id) }},
		{"examples_staging", "source_key", "", func(_ int64, key string) bool { return contains(written.examples, key) }},
		{"daily_quotes_staging", "quote_hash", "quote_id", func(_ int64, key string) bool { return contains(written.quotes, key) }},
	} {
		allowPrune := entry.table != "examples_staging" || len(written.examples) != 0
		if err := pruneRows(ctx, conn, entry.table, entry.key, entry.editionKey, entry.written, allowPrune, budget); err != nil {
			return err
		}
	}
	if err := batch(ctx, conn, func(sqlCtx context.Context, tx *sql.Tx) error {
		return preserveEditionSenses(ctx, sqlCtx, tx, written, budget)
	}); err != nil {
		return err
	}
	return pruneOrphanLinks(ctx, conn)
}

const prunePageSize = 10_000

func pruneOrphanLinks(ctx context.Context, conn *sql.Conn) error {
	// Paginate the link table by its composite primary key, not by a
	// numeric range that might contain arbitrarily many links per word.
	wordID, exampleID := int64(-1), int64(-1)
	var deleted int64
	for {
		prevWord, prevExample := wordID, exampleID
		var count int
		err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT word_id, example_id FROM word_example_map_staging
				WHERE word_id > ? OR (word_id = ? AND example_id > ?)
				ORDER BY word_id, example_id LIMIT ?`, prevWord, prevWord, prevExample, prunePageSize)
			if err != nil {
				return err
			}
			for rows.Next() {
				if err = rows.Scan(&wordID, &exampleID); err != nil {
					break
				}
				count++
			}
			if err := errors.Join(err, rows.Close(), rows.Err()); err != nil || count == 0 {
				return err
			}
			result, err := tx.ExecContext(ctx, `DELETE m FROM word_example_map_staging m
				LEFT JOIN words_staging w ON w.id = m.word_id
				LEFT JOIN examples_staging e ON e.id = m.example_id
				WHERE (m.word_id > ? OR (m.word_id = ? AND m.example_id > ?))
				AND (m.word_id < ? OR (m.word_id = ? AND m.example_id <= ?))
				AND (w.id IS NULL OR e.id IS NULL)`, prevWord, prevWord, prevExample, wordID, wordID, exampleID)
			if err != nil {
				return err
			}
			n, err := result.RowsAffected()
			deleted += n
			return err
		})
		if err != nil {
			return err
		}
		if count < prunePageSize {
			break
		}
	}
	return batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		nonempty, err := exists(ctx, tx, "SELECT 1 FROM word_example_map_staging LIMIT 1")
		if err != nil || nonempty {
			return err
		}
		hadLinks, err := exists(ctx, tx, "SELECT 1 FROM word_example_map LIMIT 1")
		if err == nil && (hadLinks || deleted > 0) {
			return errors.New("a full import cannot empty word_example_map_staging")
		}
		return err
	})
}

// The only unwritten words left after pruning are those protected by editions.
func preserveEditionSenses(ctx, sqlCtx context.Context, tx *sql.Tx, written writtenKeys, budget packetBudget) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	rows, err := tx.QueryContext(sqlCtx, `SELECT DISTINCT d.word_id FROM daily_editions d
		JOIN words_staging w ON w.id = d.word_id`)
	if err != nil {
		return err
	}
	var retained [][]any
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			break
		}
		if !written.words.has(id) {
			retained = append(retained, []any{id})
		}
	}
	if err := errors.Join(err, rows.Close(), rows.Err()); err != nil {
		return err
	}
	copySenses := batchSQL{`INSERT INTO word_senses_staging (id, word_id, pos, zh_def, en_def, source, sort_order)
		SELECT id, word_id, pos, zh_def, en_def, source, sort_order FROM word_senses WHERE word_id IN (`, "?", ")"}
	if err := copySenses.exec(sqlCtx, tx, retained, budget); err != nil {
		return err
	}
	nonempty, err := exists(sqlCtx, tx, "SELECT 1 FROM word_senses_staging LIMIT 1")
	if err != nil || nonempty {
		return err
	}
	hadSenses, err := exists(sqlCtx, tx, "SELECT 1 FROM word_senses LIMIT 1")
	if err != nil {
		return err
	}
	if hadSenses {
		return errors.New("a full import cannot empty word_senses_staging")
	}
	return nil
}

func contains[K comparable](set map[K]struct{}, key K) bool {
	_, ok := set[key]
	return ok
}

func pruneRows(ctx context.Context, conn *sql.Conn, table, key, editionKey string, written func(int64, string) bool, allowPrune bool, budget packetBudget) error {
	columns := "id"
	var after int64
	var naturalKey string
	dest := []any{&after}
	if key != "" {
		columns += ", " + key
		dest = append(dest, &naturalKey)
	}
	query := "SELECT " + columns + " FROM " + table + " WHERE id > ? ORDER BY id LIMIT ?"
	deleteIDs := batchSQL{"DELETE FROM " + table + " WHERE id IN (", "?", ")"}
	if editionKey != "" {
		deleteIDs.suffix += " AND NOT EXISTS (SELECT 1 FROM daily_editions d WHERE d." + editionKey + " = " + table + ".id)"
	}
	for {
		var missing [][]any
		var count int
		// The read and any deletes have separate transactions: staging
		// belongs to this publisher and can be dropped on cancellation.
		err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, query, after, prunePageSize)
			if err != nil {
				return err
			}
			for rows.Next() {
				if err = rows.Scan(dest...); err != nil {
					break
				}
				if !written(after, naturalKey) {
					missing = append(missing, []any{after})
				}
				count++
			}
			return errors.Join(err, rows.Close(), rows.Err())
		})
		if err != nil {
			return err
		}
		if len(missing) != 0 {
			if !allowPrune {
				return errors.New("a full import cannot remove every example")
			}
			if err := deleteIDs.each(missing, budget, func(query string, args []any) error {
				return batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
					_, err := tx.ExecContext(ctx, query, args...)
					return err
				})
			}); err != nil {
				return err
			}
		}
		if count < prunePageSize {
			return nil
		}
	}
}

func recomputeEligibility(ctx context.Context, conn *sql.Conn) error {
	const examTagPattern = "(^|,)(zk|gk|cet4|cet6|ky|kaoyan|ielts|toefl|gre)(,|$)"
	const rangeSize = 20_000
	var after int64 = -1
	for {
		var done bool
		err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
			var first int64
			err := tx.QueryRowContext(ctx, "SELECT id FROM words_staging WHERE id > ? ORDER BY id LIMIT 1", after).Scan(&first)
			if errors.Is(err, sql.ErrNoRows) {
				done = true
				return nil
			}
			if err != nil {
				return err
			}
			end := first + rangeSize - 1
			after = end
			_, err = tx.ExecContext(ctx, `UPDATE words_staging w
			SET w.is_daily_eligible = CASE
				WHEN (
					w.cefr_source IN ('cefrj', 'octanove', 'curated')
					OR w.oxford_3000 = 1
					OR w.collins >= 1
					OR w.tag_csv REGEXP ?
				) AND EXISTS (
					SELECT 1 FROM word_senses_staging ws
					WHERE ws.word_id = w.id
					  AND ws.zh_def IS NOT NULL
					  AND ws.en_def IS NOT NULL
				) AND (
					EXISTS (
						SELECT 1 FROM word_example_map_staging wem WHERE wem.word_id = w.id
					)
					OR w.collins >= 3
					OR (w.cefr IN ('B1', 'B2', 'C1') AND w.cefr_source <> 'inferred')
				)
				THEN 1 ELSE 0
			END
			WHERE w.id BETWEEN ? AND ?`, examTagPattern, first, end)
			return err
		})
		if err != nil || done {
			return err
		}
	}
}
