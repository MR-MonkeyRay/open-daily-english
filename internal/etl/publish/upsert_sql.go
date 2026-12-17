// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

var insertWords = batchSQL{
	prefix: `INSERT INTO words_staging (
            word, sw, word_len, ipa_uk, ipa_us, cefr, cefr_source, ngsl_tier,
            collins, oxford_3000, pos_mask, tag_csv, exchange_json
        ) VALUES `,
	tuple: `(
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?
        )`,
	suffix: `
        ON DUPLICATE KEY UPDATE
            ipa_uk = COALESCE(VALUES(ipa_uk), ipa_uk),
            ipa_us = COALESCE(VALUES(ipa_us), ipa_us),
            cefr_source = IF(VALUES(cefr) IS NULL, cefr_source, VALUES(cefr_source)),
            cefr = COALESCE(VALUES(cefr), cefr),
            ngsl_tier = COALESCE(VALUES(ngsl_tier), ngsl_tier),
            collins = GREATEST(collins, VALUES(collins)),
            oxford_3000 = GREATEST(oxford_3000, VALUES(oxford_3000)),
            pos_mask = (pos_mask | VALUES(pos_mask)),
            tag_csv = COALESCE(VALUES(tag_csv), tag_csv),
            exchange_json = COALESCE(VALUES(exchange_json), exchange_json)` + "\n    ",
}

var insertSenses = batchSQL{
	prefix: `INSERT INTO word_senses_staging (
            word_id, pos, zh_def, en_def, source, sort_order
        ) VALUES `,
	tuple: `(?, ?, ?, ?, ?, ?)`,
	suffix: `
        ON DUPLICATE KEY UPDATE
            zh_def = COALESCE(VALUES(zh_def), zh_def),
            en_def = COALESCE(VALUES(en_def), en_def),
            source = VALUES(source)` + "\n    ",
}

var insertExamples = batchSQL{
	prefix: `INSERT INTO examples_staging (
            source_key, en_text, zh_text, word_count,
            source, source_ref_id, attribution, license, audio_url
        ) VALUES `,
	tuple: `(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	suffix: `
        ON DUPLICATE KEY UPDATE
            en_text = VALUES(en_text),
            zh_text = VALUES(zh_text),
            word_count = VALUES(word_count),
            source = VALUES(source),
            source_ref_id = VALUES(source_ref_id),
            attribution = VALUES(attribution),
            license = VALUES(license),
            audio_url = VALUES(audio_url)` + "\n    ",
}

var insertLinks = batchSQL{
	prefix: `INSERT INTO word_example_map_staging (word_id, example_id, rank_score)
        VALUES `,
	tuple: `(?, ?, ?)`,
	suffix: `
        ON DUPLICATE KEY UPDATE rank_score = VALUES(rank_score)` + "\n    ",
}

var insertQuotes = batchSQL{
	prefix: `INSERT INTO daily_quotes_staging (
            quote_hash, en_quote, zh_quote, author,
            category, char_len, source, attribution, license
        ) VALUES `,
	tuple: `(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	suffix: `
        ON DUPLICATE KEY UPDATE
            en_quote = VALUES(en_quote),
            zh_quote = VALUES(zh_quote),
            author = VALUES(author),
            category = VALUES(category),
            char_len = VALUES(char_len),
            source = VALUES(source),
            attribution = VALUES(attribution),
            license = VALUES(license)` + "\n    ",
}
