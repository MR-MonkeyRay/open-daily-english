# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Builds and publishes complete MySQL corpus snapshots."""

from __future__ import annotations

from collections import ChainMap
from collections.abc import Container
from collections.abc import Iterable
from collections.abc import Iterator
from collections.abc import Mapping
import contextlib
import dataclasses
import json
import logging
import pathlib
import re
import ssl
from typing import Any
from typing import Literal

import pymysql
from pymysql import connections

from ode_etl import normalizer

_HEADWORD_MIGRATION = '001_case_sensitive_headwords.sql'
_MIGRATION_DIR = pathlib.Path('migrations')
# ECDICT uses "ky"; curated seeds use "kaoyan" for the same exam.
_EXAM_TAG_PATTERN = r'(^|,)(zk|gk|cet4|cet6|ky|kaoyan|ielts|toefl|gre)(,|$)'


@dataclasses.dataclass(frozen=True)
class CorpusTables:
    """Fixed corpus table names; choose a suffix, never interpolate user input."""

    words: str
    senses: str
    examples: str
    example_map: str
    quotes: str


_LIVE = CorpusTables('words', 'word_senses', 'examples', 'word_example_map', 'daily_quotes')
_STAGING = CorpusTables(*(name + '_staging' for name in dataclasses.astuple(_LIVE)))
_OLD = CorpusTables(*(name + '_old' for name in dataclasses.astuple(_LIVE)))
_STAGING_NAMES = dataclasses.astuple(_STAGING)
_OLD_NAMES = dataclasses.astuple(_OLD)
_TABLES = tuple(zip(dataclasses.astuple(_LIVE), _STAGING_NAMES, _OLD_NAMES, strict=True))
_SWAP_TABLES = (*_STAGING_NAMES, *_OLD_NAMES)
_COUNTED_TABLES = (
    (_LIVE.words, 'word_count'),
    (_LIVE.examples, 'example_count'),
    (_LIVE.quotes, 'quote_count'),
)


class EtlLockHeldError(RuntimeError):
    """Raised when another ETL process owns the database advisory lock."""


@contextlib.contextmanager
def etl_lock(conn: connections.Connection, timeout: int = 0) -> Iterator[None]:
    """Excludes other ETL runs in the selected database on this connection."""
    with conn.cursor() as cur:
        cur.execute("SELECT GET_LOCK(CONCAT('ode_etl:', DATABASE()), %s) AS acquired", (timeout,))
        acquired = cur.fetchone()['acquired']
    if acquired == 0:
        raise EtlLockHeldError('another ETL run holds the lock')
    if acquired != 1:
        raise RuntimeError('could not acquire the ETL database lock')
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION lock_wait_timeout = 30')
        yield
    finally:
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT RELEASE_LOCK(CONCAT('ode_etl:', DATABASE()))")
        except pymysql.MySQLError:
            logging.exception('Could not release the ETL lock explicitly')


def connect_mysql(
    host: str,
    port: int,
    user: str,
    password: str | bytes,
    database: str,
    *,
    tls: ssl.SSLContext | Literal[False] | None = None,
) -> connections.Connection:
    """Opens a UTF-8mb4 PyMySQL connection to an external MySQL/MariaDB server.

    Args:
        host: Database hostname or IP address.
        port: Database TCP port.
        user: Database username.
        password: Database password.
        database: Target schema name.
        tls: TLS context to require, False to disable TLS, or None to leave
            PyMySQL's defaults in place.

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
        ssl=tls if tls is not False else None,
        ssl_disabled=tls is False,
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


def apply_pending_migrations(
    conn: connections.Connection,
    scripts_dir: pathlib.Path,
    *,
    init_schema: bool,
) -> None:
    """Applies upgrades in order or names the first migration needed."""
    migrations = (
        (
            _HEADWORD_MIGRATION,
            """
            SELECT COLLATION_NAME AS collation_name
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'words' AND COLUMN_NAME = 'word'
              AND COLLATION_NAME <> 'utf8mb4_bin'
            """,
        ),
        (
            '002_drop_random_buckets.sql',
            """
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME IN ('word_random_buckets',
                                 'word_random_buckets_staging',
                                 'word_random_buckets_old')
            LIMIT 1
            """,
        ),
        (
            '003_drop_unused_word_columns.sql',
            """
            SELECT COLUMN_NAME
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'words' AND COLUMN_NAME = 'rand_key'
            """,
        ),
        (
            '004_add_cefr_source.sql',
            """
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'words'
              AND NOT EXISTS (
                  SELECT 1 FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE()
                    AND TABLE_NAME = 'words' AND COLUMN_NAME = 'cefr_source'
              )
            """,
        ),
        (
            '005_drop_sense_synset_id.sql',
            """
            SELECT COLUMN_NAME
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'word_senses' AND COLUMN_NAME = 'synset_id'
            """,
        ),
        (
            '006_add_etl_fingerprint.sql',
            """
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dataset_meta'
              AND NOT EXISTS (
                  SELECT 1 FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE()
                    AND TABLE_NAME = 'dataset_meta' AND COLUMN_NAME = 'etl_fingerprint'
              )
            """,
        ),
    )
    for filename, probe in migrations:
        with conn.cursor() as cur:
            cur.execute(probe)
            pending = cur.fetchone()
        if pending is None:
            continue

        migration = _MIGRATION_DIR / filename
        if not init_schema:
            reason = (
                f'words.word uses collation {pending["collation_name"]!r}; '
                if filename == _HEADWORD_MIGRATION
                else ''
            )
            raise RuntimeError(
                f'{reason}apply scripts/{migration} to the selected database '
                'before importing with etl.init_schema=false'
            )
        logging.info('Applying migration %s', migration)
        apply_schema(conn, scripts_dir / migration)


def upsert_words_and_senses(
    conn: connections.Connection,
    records: Iterable[Mapping[str, Any]],
    batch_size: int = 1000,
    *,
    tables: CorpusTables = _STAGING,
    written: set[int] | None = None,
) -> int:
    """Batch-upserts headwords and POS-aligned senses idempotently.

    Args:
        conn: Open MySQL connection.
        records: Iterable of normalized word dictionaries.
        batch_size: Rows per transaction batch.
        tables: Target corpus tables.
        written: Optional set collecting written headword IDs.

    Returns:
        Total number of processed word records.

    Raises:
        ValueError: A headword is empty after trimming.
        RuntimeError: An upserted headword ID could not be resolved.
    """
    word_sql = f"""
        INSERT INTO {tables.words} (
            word, sw, word_len, ipa_uk, ipa_us, cefr, cefr_source, ngsl_tier,
            collins, oxford_3000, pos_mask, tag_csv, exchange_json
        ) VALUES (
            %s, %s, %s, %s, %s, %s, %s, %s,
            %s, %s, %s, %s, %s
        )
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
            exchange_json = COALESCE(VALUES(exchange_json), exchange_json)
    """
    sense_sql = f"""
        INSERT INTO {tables.senses} (
            word_id, pos, zh_def, en_def, source, sort_order
        ) VALUES (%s, %s, %s, %s, %s, %s)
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
            ex_dict = rec.get('exchange')
            senses = rec.get('senses') or []
            pos_mask = rec.get('pos_mask') or normalizer.compute_pos_mask(s[0] for s in senses)
            cefr = rec.get('cefr')
            word_params.append(
                (
                    word,
                    rec.get('sw') or normalizer.strip_word(word),
                    min(len(word), 255),
                    rec.get('ipa_uk'),
                    rec.get('ipa_us'),
                    cefr,
                    rec.get('cefr_source') if cefr is not None else None,
                    rec.get('ngsl_tier'),
                    rec.get('collins', 0),
                    rec.get('oxford_3000', 0),
                    pos_mask,
                    rec.get('tag_csv') or rec.get('tags'),
                    json.dumps(ex_dict, ensure_ascii=False) if ex_dict else None,
                )
            )

        words_list = [word for word, _ in batch]
        placeholders = ','.join(['%s'] * len(words_list))
        try:
            with conn.cursor() as cur:
                cur.executemany(word_sql, word_params)
                cur.execute(
                    f'SELECT id, word FROM {tables.words} WHERE word IN ({placeholders})',
                    words_list,
                )
                id_by_word = {row['word']: row['id'] for row in cur.fetchall()}

                sense_params = []
                for word, rec in batch:
                    wid = id_by_word.get(word)
                    if wid is None:
                        raise RuntimeError(f'Could not resolve headword ID for {word!r}')
                    for order_idx, sense in enumerate(rec.get('senses') or []):
                        pos, zh_def, en_def, src = sense
                        sense_params.append((wid, pos, zh_def, en_def, src, order_idx))
                if sense_params:
                    cur.executemany(sense_sql, sense_params)
            conn.commit()
            if written is not None:
                written.update(id_by_word.values())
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
    *,
    tables: CorpusTables = _STAGING,
    written: set[str] | None = None,
) -> tuple[int, int]:
    """Upserts bilingual examples and aligns them to headwords via lemmatization.

    Prefers an exact lowercase headword, then a sole case variant.

    Args:
        conn: Open MySQL connection.
        examples: Iterable of bilingual sentence dictionaries.
        lemma_lookup: Inflected variant -> stem lookup dictionary.
        batch_size: Sentence batch size per commit.
        tables: Target corpus tables.
        written: Optional set collecting written example source keys.

    Returns:
        Tuple `(example_count, alignment_link_count)`.
    """
    lowercase_ids: dict[str, int] = {}
    variant_ids: dict[str, int | None] = {}
    # Exchange forms override the upstream lemma lookup; the highest word ID wins ties.
    dynamic_lemma = ChainMap({}, lemma_lookup)

    with conn.cursor(pymysql.cursors.SSDictCursor) as stream_cur:
        stream_cur.execute(f'SELECT id, word, exchange_json FROM {tables.words} ORDER BY id')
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
                    ex_map = json.loads(ex_raw) if isinstance(ex_raw, str) else ex_raw
                    for key, form in ex_map.items():
                        if key in {'p', 'd', 'i', '3', 'r', 't', 's'} and (isinstance(form, str)):
                            dynamic_lemma[form.lower()] = w_low
                except (TypeError, ValueError):
                    pass

    # Membership only: do not copy the entire dictionary into a third index.
    known_headwords = ChainMap(lowercase_ids, variant_ids)

    ex_sql = f"""
        INSERT INTO {tables.examples} (
            source_key, en_text, zh_text, word_count,
            source, source_ref_id, attribution, license, audio_url
        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
            en_text = VALUES(en_text),
            zh_text = VALUES(zh_text),
            attribution = VALUES(attribution),
            license = VALUES(license)
    """
    map_sql = f"""
        INSERT INTO {tables.example_map} (word_id, example_id, rank_score)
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
                f'SELECT id, source_key FROM {tables.examples} '
                f'WHERE source_key IN ({placeholders})',
                keys,
            )
            ex_id_by_key = {row['source_key']: row['id'] for row in cur.fetchall()}

            for item, _, score in batch:
                ex_id = ex_id_by_key.get(item['source_key'])
                if not ex_id:
                    continue
                tokens = normalizer.tokenize_and_lemmatize(
                    item['en'],
                    dynamic_lemma,
                    known_headwords,
                )
                for tok in tokens:
                    wid = lowercase_ids.get(tok) or variant_ids.get(tok)
                    if wid:
                        links.append((wid, ex_id, score))
            if ex_id_by_key:
                # Replace prior alignments for refreshed examples, including guesses
                # that are no longer valid with the current headwords and lemmas.
                ids = list(ex_id_by_key.values())
                placeholders = ','.join(['%s'] * len(ids))
                cur.execute(
                    f'DELETE FROM {tables.example_map} WHERE example_id IN ({placeholders})',
                    ids,
                )
            if links:
                cur.executemany(map_sql, links)
        conn.commit()
        if written is not None:
            written.update(ex_id_by_key)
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
    *,
    tables: CorpusTables = _STAGING,
    written: set[str] | None = None,
) -> int:
    """Batch-upserts bilingual daily quotes and proverbs idempotently.

    Args:
        conn: Open MySQL connection.
        quotes: Iterable of quote dictionaries.
        tables: Target corpus tables.
        written: Optional set collecting written quote hashes.

    Returns:
        Number of upserted quote entries.
    """
    sql = f"""
        INSERT INTO {tables.quotes} (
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
    if written is not None:
        written.update(param[0] for param in params)
    return len(params)


def _create_staging(conn: connections.Connection) -> None:
    """Copies the live corpus, including the high-water mark of numeric IDs."""
    with conn.cursor() as cur:
        cur.execute('DROP TABLE IF EXISTS ' + ', '.join(_SWAP_TABLES))
        for live, staging, _ in _TABLES:
            cur.execute(f'CREATE TABLE {staging} LIKE {live}')
            cur.execute(f'INSERT INTO {staging} SELECT * FROM {live}')
            if live != _LIVE.example_map:
                # LIKE can reset the counter to MAX(id)+1, making an ID that
                # was pruned during an earlier release refer to a new record.
                cur.execute(f'SHOW CREATE TABLE {live}')
                ddl = cur.fetchone()['Create Table']
                match = re.search(r'\bAUTO_INCREMENT=(\d+)', ddl)
                if match:
                    next_id = int(match[1])
                    cur.execute(f'ALTER TABLE {staging} AUTO_INCREMENT = {next_id}')
    conn.commit()


def _missing_id_batches(
    conn: connections.Connection,
    table: str,
    key: str,
    written: Container[int | str],
    batch_size: int = 1000,
) -> Iterator[list[int]]:
    """Scans ordered IDs in bounded batches, closing the cursor before deletes."""
    columns = 'id' if key == 'id' else f'id, {key}'
    after_id = 0
    while True:
        with conn.cursor() as cur:
            cur.execute(
                f'SELECT {columns} FROM {table} WHERE id > %s ORDER BY id LIMIT %s',
                (after_id, batch_size),
            )
            rows = cur.fetchall()
        if not rows:
            break
        after_id = rows[-1]['id']
        missing = [row['id'] for row in rows if row[key] not in written]
        if missing:
            yield missing
        if len(rows) < batch_size:
            break


def prune_full_corpus(
    conn: connections.Connection,
    tables: CorpusTables,
    written_words: set[int],
    written_examples: set[str],
    written_quotes: set[str],
) -> None:
    """Removes untouched corpus rows and their links, but keeps edition history."""
    if not written_words or not written_quotes:
        raise ValueError('A full import must write at least one word and one quote')

    for table, key, written, edition_key in (
        (tables.words, 'id', written_words, 'word_id'),
        (tables.examples, 'source_key', written_examples, None),
        (tables.quotes, 'quote_hash', written_quotes, 'quote_id'),
    ):
        guard = (
            f' AND NOT EXISTS (SELECT 1 FROM daily_editions d WHERE d.{edition_key} = {table}.id)'
            if edition_key
            else ''
        )
        for ids in _missing_id_batches(conn, table, key, written):
            if table == tables.examples and not written:
                raise ValueError('A full import cannot remove every example')
            placeholders = ','.join(['%s'] * len(ids))
            with conn.cursor() as cur:
                cur.execute(
                    f'DELETE FROM {table} WHERE id IN ({placeholders}){guard}',
                    ids,
                )

    dependent_deletes = (
        (
            tables.senses,
            f'DELETE s FROM {tables.senses} s '
            f'LEFT JOIN {tables.words} w ON w.id = s.word_id WHERE w.id IS NULL',
        ),
        (
            tables.example_map,
            f'DELETE m FROM {tables.example_map} m '
            f'LEFT JOIN {tables.words} w ON w.id = m.word_id '
            f'LEFT JOIN {tables.examples} e ON e.id = m.example_id '
            'WHERE w.id IS NULL OR e.id IS NULL',
        ),
    )
    with conn.cursor() as cur:
        for table, sql in dependent_deletes:
            if cur.execute(sql) > 0:
                cur.execute(f'SELECT 1 FROM {table} LIMIT 1')
                if cur.fetchone() is None:
                    raise ValueError(f'A full import cannot empty {table}')
    conn.commit()


def recompute_daily_eligibility(conn: connections.Connection, tables: CorpusTables) -> None:
    """Recomputes eligibility against the final staged senses and alignments."""
    with conn.cursor() as cur:
        cur.execute(
            f"""
            UPDATE {tables.words} w
            SET w.is_daily_eligible = CASE
                WHEN (
                    w.cefr_source IN ('cefrj', 'octanove', 'curated')
                    OR w.oxford_3000 = 1
                    OR w.collins >= 1
                    OR w.tag_csv REGEXP %s
                ) AND EXISTS (
                    SELECT 1 FROM {tables.senses} ws
                    WHERE ws.word_id = w.id
                      AND ws.zh_def IS NOT NULL
                      AND ws.en_def IS NOT NULL
                ) AND (
                    EXISTS (
                        SELECT 1 FROM {tables.example_map} wem
                        WHERE wem.word_id = w.id
                    )
                    OR w.collins >= 3
                    OR (w.cefr IN ('B1', 'B2', 'C1') AND w.cefr_source <> 'inferred')
                )
                THEN 1 ELSE 0
            END
            """,
            (_EXAM_TAG_PATTERN,),
        )
    conn.commit()


def _restore_edition_references(cur: pymysql.cursors.Cursor) -> None:
    """Restores rows picked by the API after full-mode pruning."""
    cur.execute(
        """
        INSERT INTO word_senses
        SELECT s.*
        FROM (SELECT DISTINCT word_id FROM daily_editions) d
        JOIN word_senses_old s ON s.word_id = d.word_id
        LEFT JOIN words w ON w.id = d.word_id
        WHERE w.id IS NULL
        """
    )
    for live, old, edition_key in (
        (_LIVE.words, _OLD.words, 'word_id'),
        (_LIVE.quotes, _OLD.quotes, 'quote_id'),
    ):
        cur.execute(
            f'INSERT INTO {live} SELECT prior.* '
            f'FROM (SELECT DISTINCT {edition_key} FROM daily_editions) d '
            f'JOIN {old} prior ON prior.id = d.{edition_key} '
            f'LEFT JOIN {live} current_row ON current_row.id = d.{edition_key} '
            'WHERE current_row.id IS NULL'
        )


def _recover_edition_references(conn: connections.Connection) -> None:
    """Restores missing edition references if a swap left the old tables in place."""
    old_sources = (_OLD.words, _OLD.senses, _OLD.quotes)
    with conn.cursor() as cur:
        cur.execute(
            'SELECT COUNT(*) AS n FROM information_schema.TABLES '
            'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s, %s, %s)',
            old_sources,
        )
        if cur.fetchone()['n'] == len(old_sources):
            _restore_edition_references(cur)
    conn.commit()


def _atomic_publish(
    conn: connections.Connection, source_tag: str, fingerprint: str | None = None
) -> dict[str, int]:
    """Swaps all five tables, restores late edition references, then versions."""
    rename = ', '.join(f'{live} TO {old}, {staging} TO {live}' for live, staging, old in _TABLES)
    with conn.cursor() as cur:
        cur.execute('RENAME TABLE ' + rename)
        _restore_edition_references(cur)

        counts = {}
        for table, label in _COUNTED_TABLES:
            cur.execute(f'SELECT COUNT(*) AS n FROM {table}')
            counts[label] = int(cur.fetchone()['n'])

        cur.execute(
            """
            INSERT INTO dataset_meta (
                id, version, word_count, example_count, quote_count,
                etl_source_ts, etl_fingerprint
            ) VALUES (1, 1, %s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
                version = version + 1,
                word_count = VALUES(word_count),
                example_count = VALUES(example_count),
                quote_count = VALUES(quote_count),
                etl_source_ts = VALUES(etl_source_ts),
                etl_fingerprint = VALUES(etl_fingerprint)
            """,
            (
                counts['word_count'],
                counts['example_count'],
                counts['quote_count'],
                source_tag,
                fingerprint,
            ),
        )
        cur.execute('SELECT version FROM dataset_meta WHERE id = 1')
        version = int(cur.fetchone()['version'])
    conn.commit()

    with conn.cursor() as cur:
        cur.execute('DROP TABLE ' + ', '.join(_OLD_NAMES))
    return {'version': version, **counts}


def publish_corpus(
    conn: connections.Connection,
    *,
    mode: str,
    words: Iterable[Mapping[str, Any]],
    examples: Iterable[Mapping[str, str]],
    quotes: Iterable[Mapping[str, str]],
    lemma_lookup: Mapping[str, str],
    source_tag: str | None = None,
    fingerprint: str | None = None,
) -> dict[str, int]:
    """Publishes normalized input records while the caller holds the ETL lock."""
    _recover_edition_references(conn)
    try:
        _create_staging(conn)
        word_ids: set[int] | None = set() if mode == 'full' else None
        example_keys: set[str] | None = set() if mode == 'full' else None
        quote_keys: set[str] | None = set() if mode == 'full' else None
        word_count = upsert_words_and_senses(conn, words, written=word_ids)
        example_count, links = upsert_examples_and_align(
            conn, examples, lemma_lookup, written=example_keys
        )
        quote_count = upsert_quotes(conn, quotes, written=quote_keys)
        logging.info(
            'Staged %d words, %d examples (%d alignments), and %d quotes',
            word_count,
            example_count,
            links,
            quote_count,
        )
        if word_ids is not None and example_keys is not None and quote_keys is not None:
            prune_full_corpus(conn, _STAGING, word_ids, example_keys, quote_keys)
        recompute_daily_eligibility(conn, _STAGING)
        return _atomic_publish(conn, source_tag or f'mode:{mode}', fingerprint)
    except BaseException:
        # RENAME implicitly commits. Roll back incomplete DML, and never
        # drop _old here: it may be needed to finish a completed swap.
        try:
            conn.rollback()
            with conn.cursor() as cur:
                cur.execute('DROP TABLE IF EXISTS ' + ', '.join(_STAGING_NAMES))
        except pymysql.MySQLError:
            logging.exception('Could not clean up ETL staging tables')
        raise


class VerificationError(RuntimeError):
    """Raised when post-import database integrity checks fail."""


def verify_database(conn: connections.Connection) -> dict[str, int | str]:
    """Validates the published corpus, edition references, and swap cleanup."""
    with conn.cursor() as cur:
        cur.execute('SELECT version FROM dataset_meta WHERE id = 1')
        meta = cur.fetchone()
        version = int(meta['version']) if meta else 0
        if version < 1:
            raise VerificationError('dataset_meta row missing or version < 1')

        for tbl in (_LIVE.examples, _LIVE.quotes):
            cur.execute(
                f'SELECT 1 FROM {tbl} '
                "WHERE attribution IS NULL OR attribution = '' "
                "OR license IS NULL OR license = '' LIMIT 1"
            )
            if cur.fetchone() is not None:
                raise VerificationError(f'{tbl} contains rows missing attribution/license')

        counts = {}
        for table, label in _COUNTED_TABLES:
            cur.execute(f'SELECT COUNT(*) AS n FROM {table}')
            counts[label] = int(cur.fetchone()['n'])
            if not counts[label] and table != _LIVE.examples:
                raise VerificationError(f'{table} is empty')

        cur.execute('SELECT 1 FROM words WHERE is_daily_eligible = 1 LIMIT 1')
        if cur.fetchone() is None:
            raise VerificationError('no daily-eligible word')

        cur.execute(
            'SELECT d.edition_date FROM daily_editions d '
            'LEFT JOIN words w ON w.id = d.word_id '
            'LEFT JOIN daily_quotes q ON q.id = d.quote_id '
            'WHERE w.id IS NULL OR q.id IS NULL LIMIT 1'
        )
        orphan = cur.fetchone()
        if orphan is not None:
            raise VerificationError(
                f'daily_editions has a missing word or quote on {orphan["edition_date"]}'
            )

        swap_tables = (*_SWAP_TABLES, 'word_random_buckets_staging', 'word_random_buckets_old')
        placeholders = ','.join(['%s'] * len(swap_tables))
        cur.execute(
            'SELECT TABLE_NAME AS name FROM information_schema.TABLES '
            f'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ({placeholders}) '
            'LIMIT 1',
            swap_tables,
        )
        leftover = cur.fetchone()
        if leftover is not None:
            raise VerificationError(f'leftover corpus swap table: {leftover["name"]}')

    return {'status': 'OK', 'dataset_version': version, **counts}
