// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

const wordIDPageShift = 16

// wordIDs allocates one 8 KiB page per occupied range of 64 Ki IDs.
type wordIDs struct {
	pages map[int64]*[1 << (wordIDPageShift - 6)]uint64
	count int
}

func (ids *wordIDs) add(id int64) {
	page, offset := id>>wordIDPageShift, id&((1<<wordIDPageShift)-1)
	bits := ids.pages[page]
	if bits == nil {
		bits = new([1 << (wordIDPageShift - 6)]uint64)
		ids.pages[page] = bits
	}
	mask := uint64(1) << (offset & 63)
	if bits[offset>>6]&mask == 0 {
		ids.count++
		bits[offset>>6] |= mask
	}
}

func (ids *wordIDs) has(id int64) bool {
	page, offset := id>>wordIDPageShift, id&((1<<wordIDPageShift)-1)
	bits := ids.pages[page]
	return bits != nil && bits[offset>>6]&(uint64(1)<<(offset&63)) != 0
}

func upsertWords(ctx context.Context, conn *sql.Conn, words corpus.Words, written *wordIDs, budget packetBudget, start time.Time) (int, error) {
	if words == nil {
		return 0, nil
	}
	var count int
	buffer := make([]corpus.Word, 0, batchSize)
	for record, err := range words {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return count, ctxErr
		}
		if err != nil {
			return count, err
		}
		record.Word = pystr.Strip(record.Word)
		if record.Word == "" {
			return count, errors.New("headword must not be empty")
		}
		buffer = append(buffer, record)
		count++
		if len(buffer) == batchSize {
			if err := flushWords(ctx, conn, buffer, written, budget); err != nil {
				return count, err
			}
			if count%100_000 == 0 {
				logStage(ctx, start, fmt.Sprintf("Staged %d word records", count))
			}
			buffer = buffer[:0]
		}
	}
	if len(buffer) != 0 {
		return count, flushWords(ctx, conn, buffer, written, budget)
	}
	return count, nil
}

func flushWords(ctx context.Context, conn *sql.Conn, words []corpus.Word, written *wordIDs, budget packetBudget) error {
	params := make([][]any, 0, len(words))
	keys := make([][]any, 0, len(words))
	for _, word := range words {
		sw := word.SW
		if sw == "" {
			sw = normalize.StripWord(word.Word)
		}
		mask := word.POSMask
		if mask == 0 {
			for _, sense := range word.Senses {
				mask |= int(lexicon.POSBit(normalize.CanonicalizePOS(sense.POS)))
			}
		}
		cefrSource := word.CEFRSource
		if word.CEFR == nil {
			cefrSource = nil
		}
		var exchange any
		if len(word.Exchange) != 0 {
			exchange = exchangeJSON(word.Exchange)
		}
		params = append(params, []any{word.Word, sw, min(pystr.Len(word.Word), 255),
			word.IPAUK, word.IPAUS, word.CEFR, cefrSource, word.NGSLTier, word.Collins,
			word.Oxford3000, mask, word.Tags, exchange})
		keys = append(keys, []any{word.Word})
	}

	var ids map[string]int64
	err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		if err := insertWords.exec(ctx, tx, params, budget); err != nil {
			return err
		}
		var err error
		ids, err = lookupIDs(ctx, tx, "words_staging", "word", keys, budget)
		if err != nil {
			return err
		}
		var senses [][]any
		for _, word := range words {
			id, ok := ids[word.Word]
			if !ok {
				return fmt.Errorf("could not resolve headword ID for %q", word.Word)
			}
			for order, sense := range word.Senses {
				senses = append(senses, []any{id, sense.POS, sense.ZH, sense.EN, sense.Source, order})
			}
		}
		return insertSenses.exec(ctx, tx, senses, budget)
	})
	if err == nil && written != nil {
		for _, id := range ids {
			written.add(id)
		}
	}
	return err
}

func lookupIDs(ctx context.Context, tx *sql.Tx, table, key string, keys [][]any, budget packetBudget) (map[string]int64, error) {
	ids := make(map[string]int64, len(keys))
	query := batchSQL{"SELECT id, " + key + " FROM " + table + " WHERE " + key + " IN (", "?", ")"}
	err := query.each(keys, budget, func(query string, args []any) error {
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id int64
			var key string
			if err = rows.Scan(&id, &key); err != nil {
				break
			}
			ids[key] = id
		}
		return errors.Join(err, rows.Close(), rows.Err())
	})
	return ids, err
}

// exchangeJSON matches json.dumps(ensure_ascii=False), including separators,
// insertion order and literal U+2028/U+2029 (which encoding/json escapes).
func exchangeJSON(exchange normalize.Exchange) string {
	var b strings.Builder
	b.WriteByte('{')
	for i, pair := range exchange {
		if i > 0 {
			b.WriteString(", ")
		}
		appendJSONString(&b, pair.Key)
		b.WriteString(": ")
		appendJSONString(&b, pair.Value)
	}
	b.WriteByte('}')
	return b.String()
}

func appendJSONString(b *strings.Builder, s string) {
	const hex = "0123456789abcdef"
	b.WriteByte('"')
	for i := range len(s) {
		c := s[i]
		switch c {
		case '"', '\\':
			b.WriteByte('\\')
			b.WriteByte(c)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if c < 0x20 {
				b.WriteString(`\u00`)
				b.WriteByte(hex[c>>4])
				b.WriteByte(hex[c&0xf])
			} else {
				b.WriteByte(c)
			}
		}
	}
	b.WriteByte('"')
}
