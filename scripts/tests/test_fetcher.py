# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Tests corpus cache integrity without a network connection."""

from __future__ import annotations

import hashlib
import json
import pathlib
from unittest import mock
import zipfile

import httpx
import pytest

from ode_etl import fetcher

_CONTENT = b'word,definition\nsample,test data\n'
_SHA256 = hashlib.sha256(_CONTENT).hexdigest()
_URL = 'https://example.org/corpus.csv'


def _mock_http(handler):
    client = httpx.Client
    return mock.patch.object(
        httpx,
        'Client',
        side_effect=lambda **kw: client(
            transport=httpx.MockTransport(handler),
            **kw,
        ),
    )


def test_valid_immutable_cache_skips_http(
    tmp_path: pathlib.Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    source = fetcher.UpstreamSource('corpus.csv', _URL, _SHA256)
    dest = tmp_path / source.filename
    dest.write_bytes(_CONTENT)

    with mock.patch.object(httpx, 'Client') as client, caplog.at_level('INFO'):
        assert fetcher.fetch_upstream(source, tmp_path) == dest

    client.assert_not_called()
    assert f'sha256={_SHA256} size={len(_CONTENT)} bytes' in caplog.text


def test_fetch_result_exposes_cached_digest(tmp_path: pathlib.Path) -> None:
    source = fetcher.UpstreamSource('corpus.csv', _URL, _SHA256)
    dest = tmp_path / source.filename
    dest.write_bytes(_CONTENT)

    assert fetcher.fetch_upstream_result(source, tmp_path) == fetcher.FetchResult(dest, _SHA256)


@pytest.mark.parametrize('rolling', [False, True])
def test_digest_mismatch_keeps_prior_cache_and_removes_partial(
    tmp_path: pathlib.Path,
    caplog: pytest.LogCaptureFixture,
    rolling: bool,
) -> None:
    source = fetcher.UpstreamSource('corpus.csv', _URL, None if rolling else _SHA256)
    dest = tmp_path / source.filename
    dest.write_bytes(b'previous cache')
    meta_path = tmp_path / 'corpus.csv.etag.json'
    metadata = json.dumps({'url': _URL, 'etag': '"old"'})
    meta_path.write_text(metadata, encoding='utf-8')

    def handler(request: httpx.Request) -> httpx.Response:
        assert 'if-none-match' not in request.headers
        return httpx.Response(200, content=b'different')

    with (
        _mock_http(handler),
        caplog.at_level('INFO'),
        pytest.raises(ValueError, match=f'SHA-256 mismatch.*expected {_SHA256}'),
    ):
        fetcher.fetch_upstream(source, tmp_path, rolling_sha256=_SHA256 if rolling else None)

    assert dest.read_bytes() == b'previous cache'
    assert meta_path.read_text(encoding='utf-8') == metadata
    assert set(tmp_path.iterdir()) == {dest, meta_path}
    assert f'sha256={hashlib.sha256(b"different").hexdigest()} size=9 bytes' in caplog.text


@pytest.mark.parametrize('rolling', [False, True])
def test_fetch_replaces_stale_cache_with_verified_content(
    tmp_path: pathlib.Path,
    rolling: bool,
) -> None:
    source = fetcher.UpstreamSource('corpus.csv', _URL, None if rolling else _SHA256)
    dest = tmp_path / source.filename
    dest.write_bytes(b'stale')
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if request.headers.get('if-none-match') == '"current"':
            return httpx.Response(304)
        return httpx.Response(200, content=_CONTENT, headers={'ETag': '"current"'})

    options = {'rolling_sha256': _SHA256} if rolling else {}
    with _mock_http(handler):
        assert fetcher.fetch_upstream(source, tmp_path, **options) == dest
        assert dest.read_bytes() == _CONTENT
        assert fetcher.fetch_upstream(source, tmp_path, **options) == dest

    assert len(calls) == (2 if rolling else 1)


def test_interrupted_download_removes_partial(tmp_path: pathlib.Path) -> None:
    source = fetcher.UpstreamSource('corpus.csv', _URL, _SHA256)

    class BrokenStream(httpx.SyncByteStream):
        def __iter__(self):
            yield b'x' * 131072
            raise httpx.ReadError('interrupted')

    with (
        _mock_http(lambda _: httpx.Response(200, stream=BrokenStream())),
        pytest.raises(httpx.ReadError, match='interrupted'),
    ):
        fetcher.fetch_upstream(source, tmp_path)

    assert not list(tmp_path.iterdir())


def test_ecdict_attributes_inferred_and_unknown_levels(tmp_path: pathlib.Path) -> None:
    corpus = tmp_path / 'ecdict.csv'
    corpus.write_text(
        'word,definition,tag,bnc\n'
        'arcane,understood by few,gre,25000\n'
        'ranked,based on rank,,1400\n'
        'unranked,without a rank,,0\n',
        encoding='utf-8',
    )
    assert {
        row['word']: (row['cefr'], row['cefr_source'])
        for row in fetcher.iter_ecdict_csv(corpus, {'arcane': ('C1', 'octanove')})
    } == {
        'arcane': ('C1', 'octanove'),
        'ranked': ('B1', 'inferred'),
        'unranked': (None, None),
    }


def test_ecdict_preserves_headword_length_at_the_parser_limit(tmp_path: pathlib.Path) -> None:
    corpus = tmp_path / 'ecdict.csv'
    longest = 'x' * 96
    corpus.write_text(
        f'word,definition\n{longest},valid definition\n{longest}x,too long\n',
        encoding='utf-8',
    )

    assert [(row['word'], row['word_len']) for row in fetcher.iter_ecdict_csv(corpus, {})] == [
        (longest, 96)
    ]


def test_manythings_zip_reads_only_the_first_corpus_member(tmp_path: pathlib.Path) -> None:
    path = tmp_path / 'cmn-eng.zip'
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr('_ABOUT.txt', 'Read me')
    assert list(fetcher.iter_manythings_bilingual(path)) == []

    with zipfile.ZipFile(path, 'a') as archive:
        archive.writestr('first.txt', 'These are the first examples.\t这是第一组例句。')
        archive.writestr('second.txt', 'These are the second examples.\t这是第二组例句。')
    records = list(fetcher.iter_manythings_bilingual(path))
    assert [record['en'] for record in records] == ['These are the first examples.']
    assert records[0]['attribution'] == 'Tatoeba / ManyThings.org Bilingual Corpus · CC BY 2.0 FR'
