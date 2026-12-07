# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Opt-in live-database scenarios for the Python ETL golden generator.

Importing the offline generator must not connect to, reset, or otherwise mutate
any database. Its ``--with-db`` branch validates the live-test environment and
calls :func:`generate_db_goldens` explicitly.
"""

from __future__ import annotations

from collections.abc import Iterable
import contextlib
import csv
import datetime
import itertools
import json
import os
import pathlib
import shutil
import tempfile
from typing import Any
import zipfile

from ode_etl import config as etl_config
from ode_etl import fetcher
from ode_etl import publisher
from ode_etl import seed_corpus
from tools._etl_golden_json import write_json

_ROOT = pathlib.Path(__file__).resolve().parents[2]
_SCHEMA_PATH = _ROOT / 'scripts' / 'schema.sql'
_DROP_TABLES = (
    *publisher._SWAP_TABLES,
    'word_example_map',
    'word_senses',
    'examples',
    'daily_quotes',
    'words',
    'daily_editions',
    'dataset_meta',
)
_DROPPED_WORD = 'lanternfish'
_DROPPED_EXAMPLE = 'The lanternfish glows quietly under dark ocean waves.'
_EDITION_DATE = '2035-01-01'
_S5_WORD = 'fixturecomet'
_S5_ENGLISH = 'the lanternfish glows quietly under dark ocean waves.'
_S5_TRANSLATION = '灯笼鱼在漆黑的海浪下安静地发光。'


def database_settings() -> etl_config.DatabaseSettings:
    """Reads the live-test database environment or refuses DB generation."""
    raw_port = os.environ.get('TEST_MYSQL_PORT')
    if not raw_port:
        raise ValueError('TEST_MYSQL_PORT is required for --with-db')
    try:
        port = int(raw_port)
    except ValueError as exc:
        raise ValueError('TEST_MYSQL_PORT must be an integer') from exc
    if not 1 <= port <= 65535:
        raise ValueError('TEST_MYSQL_PORT must be between 1 and 65535')

    database = os.environ.get('TEST_MYSQL_DB')
    if not database:
        raise ValueError('TEST_MYSQL_DB is required for --with-db')
    values = {
        'host': os.environ.get('TEST_MYSQL_HOST', '127.0.0.1'),
        'name': database,
        'user': os.environ.get('TEST_MYSQL_RW_USER', 'ode_etl_rw'),
        'password': os.environ.get('TEST_MYSQL_RW_PASS', 'etl_pass_test'),
    }
    env_names = {
        'host': 'TEST_MYSQL_HOST',
        'name': 'TEST_MYSQL_DB',
        'user': 'TEST_MYSQL_RW_USER',
    }
    for name, env_name in env_names.items():
        if not values[name]:
            raise ValueError(f'{env_name} must not be empty')
    return etl_config.DatabaseSettings(port=port, **values)


def _reset_database(conn: Any) -> None:
    """Drops only ETL-owned tables in the already-selected test schema."""
    with conn.cursor() as cur:
        cur.execute('DROP TABLE IF EXISTS ' + ', '.join(_DROP_TABLES))
    conn.commit()
    publisher.apply_schema(conn, _SCHEMA_PATH)


def _fixture_inputs(
    upstream: pathlib.Path,
    *,
    mode: str,
    drop_fixture_word: bool = False,
) -> tuple[Iterable[dict[str, Any]], Iterable[dict[str, str]], dict[str, str]]:
    """Builds parser iterators in the same precedence order as ``_import_corpus``."""
    cefr_map = fetcher.load_cefr_map(
        upstream / 'cefrj.csv',
        upstream / 'octanove_c1c2.csv',
    )
    lemma_lookup = fetcher.load_lemma_lookup(upstream / 'lemma.en.txt')
    upstream_words: Iterable[dict[str, Any]] = fetcher.iter_ecdict_csv(
        upstream / 'ecdict.csv', cefr_map=cefr_map
    )
    upstream_examples: Iterable[dict[str, str]] = fetcher.iter_manythings_bilingual(
        upstream / 'cmn-eng.zip'
    )
    if drop_fixture_word:
        upstream_words = (record for record in upstream_words if record['word'] != _DROPPED_WORD)
        upstream_examples = (
            record for record in upstream_examples if record['en'] != _DROPPED_EXAMPLE
        )

    words: Iterable[dict[str, Any]] = upstream_words
    if mode == 'full':
        words = itertools.chain(words, fetcher.iter_kaikki_jsonl(upstream / 'kaikki.jsonl.gz'))
    words = itertools.chain(words, seed_corpus.SEED_WORDS)
    examples = itertools.chain(upstream_examples, seed_corpus.SEED_EXAMPLES)
    return words, examples, lemma_lookup


def _publish_seed(conn: Any, scenario: str) -> None:
    publisher.publish_corpus(
        conn,
        mode='seed',
        words=seed_corpus.SEED_WORDS,
        examples=seed_corpus.SEED_EXAMPLES,
        quotes=seed_corpus.SEED_QUOTES,
        lemma_lookup={},
        source_tag='mode:seed',
        fingerprint=f'golden:{scenario}',
    )


def _publish_fixtures(
    conn: Any,
    upstream: pathlib.Path,
    *,
    mode: str,
    scenario: str,
    drop_fixture_word: bool = False,
) -> None:
    words, examples, lemma_lookup = _fixture_inputs(
        upstream, mode=mode, drop_fixture_word=drop_fixture_word
    )
    publisher.publish_corpus(
        conn,
        mode=mode,
        words=words,
        examples=examples,
        quotes=seed_corpus.SEED_QUOTES,
        lemma_lookup=lemma_lookup,
        source_tag=f'mode:{mode}',
        fingerprint=f'golden:{scenario}',
    )


def _insert_fixture_edition(conn: Any) -> None:
    with conn.cursor() as cur:
        cur.execute('SELECT id FROM words WHERE word = %s', (_DROPPED_WORD,))
        word = cur.fetchone()
        if word is None:
            raise RuntimeError(f'S4 fixture word {_DROPPED_WORD!r} was not published by S2')
        cur.execute('SELECT id FROM daily_quotes ORDER BY quote_hash LIMIT 1')
        quote = cur.fetchone()
        if quote is None:
            raise RuntimeError('S4 requires at least one seed quote')
        cur.execute(
            'INSERT INTO daily_editions '
            '(edition_date, word_id, quote_id, server_tz) VALUES (%s, %s, %s, %s)',
            (_EDITION_DATE, word['id'], quote['id'], 'UTC'),
        )
    conn.commit()


def _make_s5_upstream(upstream: pathlib.Path, destination: pathlib.Path) -> pathlib.Path:
    modified = destination / 'upstream'
    shutil.copytree(upstream, modified)
    _append_ecdict_word(modified / 'ecdict.csv')
    _replace_manythings_translation(modified / 'cmn-eng.txt')
    _replace_manythings_zip_translation(modified / 'cmn-eng.zip')
    return modified


def _append_ecdict_word(path: pathlib.Path) -> None:
    with path.open('r', encoding='utf-8', errors='replace', newline='') as fh:
        fieldnames = csv.DictReader(fh).fieldnames
    if not fieldnames:
        raise RuntimeError('S5 requires a header in ecdict.csv')
    row = dict.fromkeys(fieldnames, '')
    row.update(
        {
            'word': _S5_WORD,
            'definition': 'n. a synthetic comet used in a fixture',
            'translation': 'n. 测试彗星',
            'phonetic': 'fɪkstʃəkɒmɪt',
            'collins': '1',
            'tag': 'gre',
            'exchange': 's:fixturecomets',
        }
    )
    if path.stat().st_size and not path.read_bytes().endswith((b'\n', b'\r')):
        with path.open('ab') as fh:
            fh.write(b'\n')
    with path.open('a', encoding='utf-8', newline='') as fh:
        csv.DictWriter(fh, fieldnames=fieldnames, lineterminator='\n').writerow(row)


def _replace_line_translation(data: bytes) -> bytes:
    prefix = _DROPPED_EXAMPLE.encode() + b'\t'
    output: list[bytes] = []
    changed = False
    for line in data.splitlines(keepends=True):
        body = line.rstrip(b'\r\n')
        ending = line[len(body) :]
        if body.startswith(prefix):
            columns = body.split(b'\t')
            if len(columns) < 2:
                raise RuntimeError('S5 ManyThings fixture row has fewer than two columns')
            columns[0] = _S5_ENGLISH.encode()
            columns[1] = _S5_TRANSLATION.encode()
            line = b'\t'.join(columns) + ending
            changed = True
        output.append(line)
    if not changed:
        raise RuntimeError(f'S5 could not find ManyThings sentence {_DROPPED_EXAMPLE!r}')
    return b''.join(output)


def _replace_manythings_translation(path: pathlib.Path) -> None:
    path.write_bytes(_replace_line_translation(path.read_bytes()))


def _replace_manythings_zip_translation(path: pathlib.Path) -> None:
    replacement = path.with_suffix('.modified.zip')
    changed = False
    selected = False
    with zipfile.ZipFile(path) as source, zipfile.ZipFile(replacement, 'w') as target:
        for info in source.infolist():
            data = source.read(info.filename)
            if (
                not selected
                and info.filename.endswith('.txt')
                and 'about' not in info.filename.lower()
            ):
                selected = True
                updated = _replace_line_translation(data)
                changed = changed or updated != data
                data = updated
            target.writestr(info, data)
    if not changed:
        raise RuntimeError('S5 did not modify a text member in cmn-eng.zip')
    replacement.replace(path)


_DUMP_QUERIES = (
    (
        'words',
        'SELECT id, word, sw, word_len, ipa_uk, ipa_us, cefr, cefr_source, '
        'ngsl_tier, collins, oxford_3000, pos_mask, tag_csv, exchange_json, '
        'is_daily_eligible FROM words ORDER BY word',
    ),
    (
        'word_senses',
        'SELECT s.id, s.word_id, w.word, s.pos, s.zh_def, s.en_def, s.source, '
        's.sort_order FROM word_senses s LEFT JOIN words w ON w.id = s.word_id '
        'ORDER BY w.word, s.pos, s.sort_order, s.id',
    ),
    (
        'examples',
        'SELECT id, source_key, en_text, zh_text, word_count, source, source_ref_id, '
        'attribution, license, audio_url FROM examples ORDER BY source_key',
    ),
    (
        'word_example_map',
        'SELECT m.word_id, w.word, m.example_id, e.source_key, m.rank_score '
        'FROM word_example_map m LEFT JOIN words w ON w.id = m.word_id '
        'LEFT JOIN examples e ON e.id = m.example_id '
        'ORDER BY w.word, e.source_key, m.rank_score, m.word_id, m.example_id',
    ),
    (
        'daily_quotes',
        'SELECT id, quote_hash, en_quote, zh_quote, author, category, char_len, source, '
        'attribution, license FROM daily_quotes ORDER BY quote_hash',
    ),
    (
        'daily_editions',
        'SELECT d.edition_date, d.word_id, w.word, d.quote_id, q.quote_hash, d.server_tz '
        'FROM daily_editions d LEFT JOIN words w ON w.id = d.word_id '
        'LEFT JOIN daily_quotes q ON q.id = d.quote_id '
        'ORDER BY d.edition_date, d.word_id, d.quote_id',
    ),
    (
        'dataset_meta',
        'SELECT id, version, word_count, example_count, quote_count, etl_source_ts '
        'FROM dataset_meta WHERE id = 1',
    ),
)


def _json_value(value: Any) -> Any:
    if isinstance(value, (datetime.date, datetime.datetime)):
        return value.isoformat()
    if isinstance(value, bytes):
        return value.decode('utf-8', errors='replace')
    return value


def _dump_database(conn: Any) -> dict[str, Any]:
    document: dict[str, Any] = {}
    for name, query in _DUMP_QUERIES:
        with conn.cursor() as cur:
            cur.execute(query)
            rows = cur.fetchall()
        normalized = [{key: _json_value(value) for key, value in row.items()} for row in rows]
        if name == 'words':
            for row in normalized:
                exchange = row.get('exchange_json')
                if isinstance(exchange, str):
                    row['exchange_json'] = json.loads(exchange)
        document[name] = normalized[0] if name == 'dataset_meta' and normalized else normalized
    return document


def generate_db_goldens(
    settings: etl_config.DatabaseSettings,
    upstream: pathlib.Path,
    destination: pathlib.Path,
) -> None:
    """Runs S1-S5 in a disposable schema and writes deterministic snapshots.

    Every scenario starts with a destructive reset of ETL-owned tables. The
    selected schema must therefore be a dedicated test database.
    """
    required = (
        'ecdict.csv',
        'lemma.en.txt',
        'cefrj.csv',
        'octanove_c1c2.csv',
        'cmn-eng.txt',
        'cmn-eng.zip',
        'kaikki.jsonl.gz',
    )
    missing = [name for name in required if not (upstream / name).is_file()]
    if missing:
        raise ValueError(f'missing upstream fixture files: {", ".join(missing)}')
    destination.mkdir(parents=True, exist_ok=True)

    with (
        contextlib.closing(
            publisher.connect_mysql(
                settings.host,
                settings.port,
                settings.user,
                settings.password,
                settings.name,
                tls=False,
            )
        ) as conn,
        publisher.etl_lock(conn),
    ):
        _generate_scenarios(conn, upstream, destination)


def _generate_scenarios(conn: Any, upstream: pathlib.Path, destination: pathlib.Path) -> None:
    """Runs the destructive scenario sequence while the caller owns the ETL lock."""
    _reset_database(conn)
    _publish_seed(conn, 'S1')
    write_json(destination / 'db_S1.json', _dump_database(conn))

    _reset_database(conn)
    _publish_fixtures(conn, upstream, mode='incremental', scenario='S2')
    write_json(destination / 'db_S2.json', _dump_database(conn))

    _reset_database(conn)
    _publish_fixtures(conn, upstream, mode='incremental', scenario='S3-base')
    _publish_fixtures(conn, upstream, mode='full', scenario='S3')
    write_json(destination / 'db_S3.json', _dump_database(conn))

    _reset_database(conn)
    _publish_fixtures(conn, upstream, mode='incremental', scenario='S4-base')
    _insert_fixture_edition(conn)
    _publish_fixtures(
        conn,
        upstream,
        mode='full',
        scenario='S4',
        drop_fixture_word=True,
    )
    write_json(destination / 'db_S4.json', _dump_database(conn))

    _reset_database(conn)
    _publish_fixtures(conn, upstream, mode='incremental', scenario='S5-base')
    with tempfile.TemporaryDirectory(prefix='etl-golden-s5-') as temp_dir:
        modified = _make_s5_upstream(upstream, pathlib.Path(temp_dir))
        _publish_fixtures(conn, modified, mode='incremental', scenario='S5')
    write_json(destination / 'db_S5.json', _dump_database(conn))
