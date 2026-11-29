# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Unit and live-MySQL integration tests for `ode_etl`."""

from __future__ import annotations

import contextlib
import os
import pathlib

import pytest

from ode_etl import config as etl_config
from ode_etl import normalizer
from ode_etl import publisher
from ode_etl import seed_corpus


def test_strip_word_and_nfkc_normalization() -> None:
    """Verifies alphanumeric stripword and HTML/whitespace normalization."""
    assert normalizer.strip_word('Co-operate!') == 'cooperate'
    assert normalizer.strip_word('AI-2026') == 'ai2026'
    assert normalizer.normalize_text('<b>Hello</b>\\n  world ') == 'Hello\nworld'


def test_split_bilingual_senses_and_pos_mask() -> None:
    """Verifies multiline POS splitting and bitmask packing."""
    senses = normalizer.split_bilingual_senses(
        'n. an act of traveling\\nv. travel somewhere',
        'n. 旅程；行程\\nvi. 旅行\\n[网络] 旅途',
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



def test_yaml_config_load_and_unknown_key_rejection(tmp_path: pathlib.Path) -> None:
    """Verifies configs/etl.yaml loading and strict unknown-key rejection."""
    repo_cfg_path = (
        pathlib.Path(__file__).resolve().parent.parent.parent / 'configs' / 'etl.yaml'
    )
    cfg = etl_config.load_config(repo_cfg_path)
    deploy_example = repo_cfg_path.parent.parent / 'deployments' / 'configs' / 'etl.example.yaml'
    deploy_cfg = etl_config.load_config(deploy_example)
    assert cfg == deploy_cfg
    assert cfg.database.port == 3306
    assert cfg.database.user == 'ode_etl_rw'
    assert cfg.etl.mode == 'seed'

    bad_cfg = tmp_path / 'bad.yaml'
    bad_cfg.write_text('database:\n  unknown_opt: 123\n', encoding='utf-8')
    with pytest.raises(etl_config.ConfigError):
        etl_config.load_config(bad_cfg)


@pytest.mark.skipif(
    not os.environ.get('TEST_MYSQL_PORT'),
    reason='Live MySQL test port not set',
)
def test_idempotent_mysql_publish_and_least_privilege() -> None:
    """Verifies idempotent upserts, atomic RENAME, and least-privilege grants."""
    port = int(os.environ['TEST_MYSQL_PORT'])
    host = os.environ.get('TEST_MYSQL_HOST', '127.0.0.1')
    db = os.environ.get('TEST_MYSQL_DB', 'open_daily_english')
    rw_user = os.environ.get('TEST_MYSQL_RW_USER', 'ode_etl_rw')
    rw_pass = os.environ.get('TEST_MYSQL_RW_PASS', 'etl_pass_test')
    ro_user = os.environ.get('TEST_MYSQL_RO_USER', 'ode_api_ro')
    ro_pass = os.environ.get('TEST_MYSQL_RO_PASS', 'api_pass_test')

    schema_path = pathlib.Path(__file__).resolve().parent.parent / 'schema.sql'
    with contextlib.closing(
        publisher.connect_mysql(host, port, rw_user, rw_pass, db)
    ) as conn:
        publisher.apply_schema(conn, schema_path)
        publisher.upsert_words_and_senses(conn, seed_corpus.SEED_WORDS)
        publisher.upsert_examples_and_align(conn, seed_corpus.SEED_EXAMPLES, {})
        publisher.upsert_quotes(conn, seed_corpus.SEED_QUOTES)
        res1 = publisher.atomic_publish_buckets_and_bump_version(
            conn,
            source_tag='pytest-run-1',
        )
        ver1 = res1['version']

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

        publisher.upsert_words_and_senses(conn, seed_corpus.SEED_WORDS)
        publisher.upsert_examples_and_align(conn, seed_corpus.SEED_EXAMPLES, {})
        publisher.upsert_quotes(conn, seed_corpus.SEED_QUOTES)
        res2 = publisher.atomic_publish_buckets_and_bump_version(
            conn,
            source_tag='pytest-run-2',
        )
        assert res2['version'] == ver1 + 1
        assert res2['word_count'] == res1['word_count']
        assert res2['example_count'] == res1['example_count']
        assert res2['quote_count'] == res1['quote_count']

        with conn.cursor() as cur:
            cur.execute(
                'SELECT word_id FROM daily_editions '
                "WHERE edition_date = '2026-11-28'"
            )
            preserved = cur.fetchone()
            assert preserved is not None and preserved['word_id'] == w_id
