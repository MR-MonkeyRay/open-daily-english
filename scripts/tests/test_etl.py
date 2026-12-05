# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Comprehensive unit and live-MySQL integration tests for `ode_etl`."""

from __future__ import annotations

import contextlib
import gzip
import io
import json
import os
import pathlib
import re
from unittest import mock
import zipfile

import httpx
import pytest

from ode_etl import config as etl_config
from ode_etl import fetcher
from ode_etl import normalizer
from ode_etl import publisher
from ode_etl import seed_corpus
import run_etl


_SCHEMA_PATH = pathlib.Path(run_etl.__file__).resolve().with_name('schema.sql')
_DATABASE_TARGET_STATEMENT = re.compile(
    r'(?:^|;)\s*(?:CREATE\s+(?:DATABASE|SCHEMA)|USE)\b',
    re.IGNORECASE | re.MULTILINE,
)


def test_strip_word_and_nfkc_normalization() -> None:
    """Verifies alphanumeric stripword and HTML/whitespace normalization."""
    assert normalizer.strip_word('Co-operate!') == 'cooperate'
    assert normalizer.strip_word('AI-2026') == 'ai2026'
    assert normalizer.normalize_text('<b>Hello</b>\n  world ') == 'Hello\nworld'


def test_split_bilingual_senses_and_pos_mask() -> None:
    """Verifies multiline POS splitting and bitmask packing."""
    senses = normalizer.split_bilingual_senses(
        'n. an act of traveling\nv. travel somewhere',
        'n. 旅程；行程\nvi. 旅行\n[网络] 旅途',
        source='ecdict',
    )
    assert len(senses) == 2
    assert senses[0][0] == 'n' and '旅程' in (senses[0][1] or '')
    assert senses[1][0] == 'v' and 'travel somewhere' in (senses[1][2] or '')
    assert normalizer.compute_pos_mask(s[0] for s in senses) == (1 | 2)


def test_exchange_and_lemmatization() -> None:
    """Verifies morphological exchange parsing and sentence lemmatization."""
    exchange = normalizer.parse_ecdict_exchange('p:went/d:gone/i:going/3:goes')
    assert exchange == {'p': 'went', 'd': 'gone', 'i': 'going', '3': 'goes'}
    tokens = normalizer.tokenize_and_lemmatize(
        'Independent researchers scrutinized the serendipities.',
        {'went': 'go'},
    )
    assert 'scrutinize' in tokens
    assert 'serendipity' in tokens


def test_cefr_inference_and_sentence_scoring() -> None:
    """Verifies CEFR inference and pedagogical sentence length scoring."""
    tags = normalizer.normalize_tags('gk cet4', 'NGSL')
    assert normalizer.infer_cefr_level('A2', 1680, 1820, 4, tags) == 'A2'
    assert normalizer.infer_cefr_level(None, 22000, 25000, 1, 'gre') == 'C2'
    wc, score = normalizer.score_example_sentence(
        'Sustainable habits grow from small daily actions.',
        '可持续的习惯源于微小的日常行动。',
    )
    assert wc == 7 and score >= 90
    _, short_score = normalizer.score_example_sentence('Hi!', '你好！')
    assert short_score == 0


def test_yaml_config_validation_branches(tmp_path: pathlib.Path) -> None:
    """Verifies deployments/configs/etl.example.yaml and all validation errors."""
    deploy_example = (
        pathlib.Path(__file__).resolve().parent.parent.parent
        / 'deployments'
        / 'configs'
        / 'etl.example.yaml'
    )
    assert ': null' not in deploy_example.read_text(encoding='utf-8')
    cfg = etl_config.load_config(deploy_example)
    assert cfg.database.port == 3306
    assert cfg.database.user == 'ode_etl_rw'
    assert cfg.etl.mode == 'seed'
    assert cfg.etl.max_upstream_words is None
    assert cfg.etl.kaikki_jsonl_path is None
    assert etl_config.default_config_path().exists()

    with pytest.raises(etl_config.ConfigError):
        etl_config.load_config(tmp_path / 'missing.yaml')

    invalid_cases = [
        '- list_root\n',
        'unknown_section: {}\n',
        'database:\n  unknown_opt: 123\n',
        'database:\n  port: 99999\n',
        'database:\n  host: ""\n',
        'etl:\n  mode: "invalid_mode"\n',
        'etl:\n  max_upstream_words: null\n',
        'database: null\n',
    ]
    for idx, content in enumerate(invalid_cases):
        bad_file = tmp_path / f'bad_{idx}.yaml'
        bad_file.write_text(content, encoding='utf-8')
        with pytest.raises(etl_config.ConfigError):
            etl_config.load_config(bad_file)


def test_fetcher_streaming_parsers_and_etag_cache(
    tmp_path: pathlib.Path,
) -> None:
    """Verifies ECDICT CSV, Kaikki JSONL.gz, ManyThings ZIP, lemma/CEFR maps, and ETag 304."""
    # 1. Lemma & CEFR maps
    lemma_file = tmp_path / 'lemma.en.txt'
    lemma_file.write_text('; comment\nbuild/12 -> built, building\n', encoding='utf-8')
    lemmas = fetcher.load_lemma_lookup(lemma_file)
    assert lemmas == {'built': 'build', 'building': 'build'}

    cefr_csv = tmp_path / 'cefr.csv'
    cefr_csv.write_text('headword,CEFR\nresilience,C1\nresilience,B2\n', encoding='utf-8')
    cefr_map = fetcher.load_cefr_map(cefr_csv)
    assert cefr_map['resilience'] == 'B2'

    # 2. ECDICT CSV streaming parser
    ecdict_csv = tmp_path / 'ecdict.csv'
    ecdict_csv.write_text(
        'word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange\n'
        'resilience,rɪˈzɪljəns,n. ability to recover,n. 韧性,,3,1,ielts,4200,3800,s:resiliences\n',
        encoding='utf-8',
    )
    ec_items = list(fetcher.iter_ecdict_csv(ecdict_csv, cefr_map=cefr_map))
    assert len(ec_items) == 1
    assert ec_items[0]['cefr'] == 'B2'
    assert ec_items[0]['oxford_3000'] == 1
    assert ec_items[0]['ipa_uk'] == '/rɪˈzɪljəns/'

    # 3. Kaikki Wiktionary .jsonl.gz parser
    kaikki_gz = tmp_path / 'kaikki.jsonl.gz'
    records = [
        {'lang_code': 'fr', 'word': 'bonjour', 'senses': [{'glosses': ['hello']}]},
        {
            'lang_code': 'en',
            'word': 'ephemeral',
            'pos': 'adj',
            'sounds': [
                {'ipa': '/ɪˈfɛm.ə.ɹəl/', 'tags': ['Received-Pronunciation']},
                {'ipa': '/əˈfɛm.ɚ.əl/', 'tags': ['General-American']},
            ],
            'translations': [{'code': 'cmn', 'word': '短暂的'}],
            'senses': [{'glosses': ['lasting for a very short time']}],
        },
    ]
    with gzip.open(kaikki_gz, 'wb') as gz:
        for rec in records:
            gz.write((json.dumps(rec) + '\n').encode('utf-8'))
    kk_items = list(fetcher.iter_kaikki_jsonl(kaikki_gz))
    assert len(kk_items) == 1
    assert kk_items[0]['word'] == 'ephemeral'
    assert kk_items[0]['ipa_uk'] == '/ɪˈfɛm.ə.ɹəl/'
    assert kk_items[0]['ipa_us'] == '/əˈfɛm.ɚ.əl/'
    assert kk_items[0]['senses'][0][1] == '短暂的'

    # 4. ManyThings cmn-eng.zip parser with attribution preservation
    mt_zip = tmp_path / 'cmn-eng.zip'
    with zipfile.ZipFile(mt_zip, 'w') as zf:
        zf.writestr('_about.txt', 'License header')
        zf.writestr(
            'cmn.txt',
            'Small daily steps build lasting fluency.\t每天的一小步造就持久的流利度。\tCC-BY 2.0 (France) Attribution: tatoeba.org #123\n'
            'Small daily steps build lasting fluency.\t重复句子会被自动去重。\tCC-BY 2.0\n'
            'Hi!\t太短被过滤。\tCC-BY 2.0\n',
        )
    mt_items = list(fetcher.iter_manythings_bilingual(mt_zip))
    assert len(mt_items) == 1
    assert 'tatoeba.org #123' in mt_items[0]['attribution']
    assert mt_items[0]['license'] == 'CC-BY-2.0-FR'

    # 5. ETag conditional HTTP fetch (200 download -> 304 cache hit)
    calls: list[dict[str, str]] = []

    def handler_fn(request: httpx.Request) -> httpx.Response:
        calls.append(dict(request.headers))
        if request.headers.get('if-none-match') == '"v1-etag"':
            return httpx.Response(304)
        return httpx.Response(
            200,
            headers={'ETag': '"v1-etag"', 'Last-Modified': 'Sun, 29 Nov 2026 00:00:00 GMT'},
            content=b'cached-corpus-payload',
        )

    transport = httpx.MockTransport(handler_fn)
    real_client = httpx.Client
    dest_file = tmp_path / 'dl' / 'sample.csv'
    with mock.patch(
        'httpx.Client',
        side_effect=lambda **kw: real_client(transport=transport, **kw),
    ):
        p1 = fetcher.fetch_with_etag('https://example.org/sample.csv', dest_file)
        assert p1.read_bytes() == b'cached-corpus-payload'
        p2 = fetcher.fetch_with_etag('https://example.org/sample.csv', dest_file)
        assert p2.read_bytes() == b'cached-corpus-payload'
    assert len(calls) == 2
    assert calls[1].get('if-none-match') == '"v1-etag"'

    # 6. Default User-Agent identifies this project and never impersonates crawlers.
    assert calls[0].get('user-agent') == fetcher.DEFAULT_USER_AGENT
    assert fetcher.DEFAULT_USER_AGENT.startswith('OpenDailyEnglish-ETL')
    assert 'google' not in fetcher.DEFAULT_USER_AGENT.lower()


def test_schema_sql_does_not_create_or_select_database() -> None:
    """Keeps the shipped SQL relative to the client's selected database."""
    sql = _SCHEMA_PATH.read_text(encoding='utf-8')
    assert not _DATABASE_TARGET_STATEMENT.search(sql)


def test_apply_schema_does_not_create_or_select_database() -> None:
    """Checks the statements sent to the already-connected database."""
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value

    publisher.apply_schema(conn, _SCHEMA_PATH)

    statements = [call.args[0] for call in cursor.execute.call_args_list]
    assert any(stmt.upper().startswith('CREATE TABLE ') for stmt in statements)
    for stmt in statements:
        assert not _DATABASE_TARGET_STATEMENT.search(stmt), stmt


def test_verify_database_rejects_broken_invariants() -> None:
    """Verifies publisher.verify_database raises VerificationError on bad state."""
    fake_conn = mock.MagicMock()
    cursor = fake_conn.cursor.return_value.__enter__.return_value

    # Missing dataset_meta row
    cursor.fetchone.return_value = None
    with pytest.raises(publisher.VerificationError):
        publisher.verify_database(fake_conn)

    # Sequence gap in word_random_buckets
    cursor.fetchone.side_effect = [
        {'version': 1, 'word_count': 10, 'example_count': 5, 'quote_count': 3},
        {'bad': 0},
        {'bad': 0},
    ]
    cursor.fetchall.return_value = [
        {'bucket_key': 'all', 'cnt': 2, 'min_seq': 1, 'max_seq': 3},
        {'bucket_key': 'daily', 'cnt': 1, 'min_seq': 1, 'max_seq': 1},
        {'bucket_key': 'pos:n', 'cnt': 1, 'min_seq': 1, 'max_seq': 1},
    ]
    with pytest.raises(publisher.VerificationError, match='sequence gaps'):
        publisher.verify_database(fake_conn)


@pytest.mark.skipif(
    not os.environ.get('TEST_MYSQL_PORT'),
    reason='Live MySQL test port not set',
)
def test_idempotent_mysql_publish_cli_and_least_privilege(
    tmp_path: pathlib.Path,
) -> None:
    """Verifies run_etl.py CLI (--mode seed & --verify-only) and DB grants."""
    port = int(os.environ['TEST_MYSQL_PORT'])
    host = os.environ.get('TEST_MYSQL_HOST', '127.0.0.1')
    db = os.environ.get('TEST_MYSQL_DB', 'open_daily_english')
    rw_user = os.environ.get('TEST_MYSQL_RW_USER', 'ode_etl_rw')
    rw_pass = os.environ.get('TEST_MYSQL_RW_PASS', 'etl_pass_test')
    ro_user = os.environ.get('TEST_MYSQL_RO_USER', 'ode_api_ro')
    ro_pass = os.environ.get('TEST_MYSQL_RO_PASS', 'api_pass_test')

    cfg_file = tmp_path / 'etl.yaml'
    cfg_file.write_text(
        f'database:\n'
        f'  host: "{host}"\n'
        f'  port: {port}\n'
        f'  name: "{db}"\n'
        f'  user: "{rw_user}"\n'
        f'  password: "{rw_pass}"\n'
        f'etl:\n'
        f'  mode: "seed"\n'
        f'  data_dir: "{tmp_path / "cache"}"\n'
        f'  init_schema: true\n'
        f'  verify_after_import: true\n',
        encoding='utf-8',
    )

    assert run_etl.main(['--config', str(cfg_file)]) == 0
    assert run_etl.main(['--config', str(cfg_file), '--verify-only']) == 0

    with contextlib.closing(
        publisher.connect_mysql(host, port, ro_user, ro_pass, db)
    ) as ro_conn:
        with ro_conn.cursor() as cur:
            cur.execute('SELECT id FROM words LIMIT 1')
            w_id = cur.fetchone()['id']
            cur.execute('SELECT id FROM daily_quotes LIMIT 1')
            q_id = cur.fetchone()['id']
            cur.execute(
                'INSERT IGNORE INTO daily_editions '
                '(edition_date, word_id, quote_id, server_tz) '
                "VALUES ('2026-11-28', %s, %s, 'Asia/Shanghai')",
                (w_id, q_id),
            )
        ro_conn.commit()

        with pytest.raises(Exception):
            with ro_conn.cursor() as cur:
                cur.execute('DELETE FROM words WHERE id = %s', (w_id,))
