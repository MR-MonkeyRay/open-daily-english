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
	// Leave the existing empty-input errors to pruneFull.
	if len(written.words) == 0 || len(written.quotes) == 0 || len(written.examples) == 0 {
		return nil
	}
	return batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		for _, entry := range []struct {
			name    string
			copied  int64
			written int
		}{
			{"words", copied.words, len(written.words)},
			{"examples", copied.examples, len(written.examples)},
		} {
			if entry.copied == 0 {
				continue
			}
			var total int64
			if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+entry.name+"_staging").Scan(&total); err != nil {
				return err
			}
			deleted := total - int64(entry.written)
			if entry.name == "words" && deleted > entry.copied/2 {
				rows, err := tx.QueryContext(ctx, `SELECT DISTINCT d.word_id FROM daily_editions d
					JOIN words_staging w ON w.id = d.word_id`)
				if err != nil {
					return err
				}
				for rows.Next() {
					var id int64
					if err = rows.Scan(&id); err != nil {
						break
					}
					if !contains(written.words, id) {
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
	if len(written.words) == 0 || len(written.quotes) == 0 {
		return errors.New("a full import must write at least one word and one quote")
	}
	return batch(ctx, conn, func(sqlCtx context.Context, tx *sql.Tx) error {
		for _, entry := range []struct {
			table, key, editionKey string
			written                func(int64, string) bool
		}{
			{"words_staging", "", "word_id", func(id int64, _ string) bool { return contains(written.words, id) }},
			{"examples_staging", "source_key", "", func(_ int64, key string) bool { return contains(written.examples, key) }},
			{"daily_quotes_staging", "quote_hash", "quote_id", func(_ int64, key string) bool { return contains(written.quotes, key) }},
		} {
			allowPrune := entry.table != "examples_staging" || len(written.examples) != 0
			if err := pruneRows(ctx, sqlCtx, tx, entry.table, entry.key, entry.editionKey, entry.written, allowPrune, budget); err != nil {
				return err
			}
		}
		if err := preserveEditionSenses(ctx, sqlCtx, tx, written, budget); err != nil {
			return err
		}
		for _, entry := range [][2]string{
			{"word_example_map_staging", `DELETE m FROM word_example_map_staging m
				LEFT JOIN words_staging w ON w.id = m.word_id
				LEFT JOIN examples_staging e ON e.id = m.example_id
				WHERE w.id IS NULL OR e.id IS NULL`},
		} {
			if err := ctx.Err(); err != nil {
				return err
			}
			result, err := tx.ExecContext(sqlCtx, entry[1])
			if err != nil {
				return err
			}
			deleted, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if deleted != 0 {
				nonempty, err := exists(sqlCtx, tx, "SELECT 1 FROM "+entry[0]+" LIMIT 1")
				if err != nil {
					return err
				}
				if !nonempty {
					return fmt.Errorf("a full import cannot empty %s", entry[0])
				}
			}
		}
		return nil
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
		if !contains(written.words, id) {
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

func pruneRows(ctx, sqlCtx context.Context, tx *sql.Tx, table, key, editionKey string, written func(int64, string) bool, allowPrune bool, budget packetBudget) error {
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
		if err := ctx.Err(); err != nil {
			return err
		}
		rows, err := tx.QueryContext(sqlCtx, query, after, batchSize)
		if err != nil {
			return err
		}
		var missing [][]any
		count := 0
		for rows.Next() {
			if err = rows.Scan(dest...); err != nil {
				break
			}
			if !written(after, naturalKey) {
				missing = append(missing, []any{after})
			}
			count++
		}
		if err := errors.Join(err, rows.Close(), rows.Err()); err != nil {
			return err
		}
		if len(missing) != 0 {
			if !allowPrune {
				return errors.New("a full import cannot remove every example")
			}
			if err := deleteIDs.exec(sqlCtx, tx, missing, budget); err != nil {
				return err
			}
		}
		if count < batchSize {
			return nil
		}
	}
}

func recomputeEligibility(ctx context.Context, conn *sql.Conn) error {
	const examTagPattern = "(^|,)(zk|gk|cet4|cet6|ky|kaoyan|ielts|toefl|gre)(,|$)"
	return batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE words_staging w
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
			END`, examTagPattern)
		return err
	})
}
