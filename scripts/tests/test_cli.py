# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Tests ETL command-line modes without upstream dependencies."""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys

import pytest


@pytest.mark.parametrize('verify_only', [False, True])
def test_cli_runs_without_upstream_dependencies(
    tmp_path: pathlib.Path, verify_only: bool
) -> None:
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
    assert json.loads(result.stdout) == (
        {'status': 'OK'} if verify_only else {'word_count': 1}
    )
