# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Offline checks for the opt-in live-DB golden scenarios."""

from __future__ import annotations

import pathlib
from unittest import mock
import zipfile

import pytest

from ode_etl import config as etl_config
from ode_etl import fetcher
from tools import _etl_golden_db as golden_db

_UPSTREAM = (
    pathlib.Path(__file__).resolve().parents[2] / 'internal' / 'etl' / 'testdata' / 'upstream'
)


def test_database_settings_requires_and_validates_port(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name in (
        'TEST_MYSQL_PORT',
        'TEST_MYSQL_HOST',
        'TEST_MYSQL_DB',
        'TEST_MYSQL_RW_USER',
        'TEST_MYSQL_RW_PASS',
    ):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(ValueError, match='TEST_MYSQL_PORT is required'):
        golden_db.database_settings()

    monkeypatch.setenv('TEST_MYSQL_PORT', 'not-a-port')
    with pytest.raises(ValueError, match='must be an integer'):
        golden_db.database_settings()
    monkeypatch.setenv('TEST_MYSQL_PORT', '65536')
    with pytest.raises(ValueError, match='between 1 and 65535'):
        golden_db.database_settings()

    monkeypatch.setenv('TEST_MYSQL_PORT', '3307')
    with pytest.raises(ValueError, match='TEST_MYSQL_DB is required'):
        golden_db.database_settings()


def test_database_settings_matches_live_test_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('TEST_MYSQL_PORT', '3307')
    monkeypatch.setenv('TEST_MYSQL_DB', 'ode_etl_golden_test')
    for name in ('TEST_MYSQL_HOST', 'TEST_MYSQL_RW_USER', 'TEST_MYSQL_RW_PASS'):
        monkeypatch.delenv(name, raising=False)
    assert golden_db.database_settings() == etl_config.DatabaseSettings(
        host='127.0.0.1',
        port=3307,
        name='ode_etl_golden_test',
        user='ode_etl_rw',
        password='etl_pass_test',
    )


def test_s5_fixture_changes_stable_example_and_adds_word(tmp_path: pathlib.Path) -> None:
    modified = golden_db._make_s5_upstream(_UPSTREAM, tmp_path / 'modified')
    modified_text = (modified / 'cmn-eng.txt').read_bytes()
    assert golden_db._S5_ENGLISH.encode() in modified_text
    assert golden_db._S5_TRANSLATION.encode() in modified_text
    with zipfile.ZipFile(modified / 'cmn-eng.zip') as archive:
        modified_zip_text = archive.read('cmn.txt')
        assert golden_db._S5_ENGLISH.encode() in modified_zip_text
        assert golden_db._S5_TRANSLATION.encode() in modified_zip_text
        with zipfile.ZipFile(_UPSTREAM / 'cmn-eng.zip') as original_archive:
            assert archive.read('second.txt') == original_archive.read('second.txt')
    cefr_map = fetcher.load_cefr_map(modified / 'cefrj.csv', modified / 'octanove_c1c2.csv')
    assert golden_db._S5_WORD in {
        record['word'] for record in fetcher.iter_ecdict_csv(modified / 'ecdict.csv', cefr_map)
    }

    original_example = next(fetcher.iter_manythings_bilingual(_UPSTREAM / 'cmn-eng.zip'))
    modified_example = next(fetcher.iter_manythings_bilingual(modified / 'cmn-eng.zip'))
    assert modified_example['source_key'] == original_example['source_key']
    assert modified_example['en'] == golden_db._S5_ENGLISH
    assert modified_example['zh'] == golden_db._S5_TRANSLATION


def test_database_dump_normalizes_exchange_json() -> None:
    responses = [
        [{'id': 4, 'word': 'alpha', 'exchange_json': '{"s": "alphas"}'}],
        [],
        [],
        [],
        [],
        [],
        [
            {
                'version': 2,
                'word_count': 1,
                'example_count': 0,
                'quote_count': 1,
                'etl_source_ts': 'mode:full',
            }
        ],
    ]
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value
    cursor.fetchall.side_effect = responses

    document = golden_db._dump_database(conn)

    assert document['words'][0]['exchange_json'] == {'s': 'alphas'}
    assert document['dataset_meta']['version'] == 2
    assert cursor.execute.call_count == len(golden_db._DUMP_QUERIES)


def test_scenario_sequence_resets_and_keeps_s3_inputs_unmodified(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[tuple[object, ...]] = []
    monkeypatch.setattr(golden_db, '_reset_database', lambda conn: events.append(('reset',)))
    monkeypatch.setattr(
        golden_db,
        '_publish_seed',
        lambda conn, scenario: events.append(('publish-seed', scenario)),
    )
    monkeypatch.setattr(
        golden_db,
        '_publish_fixtures',
        lambda conn, upstream, **kwargs: events.append(
            (
                'publish-fixtures',
                kwargs['scenario'],
                kwargs['mode'],
                kwargs.get('drop_fixture_word', False),
            )
        ),
    )
    monkeypatch.setattr(
        golden_db, '_insert_fixture_edition', lambda conn: events.append(('edition',))
    )
    monkeypatch.setattr(golden_db, '_dump_database', lambda conn: {})
    monkeypatch.setattr(
        golden_db, 'write_json', lambda path, value: events.append(('write', path.name))
    )
    monkeypatch.setattr(
        golden_db,
        '_make_s5_upstream',
        lambda upstream, destination: destination / 'modified-upstream',
    )

    golden_db._generate_scenarios(object(), tmp_path / 'upstream', tmp_path / 'golden')

    assert events.count(('reset',)) == 5
    assert ('publish-fixtures', 'S3', 'full', False) in events
    assert ('publish-fixtures', 'S4', 'full', True) in events
    assert [event for event in events if event[0] == 'write'] == [
        ('write', 'db_S1.json'),
        ('write', 'db_S2.json'),
        ('write', 'db_S3.json'),
        ('write', 'db_S4.json'),
        ('write', 'db_S5.json'),
    ]
