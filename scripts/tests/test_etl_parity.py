# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Exercise parity argument parsing and SQL without a MySQL server."""

from contextlib import closing
import sqlite3
from typing import Any

import pytest

from tools import etl_parity_compare as parity


def test_argument_parsing() -> None:
    assert parity.parse_args([]).mode is None
    assert parity.parse_args(['--mode', 'full']).mode == 'full'
    with pytest.raises(SystemExit) as exc:
        parity.parse_args(['--mode', 'bogus'])
    assert exc.value.code == 2


def test_database_env() -> None:
    assert parity.database_options({}) == {'host': '127.0.0.1', 'port': 3306}
    assert parity.database_options({'PARITY_DB_PORT': '3307', 'PARITY_DB_HOST': 'db'}) == {
        'host': 'db',
        'port': 3307,
    }
    with pytest.raises(ValueError, match='PARITY_DB_HOST'):
        parity.database_options({'PARITY_DB_HOST': ' '})


@pytest.mark.parametrize('port', ['', 'oops', '0', '65536'])
def test_invalid_port(port: str) -> None:
    with pytest.raises(ValueError, match='PARITY_DB_PORT'):
        parity.database_options({'PARITY_DB_PORT': port})


def test_strict_sql_and_exclusions() -> None:
    metadata = parity.Table(
        (
            parity.Column('id', 'int'),
            parity.Column('test`name', 'varchar', 'utf8mb4'),
            parity.Column('updated_at', 'timestamp', default='CURRENT_TIMESTAMP(6)'),
            parity.Column('created_at', 'datetime', default='current_timestamp()'),
            parity.Column('touched_at', 'datetime', extra='DEFAULT_GENERATED on update now()'),
            parity.Column('literal_date', 'datetime', default='2000-01-01 00:00:00'),
        ),
        ('id',),
    )
    assert parity.excluded_columns('words', metadata) == {'updated_at', 'created_at', 'touched_at'}
    join = parity.build_join('words', metadata)
    sql = join.counts(compare_values=True)
    assert 'FROM `ode_parity_py`.`words` AS l LEFT JOIN `ode_parity_go`.`words` AS r' in sql
    assert 'ON r.`id` = l.`id`' in sql
    assert 'CAST(l.`test``name` AS BINARY) <=> CAST(r.`test``name` AS BINARY)' in sql
    assert 'l.`literal_date` <=> r.`literal_date`' in sql
    assert 'updated_at' not in sql
    assert 'LIMIT 10' in join.samples(differing=True)
    assert 'r.`id` IS NULL' in join.samples(differing=False)


def test_dataset_meta_compares_source_label() -> None:
    metadata = parity.Table(
        tuple(
            parity.Column(name, 'varchar', 'utf8mb4')
            for name in ('id', 'etl_source_ts', 'etl_fingerprint')
        ),
        ('id',),
    )
    sql = parity.build_join('dataset_meta', metadata).counts(compare_values=True)
    assert 'etl_fingerprint' not in sql
    assert 'etl_source_ts' in sql


def test_map_joins_both_references() -> None:
    metadata = parity.Table(
        tuple(parity.Column(name, 'int') for name in ('word_id', 'example_id', 'rank_score')),
        ('word_id', 'example_id'),
    )
    sql = parity.build_join('word_example_map', metadata, natural=True, reverse=True)
    assert 'FROM `ode_parity_go`.`word_example_map`' in sql.from_sql
    assert 'r.`word_id` = r_words.id AND r.`example_id` = r_examples.id' in sql.from_sql
    assert 'r_examples.`source_key` = l_examples.`source_key`' in sql.from_sql
    assert 'l.`rank_score` <=> r.`rank_score`' in sql.different
    assert 'AS `go_word`' in sql.samples(differing=False, reverse=True)
    assert 'AS `go_source_key`' in sql.samples(differing=False, reverse=True)


def test_join_counts_separate_id_and_payload_drift() -> None:
    # SQLite exercises join cardinality and NULLs; translate the two MySQL
    # spellings used by the generator. This is not a server compatibility test.
    with closing(sqlite3.connect(':memory:')) as db:
        for schema, word_id, senses in (
            ('ode_parity_py', 1, [(1, 0, None), (2, 1, 'Old'), (3, 2, 'gone')]),
            ('ode_parity_go', 2, [(4, 0, None), (5, 1, 'old'), (6, 3, 'new')]),
        ):
            db.execute(f"ATTACH DATABASE ':memory:' AS {schema}")
            db.execute(f'CREATE TABLE {schema}.words (id INTEGER PRIMARY KEY, word TEXT UNIQUE)')
            db.execute(f'INSERT INTO {schema}.words VALUES (?, ?)', (word_id, 'test'))
            db.execute(
                f'CREATE TABLE {schema}.word_senses (id INTEGER PRIMARY KEY, word_id INTEGER, '
                'pos TEXT, sort_order INTEGER, en_def TEXT COLLATE NOCASE)'
            )
            db.executemany(
                f'INSERT INTO {schema}.word_senses VALUES (?, ?, ?, ?, ?)',
                [(row_id, word_id, 'n', slot, definition) for row_id, slot, definition in senses],
            )

        metadata = parity.Table(
            (
                parity.Column('id', 'int'),
                parity.Column('word_id', 'int'),
                parity.Column('pos', 'varchar', 'utf8mb4'),
                parity.Column('sort_order', 'int'),
                parity.Column('en_def', 'text', 'utf8mb4'),
            ),
            ('id',),
        )

        def counts(natural: bool, reverse: bool = False) -> tuple[Any, ...]:
            sql = parity.build_join('word_senses', metadata, natural=natural, reverse=reverse)
            query = sql.counts(compare_values=not reverse)
            return db.execute(query.replace('<=>', 'IS').replace('AS BINARY', 'AS BLOB')).fetchone()

        assert counts(False) == (3, 3, 0)
        assert counts(False, reverse=True) == (3, 3)
        assert counts(True) == (3, 1, 1)
        assert counts(True, reverse=True) == (3, 1)


def test_report_lists_exclusions_and_separates_id_drift(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    metadata = parity.Table(
        (
            parity.Column('id', 'int'),
            parity.Column('updated_at', 'timestamp', default='CURRENT_TIMESTAMP'),
        ),
        ('id',),
    )
    calls = []

    def compare_table(_cursor, table, _metadata, *, natural=False):
        calls.append((table, natural))
        return table != 'words' or natural

    monkeypatch.setattr(parity, 'read_table', lambda *_: metadata)
    monkeypatch.setattr(parity, 'compare_table', compare_table)
    assert not parity.compare(None, 'seed')
    header, summary = capsys.readouterr().out.splitlines()
    assert header.startswith('ETL parity (seed); excluded:')
    assert 'words.updated_at' in header
    assert 'dataset_meta.etl_fingerprint' in header
    assert summary == 'words: surrogate ID drift only'
    assert calls == [(table, False) for table in parity.TABLES] + [
        (table, True) for table in parity.CORPUS_TABLES
    ]
