# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Tests ETL command-line modes without upstream dependencies."""

from __future__ import annotations

import dataclasses
import json
import pathlib
import subprocess
import sys
from unittest import mock

import pytest

from ode_etl import config as etl_config
import run_etl


def test_cli_modes_are_mutually_exclusive() -> None:
    with pytest.raises(SystemExit):
        run_etl.parse_args(['--verify-only', '--migrate-only'])


def test_lock_timeout_must_be_non_negative() -> None:
    with pytest.raises(SystemExit):
        run_etl.parse_args(['--lock-timeout', '-1'])


def test_migrate_only_does_not_import(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text('etl:\n  init_schema: false\n', encoding='utf-8')
    conn = mock.MagicMock()
    monkeypatch.setattr(run_etl.publisher, 'connect_mysql', lambda **_: conn)
    monkeypatch.setattr(run_etl.publisher, 'etl_lock', mock.MagicMock())
    migrate = mock.Mock()
    monkeypatch.setattr(run_etl.publisher, 'apply_pending_migrations', migrate)
    imported = mock.Mock()
    monkeypatch.setattr(run_etl, '_import_corpus', imported)

    assert run_etl.main(['--config', str(config_path), '--migrate-only']) == 0

    assert json.loads(capsys.readouterr().out) == {'migrated': True}
    migrate.assert_called_once()
    imported.assert_not_called()


@pytest.mark.parametrize('verify_only', [False, True])
def test_cli_runs_without_upstream_dependencies(tmp_path: pathlib.Path, verify_only: bool) -> None:
    config_path = tmp_path / 'etl.yaml'
    mode = 'full' if verify_only else 'seed'
    config_path.write_text(
        f'etl:\n  mode: {mode}\n  init_schema: false\n',
        encoding='utf-8',
    )
    args = ['--config', str(config_path)]
    if verify_only:
        args.append('--verify-only')
    scripts_path = pathlib.Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [
            sys.executable,
            '-c',
            """
import sys
from unittest import mock

sys.modules['httpx'] = None
sys.modules['orjson'] = None

import run_etl

publisher = run_etl.publisher
publisher.connect_mysql = mock.Mock()
publisher.etl_lock = mock.MagicMock()
publisher.apply_pending_migrations = mock.Mock()
publisher.publish_corpus = mock.Mock(return_value={'version': 1, 'word_count': 1})
publisher.verify_database = mock.Mock(return_value={'status': 'OK'})
run_etl._unchanged_dataset = mock.Mock(return_value=None)

assert run_etl.main(sys.argv[1:]) == 0
conn = publisher.connect_mysql.return_value
publisher.verify_database.assert_called_once_with(conn)
conn.close.assert_called_once_with()
if '--verify-only' in sys.argv:
    publisher.etl_lock.assert_not_called()
    publisher.publish_corpus.assert_not_called()
else:
    publisher.publish_corpus.assert_called_once()
""",
            *args,
        ],
        cwd=scripts_path,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == (
        {'status': 'OK'} if verify_only else {'dataset_version': 1, 'version': 1, 'word_count': 1}
    )


@pytest.mark.parametrize(('mode', 'limit'), [('incremental', 1), ('full', None)])
def test_upstream_modes_import_full_ecdict(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
    limit: int | None,
) -> None:
    csv_path = tmp_path / 'ecdict.csv'
    csv_path.write_text(
        'word,definition,translation,tag,collins,oxford\n'
        'not a learner headword,test entry,,,,0\n'
        'also unranked,another entry,,,,0\n',
        encoding='utf-8',
    )
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text(
        f'etl:\n  mode: {mode}\n  data_dir: "{tmp_path}"\n'
        + (f'  max_upstream_words: {limit}\n' if limit else ''),
        encoding='utf-8',
    )

    fetch = mock.Mock(
        side_effect=lambda source, data_dir, **_: run_etl.fetcher.FetchResult(
            data_dir / source.filename, 'a' * 64
        )
    )
    publish = mock.Mock(return_value={'version': 1, 'word_count': 1})
    monkeypatch.setattr(run_etl.fetcher, 'fetch_upstream_result', fetch)
    monkeypatch.setattr(run_etl.fetcher, 'iter_manythings_bilingual', lambda *_, **__: iter(()))
    monkeypatch.setattr(run_etl.publisher, 'publish_corpus', publish)
    monkeypatch.setattr(run_etl, '_unchanged_dataset', lambda *_: None)

    run_etl._import_corpus(mock.Mock(), etl_config.load_config(config_path), mode)

    sources = {call.args[0].filename: call.args[0] for call in fetch.call_args_list}
    assert 'ecdict.mini.csv' not in sources
    assert sources['ecdict.csv'].url.endswith(
        '/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv',
    )
    assert sources['ecdict.csv'].sha256 == (
        'd1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc'
    )
    upstream = list(publish.call_args.kwargs['words'])[: -len(run_etl.seed_corpus.SEED_WORDS)]
    assert [word['word'] for word in upstream] == [
        'not a learner headword',
        'also unranked',
    ][:limit]
    assert all(word['cefr'] is None and word['cefr_source'] is None for word in upstream)


@pytest.mark.parametrize('mode_source', ['yaml', 'cli'])
@pytest.mark.parametrize('limit', ['max_upstream_words', 'max_upstream_examples'])
def test_full_mode_rejects_debug_limits(
    tmp_path: pathlib.Path, mode_source: str, limit: str
) -> None:
    config_path = tmp_path / 'etl.yaml'
    yaml_mode = 'full' if mode_source == 'yaml' else 'seed'
    config_path.write_text(f'etl:\n  mode: {yaml_mode}\n  {limit}: 1\n', encoding='utf-8')
    args = ['--config', str(config_path)]
    if mode_source == 'cli':
        args.extend(['--mode', 'full'])
    with pytest.raises(ValueError, match='debug row limits would prune'):
        run_etl.main(args)


@pytest.mark.parametrize('mode_source', ['yaml', 'cli'])
@pytest.mark.parametrize('kind', ['missing', 'directory'])
def test_full_mode_requires_a_regular_kaikki_file(
    tmp_path: pathlib.Path, mode_source: str, kind: str
) -> None:
    config_path = tmp_path / 'etl.yaml'
    kaikki = tmp_path / 'corpus.jsonl'
    if kind == 'directory':
        kaikki.mkdir()
    mode = 'full' if mode_source == 'yaml' else 'seed'
    config_path.write_text(
        f'etl:\n  mode: {mode}\n  kaikki_jsonl_path: "{kaikki}"\n',
        encoding='utf-8',
    )
    args = ['--config', str(config_path)]
    if mode_source == 'cli':
        args.extend(['--mode', 'full'])
    with pytest.raises(ValueError, match='not an existing regular file'):
        run_etl.main(args)


def test_fingerprint_is_deterministic_and_input_sensitive(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text('etl:\n  mode: incremental\n', encoding='utf-8')
    cfg = etl_config.load_config(config_path)
    monkeypatch.setattr(run_etl, '_pipeline_revision', lambda: 'revision-a')

    baseline = run_etl._etl_fingerprint(cfg, 'incremental', 'mode:incremental', {'a': '1'})
    assert baseline == run_etl._etl_fingerprint(cfg, 'incremental', 'mode:incremental', {'a': '1'})
    assert baseline != run_etl._etl_fingerprint(cfg, 'full', 'mode:incremental', {'a': '1'})
    assert baseline != run_etl._etl_fingerprint(cfg, 'incremental', 'bootstrap:seed', {'a': '1'})
    assert baseline != run_etl._etl_fingerprint(cfg, 'incremental', 'mode:incremental', {'a': '2'})
    for field in ('max_upstream_words', 'max_upstream_examples'):
        limited = dataclasses.replace(cfg, etl=dataclasses.replace(cfg.etl, **{field: 1}))
        assert baseline != run_etl._etl_fingerprint(
            limited, 'incremental', 'mode:incremental', {'a': '1'}
        )
    monkeypatch.setattr(run_etl, '_pipeline_revision', lambda: 'revision-b')
    assert baseline != run_etl._etl_fingerprint(cfg, 'incremental', 'mode:incremental', {'a': '1'})


@pytest.mark.parametrize('swap_table_exists', [False, True])
def test_unchanged_input_requires_completed_swap(
    monkeypatch: pytest.MonkeyPatch, swap_table_exists: bool
) -> None:
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    cur.fetchone.return_value = {'exists': 1} if swap_table_exists else None
    fingerprint = 'a' * 64
    monkeypatch.setattr(
        run_etl,
        '_dataset_meta',
        lambda _: {
            'version': 2,
            'etl_fingerprint': fingerprint,
            'word_count': 10,
            'example_count': 5,
            'quote_count': 1,
        },
    )
    result = run_etl._unchanged_dataset(conn, fingerprint)
    assert (result is None) is swap_table_exists
    statement, tables = cur.execute.call_args.args
    assert 'information_schema.TABLES' in statement
    assert tables == run_etl.publisher._SWAP_TABLES


def test_leftover_staging_table_causes_publish(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text('etl:\n  mode: seed\n', encoding='utf-8')
    cfg = etl_config.load_config(config_path)
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value

    def find_staging_table(_statement: str, tables: tuple[str, ...]) -> None:
        cur.fetchone.return_value = {'exists': 1} if 'words_staging' in tables else None

    cur.execute.side_effect = find_staging_table
    fingerprint = 'a' * 64
    monkeypatch.setattr(run_etl, '_etl_fingerprint', lambda *_: fingerprint)
    monkeypatch.setattr(
        run_etl,
        '_dataset_meta',
        lambda _: {
            'version': 2,
            'etl_fingerprint': fingerprint,
            'word_count': 10,
            'example_count': 5,
            'quote_count': 1,
        },
    )
    publish = mock.Mock(return_value={'version': 3})
    monkeypatch.setattr(run_etl.publisher, 'publish_corpus', publish)

    result = run_etl._import_corpus(conn, cfg, 'seed')

    assert result == {'dataset_version': 3, 'version': 3}
    publish.assert_called_once()


def test_force_bypasses_unchanged_fingerprint(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text('etl:\n  mode: seed\n', encoding='utf-8')
    cfg = etl_config.load_config(config_path)
    publish = mock.Mock(return_value={'version': 3})
    monkeypatch.setattr(run_etl.publisher, 'publish_corpus', publish)
    monkeypatch.setattr(
        run_etl,
        '_unchanged_dataset',
        lambda *_: {
            'dataset_version': 2,
            'word_count': 10,
            'example_count': 5,
            'quote_count': 1,
        },
    )

    skipped = run_etl._import_corpus(mock.Mock(), cfg, 'seed')
    forced = run_etl._import_corpus(mock.Mock(), cfg, 'seed', force=True)

    assert skipped['skipped'] is True
    assert skipped['dataset_version'] == 2
    assert forced == {'dataset_version': 3, 'version': 3}
    publish.assert_called_once()


@pytest.mark.parametrize(
    ('target_mode', 'source_tag', 'expected_pending'),
    [
        ('full', 'bootstrap:seed', True),
        ('seed', 'bootstrap:seed', False),
        ('full', 'mode:full', False),
    ],
)
def test_bootstrap_existing_database_pending_state(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
    target_mode: str,
    source_tag: str,
    expected_pending: bool,
) -> None:
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text('etl:\n  mode: seed\n', encoding='utf-8')
    cfg = etl_config.load_config(config_path)
    monkeypatch.setattr(
        run_etl, '_dataset_meta', lambda _: {'version': 4, 'etl_source_ts': source_tag}
    )
    imported = mock.Mock()
    monkeypatch.setattr(run_etl, '_import_corpus', imported)

    result = run_etl._bootstrap(mock.Mock(), cfg, target_mode)

    assert result['bootstrap'] == 'initialized'
    assert result['upstream_pending'] is expected_pending
    imported.assert_not_called()


def test_bootstrap_full_target_with_limits_still_runs_seed_stage(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text(
        'etl:\n  mode: full\n  max_upstream_examples: 1\n  verify_after_import: false\n',
        encoding='utf-8',
    )
    conn = mock.MagicMock()
    monkeypatch.setattr(run_etl.publisher, 'connect_mysql', mock.Mock(return_value=conn))
    monkeypatch.setattr(run_etl.publisher, 'etl_lock', mock.MagicMock())
    monkeypatch.setattr(run_etl.publisher, 'apply_pending_migrations', mock.Mock())
    monkeypatch.setattr(run_etl.publisher, 'apply_schema', mock.Mock())
    publish = mock.Mock(return_value={'version': 1})
    monkeypatch.setattr(run_etl.publisher, 'publish_corpus', publish)
    monkeypatch.setattr(
        run_etl,
        '_dataset_meta',
        mock.Mock(
            side_effect=[
                {'version': 0, 'etl_source_ts': None},
                {'version': 1, 'etl_source_ts': 'bootstrap:seed'},
            ]
        ),
    )

    assert run_etl.main(['--config', str(config_path), '--bootstrap']) == 0
    assert publish.call_args.kwargs['mode'] == 'seed'
    assert publish.call_args.kwargs['source_tag'] == 'bootstrap:seed'
    assert json.loads(capsys.readouterr().out) == {
        'bootstrap': 'seeded',
        'dataset_version': 1,
        'upstream_pending': True,
        'upstream_mode': 'full',
    }


@pytest.mark.parametrize(('mode', 'pending'), [('full', True), ('seed', False)])
def test_bootstrap_seeds_empty_database(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch, mode: str, pending: bool
) -> None:
    config_path = tmp_path / 'etl.yaml'
    config_path.write_text('etl:\n  mode: seed\n', encoding='utf-8')
    cfg = etl_config.load_config(config_path)
    monkeypatch.setattr(
        run_etl,
        '_dataset_meta',
        mock.Mock(
            side_effect=[
                {'version': 0, 'etl_source_ts': None},
                {'version': 1, 'etl_source_ts': 'bootstrap:seed'},
            ]
        ),
    )
    imported = mock.Mock(return_value={'version': 1})
    monkeypatch.setattr(run_etl, '_import_corpus', imported)

    result = run_etl._bootstrap(mock.Mock(), cfg, mode)

    assert result == {
        'bootstrap': 'seeded',
        'dataset_version': 1,
        'upstream_pending': pending,
        'upstream_mode': mode,
    }
    imported.assert_called_once_with(mock.ANY, cfg, 'seed', force=True, source_tag='bootstrap:seed')
