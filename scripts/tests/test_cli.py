# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Tests ETL command-line modes without upstream dependencies."""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys
from unittest import mock

import pytest

from ode_etl import config as etl_config
import run_etl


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
publisher.publish_corpus = mock.Mock(return_value={'word_count': 1})
publisher.verify_database = mock.Mock(return_value={'status': 'OK'})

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
    assert json.loads(result.stdout) == ({'status': 'OK'} if verify_only else {'word_count': 1})


@pytest.mark.parametrize(('mode', 'limit'), [('incremental', None), ('full', 1)])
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

    fetch = mock.Mock(side_effect=lambda source, data_dir, **_: data_dir / source.filename)
    publish = mock.Mock(return_value={'word_count': 1})
    monkeypatch.setattr(run_etl.fetcher, 'fetch_upstream', fetch)
    monkeypatch.setattr(run_etl.fetcher, 'iter_manythings_bilingual', lambda *_, **__: iter(()))
    monkeypatch.setattr(run_etl.publisher, 'publish_corpus', publish)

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
