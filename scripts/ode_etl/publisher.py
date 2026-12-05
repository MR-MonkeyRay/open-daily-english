# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Idempotent MySQL batch publisher and shadow-table atomic swapper."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
import datetime
import json
import logging
import pathlib
from typing import Any

import pymysql
from pymysql import connections

from ode_etl import normalizer


_HEADWORD_MIGRATION = pathlib.Path('migrations/001_case_sensitive_headwords.sql')


def connect_mysql(
    host: str,
    port: int,
    user: str,
    password: str,
    database: str,
) -> connections.Connection:
    """Opens a UTF-8mb4 PyMySQL connection to an external MySQL/MariaDB server.

    Args:
        host: Database hostname or IP address.
        port: Database TCP port.
        user: Database username.
        password: Database password.
        database: Target schema name.

    Returns:
        Configured PyMySQL Connection instance.
    """
    return pymysql.connect(
        host=host,
        port=port,
        user=user,
        password=password,
        database=database,
        charset='utf8mb4',
        autocommit=False,
        cursorclass=pymysql.cursors.DictCursor,
    )


def apply_schema(
    conn: connections.Connection,
    schema_sql_path: pathlib.Path,
) -> None:
    """Executes DDL statements from a schema or migration file.

    Args:
        conn: Open MySQL connection with DDL privileges.
        schema_sql_path: Path to the SQL file.
    """
    sql_script = schema_sql_path.read_text(encoding='utf-8')
    statements: list[str] = []
    current: list[str] = []
    for line in sql_script.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith('--'):
            continue
        current.append(line)
        if stripped.endswith(';'):
            stmt = '\n'.join(current).strip().rstrip(';').strip()
            if stmt:
                statements.append(stmt)
            current = []

    with conn.cursor() as cur:
        for stmt in statements:
            cur.execute(stmt)
    conn.commit()


def ensure_headword_collation(
    conn: connections.Connection,
    scripts_dir: pathlib.Path,
    *,
    init_schema: bool,
) -> None:
    """Checks the selected database and migrates legacy headword collation.

    Args:
        conn: Open MySQL connection.
        scripts_dir: Directory containing the packaged SQL files.
        init_schema: Whether the ETL may apply the migration.

    Raises:
        RuntimeError: An existing column requires a manual migration.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT COLLATION_NAME AS collation_name
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'words' AND COLUMN_NAME = 'word'
            """
        )
        column = cur.fetchone()
    if column is None or column['collation_name'] == 'utf8mb4_bin':
        return

    if not init_schema:
        raise RuntimeError(
            f"words.word uses collation {column['collation_name']!r}; "
            f'apply scripts/{_HEADWORD_MIGRATION} to the selected database '
            'before importing with etl.init_schema=false'
        )
    migration_path = scripts_dir / _HEADWORD_MIGRATION
    logging.info(
        'Migrating words.word collation from %s to utf8mb4_bin using %s',
        column['collation_name'],
        migration_path,
    )
    apply_schema(conn, migration_path)


def upsert_words_and_senses(
    conn: connections.Connection,
    records: Iterable[Mapping[str, Any]],
    batch_size: int = 1000,
) -> int:
    """Batch-upserts headwords and POS-aligned senses idempotently.

    Args:
        conn: Open MySQL connection.
        records: Iterable of normalized word dictionaries.
        batch_size: Rows per transaction batch.

    Returns:
        Total number of processed word records.

    Raises:
        ValueError: A headword is empty after trimming.
        RuntimeError: An upserted headword ID could not be resolved.
    """
    word_sql = """
        INSERT INTO words (
            word, sw, word_len, ipa_uk, ipa_us, cefr, ngsl_tier,
            collins, oxford_3000, bnc_rank, frq_rank, pos_mask,
            tag_csv, exchange_json, rand_key
        ) VALUES (
            %s, %s, %s, %s, %s, %s, %s,
            %s, %s, %s, %s, %s,
            %s, %s, %s
        )
        ON DUPLICATE KEY UPDATE
            ipa_uk = COALESCE(VALUES(ipa_uk), ipa_uk),
            ipa_us = COALESCE(VALUES(ipa_us), ipa_us),
            cefr = COALESCE(VALUES(cefr), cefr),
            ngsl_tier = COALESCE(VALUES(ngsl_tier), ngsl_tier),
            collins = GREATEST(collins, VALUES(collins)),
            oxford_3000 = GREATEST(oxford_3000, VALUES(oxford_3000)),
            bnc_rank = IF(bnc_rank = 0, VALUES(bnc_rank), bnc_rank),
            frq_rank = IF(frq_rank = 0, VALUES(frq_rank), frq_rank),
            pos_mask = (pos_mask | VALUES(pos_mask)),
            tag_csv = COALESCE(VALUES(tag_csv), tag_csv),
            exchange_json = COALESCE(VALUES(exchange_json), exchange_json)
    """
    sense_sql = """
        INSERT INTO word_senses (
            word_id, pos, zh_def, en_def, synset_id, source, sort_order
        ) VALUES (%s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
            zh_def = COALESCE(VALUES(zh_def), zh_def),
            en_def = COALESCE(VALUES(en_def), en_def),
            source = VALUES(source)
    """

    total = 0
    buffer: list[tuple[str, Mapping[str, Any]]] = []

    def _flush(batch: list[tuple[str, Mapping[str, Any]]]) -> None:
        if not batch:
            return
        word_params = []
        for word, rec in batch:
            ex_dict = rec.get('exchange') or {}
            senses = rec.get('senses') or []
            pos_mask = rec.get('pos_mask') or normalizer.compute_pos_mask(
                s[0] for s in senses
            )
            rand_key = rec.get('rand_key')
            if rand_key is None:
                rand_key = normalizer.deterministic_rand_key(word)
            word_params.append(
                (
                    word,
                    rec.get('sw') or normalizer.strip_word(word),
                    min(len(word), 255),
                    rec.get('ipa_uk'),
                    rec.get('ipa_us'),
                    rec.get('cefr'),
                    rec.get('ngsl_tier'),
                    rec.get('collins', 0),
                    rec.get('oxford_3000', 0),
                    rec.get('bnc_rank', 0),
                    rec.get('frq_rank', 0),
                    pos_mask,
                    rec.get('tag_csv') or rec.get('tags'),
                    json.dumps(ex_dict, ensure_ascii=False)
                    if ex_dict
                    else None,
                    rand_key,
                )
            )

        words_list = [word for word, _ in batch]
        placeholders = ','.join(['%s'] * len(words_list))
        try:
            with conn.cursor() as cur:
                cur.executemany(word_sql, word_params)
                cur.execute(
                    f'SELECT id, word FROM words WHERE word IN ({placeholders})',
                    words_list,
                )
                id_by_word = {row['word']: row['id'] for row in cur.fetchall()}

                sense_params = []
                for word, rec in batch:
                    wid = id_by_word.get(word)
                    if wid is None:
                        raise RuntimeError(
                            f'Could not resolve headword ID for {word!r}'
                        )
                    for order_idx, sense in enumerate(rec.get('senses') or []):
                        pos, zh_def, en_def, src = sense[:4]
                        synset_id = sense[4] if len(sense) > 4 else None
                        sense_params.append(
                            (wid, pos, zh_def, en_def, synset_id, src, order_idx)
                        )
                if sense_params:
                    cur.executemany(sense_sql, sense_params)
            conn.commit()
        except Exception:
            conn.rollback()
            raise

    for rec in records:
        word = rec['word'].strip()
        if not word:
            raise ValueError('Headword must not be empty')
        buffer.append((word, rec))
        total += 1
        if len(buffer) >= batch_size:
            _flush(buffer)
            buffer = []
    _flush(buffer)
    return total


def upsert_examples_and_align(
    conn: connections.Connection,
    examples: Iterable[Mapping[str, str]],
    lemma_lookup: Mapping[str, str],
    batch_size: int = 1000,
) -> tuple[int, int]:
    """Upserts bilingual examples and aligns them to headwords via lemmatization.

    Prefers an exact lowercase headword, then a sole case variant.

    Args:
        conn: Open MySQL connection.
        examples: Iterable of bilingual sentence dictionaries.
        lemma_lookup: Inflected variant -> stem lookup dictionary.
        batch_size: Sentence batch size per commit.

    Returns:
        Tuple `(example_count, alignment_link_count)`.
    """
    lowercase_ids: dict[str, int] = {}
    variant_ids: dict[str, int | None] = {}
    dynamic_lemma = dict(lemma_lookup)

    with conn.cursor(pymysql.cursors.SSDictCursor) as stream_cur:
        stream_cur.execute('SELECT id, word, exchange_json FROM words')
        for row in stream_cur:
            word = row['word']
            w_low = word.lower()
            if word == w_low:
                lowercase_ids[w_low] = row['id']
            else:
                # Keep an ID only while this is the sole non-lowercase spelling.
                variant_ids[w_low] = None if w_low in variant_ids else row['id']
            ex_raw = row['exchange_json']
            if ex_raw:
                try:
                    ex_map = (
                        json.loads(ex_raw)
                        if isinstance(ex_raw, str)
                        else ex_raw
                    )
                    for key, form in ex_map.items():
                        if key in {'p', 'd', 'i', '3', 'r', 't', 's'} and (
                            isinstance(form, str)
                        ):
                            dynamic_lemma[form.lower()] = w_low
                except (TypeError, ValueError):
                    pass

    ex_sql = """
        INSERT INTO examples (
            source_key, en_text, zh_text, word_count,
            source, source_ref_id, attribution, license, audio_url
        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
            en_text = VALUES(en_text),
            zh_text = VALUES(zh_text),
            attribution = VALUES(attribution),
            license = VALUES(license)
    """
    map_sql = """
        INSERT INTO word_example_map (word_id, example_id, rank_score)
        VALUES (%s, %s, %s)
        ON DUPLICATE KEY UPDATE rank_score = VALUES(rank_score)
    """

    ex_count = 0
    link_count = 0
    buffer: list[tuple[Mapping[str, str], int, int]] = []

    def _flush(batch: list[tuple[Mapping[str, str], int, int]]) -> int:
        if not batch:
            return 0
        ex_params = [
            (
                item['source_key'],
                item['en'],
                item['zh'],
                wc,
                item['source'],
                item.get('ref_id'),
                item['attribution'],
                item['license'],
                item.get('audio_url'),
            )
            for item, wc, _ in batch
        ]
        links = []
        with conn.cursor() as cur:
            cur.executemany(ex_sql, ex_params)
            keys = [item['source_key'] for item, _, _ in batch]
            placeholders = ','.join(['%s'] * len(keys))
            cur.execute(
                'SELECT id, source_key FROM examples '
                f'WHERE source_key IN ({placeholders})',
                keys,
            )
            ex_id_by_key = {
                row['source_key']: row['id'] for row in cur.fetchall()
            }

            for item, _, score in batch:
                ex_id = ex_id_by_key.get(item['source_key'])
                if not ex_id:
                    continue
                tokens = normalizer.tokenize_and_lemmatize(
                    item['en'],
                    dynamic_lemma,
                )
                for tok in tokens:
                    wid = lowercase_ids.get(tok) or variant_ids.get(tok)
                    if wid:
                        links.append((wid, ex_id, score))
            if links:
                cur.executemany(map_sql, links)
        conn.commit()
        return len(links)

    for item in examples:
        wc, score = normalizer.score_example_sentence(item['en'], item['zh'])
        if score == 0:
            continue
        buffer.append((item, wc, score))
        ex_count += 1
        if len(buffer) >= batch_size:
            link_count += _flush(buffer)
            buffer = []
    link_count += _flush(buffer)
    return ex_count, link_count


def upsert_quotes(
    conn: connections.Connection,
    quotes: Iterable[Mapping[str, str]],
) -> int:
    """Batch-upserts bilingual daily quotes and proverbs idempotently.

    Args:
        conn: Open MySQL connection.
        quotes: Iterable of quote dictionaries.

    Returns:
        Number of upserted quote entries.
    """
    sql = """
        INSERT INTO daily_quotes (
            quote_hash, en_quote, zh_quote, author,
            category, char_len, source, attribution, license
        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
            zh_quote = VALUES(zh_quote),
            author = VALUES(author),
            category = VALUES(category),
            attribution = VALUES(attribution),
            license = VALUES(license)
    """
    params = []
    for quote in quotes:
        en_q = quote['en'].strip()
        zh_q = quote['zh'].strip()
        if not en_q or not zh_q:
            continue
        params.append(
            (
                normalizer.sha1_hex(en_q),
                en_q,
                zh_q,
                quote.get('author') or 'Anonymous',
                quote.get('category') or 'wisdom',
                min(len(en_q), 65535),
                quote['source'],
                quote['attribution'],
                quote['license'],
            )
        )
    if not params:
        return 0
    with conn.cursor() as cur:
        cur.executemany(sql, params)
    conn.commit()
    return len(params)


def atomic_publish_buckets_and_bump_version(
    conn: connections.Connection,
    source_tag: str | None = None,
) -> dict[str, int]:
    """Rebuilds gap-free buckets in staging, swaps via RENAME, and bumps version.

    Preserves `daily_editions` untouched so historical editions remain immutable.

    Args:
        conn: Open MySQL connection with CREATE/DROP/ALTER privileges.
        source_tag: Optional batch metadata label stored in `dataset_meta`.

    Returns:
        Summary dictionary with new dataset version and table counts.
    """
    source_ts = source_tag or datetime.datetime.now(
        datetime.timezone.utc
    ).strftime('%Y-%m-%dT%H:%M:%SZ')

    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE words w
            SET w.is_daily_eligible = CASE
                WHEN EXISTS (
                    SELECT 1 FROM word_senses ws
                    WHERE ws.word_id = w.id
                      AND ws.zh_def IS NOT NULL
                      AND ws.en_def IS NOT NULL
                ) AND (
                    EXISTS (
                        SELECT 1 FROM word_example_map wem
                        WHERE wem.word_id = w.id
                    )
                    OR w.collins >= 3
                    OR w.cefr IN ('B1', 'B2', 'C1')
                )
                THEN 1 ELSE 0
            END
            """
        )

        cur.execute('DROP TABLE IF EXISTS word_random_buckets_staging')
        cur.execute('DROP TABLE IF EXISTS word_random_buckets_old')
        cur.execute(
            'CREATE TABLE word_random_buckets_staging LIKE word_random_buckets'
        )

        cur.execute(
            'SELECT id, cefr, ngsl_tier, pos_mask, tag_csv, is_daily_eligible '
            'FROM words ORDER BY id ASC'
        )
        buckets: dict[str, list[int]] = {'all': []}
        for row in cur.fetchall():
            wid = int(row['id'])
            buckets['all'].append(wid)
            if row['is_daily_eligible']:
                buckets.setdefault('daily', []).append(wid)
            if row['cefr']:
                buckets.setdefault(f"cefr:{row['cefr']}", []).append(wid)
            if row['ngsl_tier']:
                buckets.setdefault(f"ngsl:{row['ngsl_tier']}", []).append(wid)
            mask = int(row['pos_mask'] or 0)
            for pos_name, bit in normalizer.POS_BIT_MAP.items():
                if mask & bit:
                    buckets.setdefault(f'pos:{pos_name}', []).append(wid)
            if row['tag_csv']:
                for tag in str(row['tag_csv']).split(','):
                    clean_tag = tag.strip().lower()
                    if clean_tag:
                        buckets.setdefault(f'tag:{clean_tag}', []).append(wid)

        insert_sql = (
            'INSERT INTO word_random_buckets_staging '
            '(bucket_key, seq_no, word_id) VALUES (%s, %s, %s)'
        )
        batch_rows: list[tuple[str, int, int]] = []
        total_bucket_rows = 0
        for b_key, wid_list in buckets.items():
            for seq_idx, wid in enumerate(wid_list, start=1):
                batch_rows.append((b_key, seq_idx, wid))
                total_bucket_rows += 1
                if len(batch_rows) >= 5000:
                    cur.executemany(insert_sql, batch_rows)
                    batch_rows = []
        if batch_rows:
            cur.executemany(insert_sql, batch_rows)
    conn.commit()

    with conn.cursor() as cur:
        cur.execute(
            'RENAME TABLE word_random_buckets TO word_random_buckets_old, '
            'word_random_buckets_staging TO word_random_buckets'
        )
        cur.execute('DROP TABLE IF EXISTS word_random_buckets_old')

        cur.execute('SELECT COUNT(*) AS c FROM words')
        word_count = int(cur.fetchone()['c'])
        cur.execute('SELECT COUNT(*) AS c FROM examples')
        example_count = int(cur.fetchone()['c'])
        cur.execute('SELECT COUNT(*) AS c FROM daily_quotes')
        quote_count = int(cur.fetchone()['c'])

        cur.execute(
            """
            INSERT INTO dataset_meta (
                id, version, word_count, example_count, quote_count,
                etl_source_ts
            ) VALUES (1, 1, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
                version = version + 1,
                word_count = VALUES(word_count),
                example_count = VALUES(example_count),
                quote_count = VALUES(quote_count),
                etl_source_ts = VALUES(etl_source_ts)
            """,
            (word_count, example_count, quote_count, source_ts),
        )
        cur.execute('SELECT version FROM dataset_meta WHERE id = 1')
        new_version = int(cur.fetchone()['version'])
    conn.commit()

    return {
        'version': new_version,
        'word_count': word_count,
        'example_count': example_count,
        'quote_count': quote_count,
        'bucket_count': len(buckets),
        'bucket_rows': total_bucket_rows,
    }


class VerificationError(RuntimeError):
    """Raised when post-import database integrity checks fail."""


def verify_database(conn: pymysql.connections.Connection) -> dict[str, int | str]:
    """Validates dataset_meta, mandatory attributions, and gap-free buckets."""
    with conn.cursor() as cur:
        cur.execute('SELECT * FROM dataset_meta WHERE id = 1')
        meta = cur.fetchone()
        if not meta or int(meta['version']) < 1:
            raise VerificationError('dataset_meta row missing or version < 1')

        for tbl in ('examples', 'daily_quotes'):
            cur.execute(
                f'SELECT COUNT(*) AS bad FROM {tbl} '
                "WHERE attribution IS NULL OR attribution = '' "
                "OR license IS NULL OR license = ''"
            )
            if int(cur.fetchone()['bad']) != 0:
                raise VerificationError(
                    f'{tbl} contains rows missing attribution/license'
                )

        cur.execute(
            """
            SELECT bucket_key,
                   COUNT(*) AS cnt,
                   MIN(seq_no) AS min_seq,
                   MAX(seq_no) AS max_seq
            FROM word_random_buckets
            GROUP BY bucket_key
            """
        )
        buckets = cur.fetchall()
        if len(buckets) < 3:
            raise VerificationError(
                'expected at least all, daily, and POS/CEFR buckets'
            )
        for bucket in buckets:
            cnt = int(bucket['cnt'])
            if int(bucket['min_seq']) != 1 or int(bucket['max_seq']) != cnt:
                raise VerificationError(
                    f"bucket {bucket['bucket_key']} has sequence gaps"
                )

        return {
            'status': 'OK',
            'dataset_version': int(meta['version']),
            'word_count': int(meta['word_count']),
            'example_count': int(meta['example_count']),
            'quote_count': int(meta['quote_count']),
            'verified_buckets': len(buckets),
        }
