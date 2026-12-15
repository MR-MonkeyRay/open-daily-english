// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

func upsertQuotes(ctx context.Context, conn *sql.Conn, quotes corpus.Quotes, written map[string]struct{}, budget packetBudget) (int, error) {
	if quotes == nil {
		return 0, nil
	}
	var params [][]any
	for quote, err := range quotes {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return 0, ctxErr
		}
		if err != nil {
			return 0, err
		}
		en, zh := pystr.Strip(quote.EN), pystr.Strip(quote.ZH)
		if en == "" || zh == "" {
			continue
		}
		var key string
		if quote.KeyZH {
			canonical := normalize.QuoteZHKey(zh)
			if canonical == "" {
				continue
			}
			key = "zh\x00" + canonical
		} else {
			key = normalize.QuoteENKey(en)
		}
		author, category := quote.Author, quote.Category
		if author == "" {
			author = "Anonymous"
		}
		if category == "" {
			category = corpus.CategoryQuote
		}
		hash := normalize.SHA1Hex(key)
		params = append(params, []any{hash, en, zh, author, category, min(pystr.Len(en), 65535),
			quote.Source, quote.Attribution, quote.License})
		if written != nil {
			written[hash] = struct{}{}
		}
	}
	if len(params) == 0 {
		return 0, nil
	}
	err := batch(ctx, conn, func(ctx context.Context, tx *sql.Tx) error {
		return insertQuotes.exec(ctx, tx, params, budget)
	})
	return len(params), err
}
