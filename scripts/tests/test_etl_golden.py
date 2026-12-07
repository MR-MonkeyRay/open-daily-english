# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Exercise the offline oracle path and detect stale generated fixtures."""

import gzip
from pathlib import Path
from zipfile import ZipFile

import pytest

from tools import gen_etl_golden


def test_offline_goldens_match_oracle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    testdata = gen_etl_golden.TESTDATA
    (tmp_path / 'upstream').symlink_to(testdata / 'upstream', target_is_directory=True)
    monkeypatch.setattr(gen_etl_golden, 'TESTDATA', tmp_path)
    gen_etl_golden.main([])
    assert {p.name for p in (tmp_path / 'golden').iterdir()} == {
        'normalize.json',
        'parsers.json',
        'config.json',
    }
    for generated in (tmp_path / 'golden').iterdir():
        assert generated.read_bytes() == (testdata / 'golden' / generated.name).read_bytes()


def test_archive_fixtures_match_their_uncompressed_sources() -> None:
    upstream = gen_etl_golden.TESTDATA / 'upstream'
    assert (
        gzip.decompress((upstream / 'kaikki.jsonl.gz').read_bytes())
        == (upstream / 'kaikki.jsonl').read_bytes()
    )
    with ZipFile(upstream / 'cmn-eng.zip') as archive:
        assert archive.namelist() == ['_ABOUT.txt', 'cmn.txt', 'second.txt']
        assert archive.read('cmn.txt') == (upstream / 'cmn-eng.txt').read_bytes()


def test_db_flag_refuses_to_generate_without_test_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv('TEST_MYSQL_PORT', raising=False)
    monkeypatch.setattr(gen_etl_golden, 'TESTDATA', tmp_path)
    with pytest.raises(SystemExit) as exc:
        gen_etl_golden.main(['--with-db'])
    assert exc.value.code == 2
    assert 'TEST_MYSQL_PORT is required' in capsys.readouterr().err
    assert not (tmp_path / 'golden').exists()
