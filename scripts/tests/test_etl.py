# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Comprehensive unit and live-MySQL integration tests for `ode_etl`."""

from __future__ import annotations

import contextlib
import gzip
import json
import os
import pathlib
import re
import sqlite3
from unittest import mock
import zipfile

import httpx
from pymysql import connections
from pymysql import err
import pytest

from ode_etl import config as etl_config
from ode_etl import fetcher
from ode_etl import normalizer
from ode_etl import publisher
from ode_etl import seed_corpus
import run_etl

_SCHEMA_PATH = pathlib.Path(run_etl.__file__).resolve().with_name('schema.sql')
_HEADWORD_MIGRATION_PATH = _SCHEMA_PATH.parent / 'migrations' / '001_case_sensitive_headwords.sql'
_CEFR_MIGRATION_PATH = _SCHEMA_PATH.parent / 'migrations' / '004_add_cefr_source.sql'
_SYNSET_MIGRATION_PATH = _SCHEMA_PATH.parent / 'migrations' / '005_drop_sense_synset_id.sql'
# Editions the live database test writes; it removes them first so it can run again.
_LIVE_TEST_EDITION_DATES = ('2026-11-27', '2026-11-28')
_DATABASE_TARGET_STATEMENT = re.compile(
    r'(?:^|;)\s*(?:CREATE\s+(?:DATABASE|SCHEMA)|USE)\b',
    re.IGNORECASE | re.MULTILINE,
)
_CASE_DISTINCT_WORDS = [
    {'word': 'Polish', 'senses': [('adj', '波兰的', 'of Poland', 'curated')]},
    {'word': 'polish', 'senses': [('v', '擦亮', 'make shiny', 'curated')]},
]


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


@pytest.mark.parametrize(
    ('line', 'pos', 'gloss'),
    [
        ('vt. & vi. 改变', 'v', '改变'),
        ('vt.& vi. 打败', 'v', '打败'),
        ('n. & v. 计划', 'n', '计划'),
        ('vt. & vi. & n. 移动', 'v', '移动'),
        ('vt & vi. 移动', 'v', '移动'),
        ('vt/vi. 走', 'v', '走'),
        ('n. 鱼 & 薯条', 'n', '鱼 & 薯条'),
    ],
)
def test_split_bilingual_senses_compound_pos_labels(line: str, pos: str, gloss: str) -> None:
    """Verifies that dotted compound POS labels never leak into the gloss."""
    assert normalizer.split_bilingual_senses(None, line) == [(pos, gloss, None, 'ecdict')]


def test_canonicalize_compound_pos_uses_first_label() -> None:
    assert normalizer.canonicalize_pos('vt. & vi.') == 'v'
    assert normalizer.canonicalize_pos('adj. / adv.') == 'adj'


@pytest.mark.parametrize(
    ('label', 'pos'),
    [
        ('ad.', 'adv'),
        ('aux.', 'v'),
        ('vbl.', 'v'),
        ('imp. & p. p.', 'v'),
        ('exclam.', 'interj'),
        ('intj', 'interj'),
        ('st.', 'phrase'),
        ('abbr.', 'n'),
    ],
)
def test_canonicalize_pos_maps_dictionary_labels(label: str, pos: str) -> None:
    assert normalizer.canonicalize_pos(label) == pos


def test_split_bilingual_senses_keeps_unknown_leading_words() -> None:
    """Verifies that only known POS labels are stripped from a gloss."""
    assert normalizer.split_bilingual_senses(
        'imp. & p. p. of Abase\nesp. one of certain birds',
        'e.g. 例如',
    ) == [
        ('n', 'e.g. 例如', 'esp. one of certain birds', 'ecdict'),
        ('v', None, 'p. of Abase', 'ecdict'),
    ]


def test_split_bilingual_senses_keeps_annotation_only_glosses() -> None:
    assert normalizer.split_bilingual_senses(None, '[网络] 旅途') == [
        ('n', '[网络] 旅途', None, 'ecdict'),
    ]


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


def test_suffix_guesses_only_apply_without_headword_or_lemma() -> None:
    tokens = normalizer.tokenize_and_lemmatize(
        'News evening during series cats went running.',
        {'went': 'go', 'running': 'run'},
        {'news', 'evening', 'during', 'series', 'cat', 'go', 'run'},
    )
    assert tokens == {
        'news',
        'evening',
        'during',
        'series',
        'cats',
        'cat',
        'went',
        'go',
        'running',
        'run',
    }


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
    assert normalizer.score_example_sentence('Word ' * 17 + 'word.', '示例') == (18, 98)
    assert normalizer.score_example_sentence('Word ' * 31 + 'word.', '示例') == (32, 63)
    assert normalizer.score_example_sentence('Word ' * 32 + 'word.', '示例') == (33, 0)


def test_yaml_config_validation_branches(tmp_path: pathlib.Path) -> None:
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
    octanove_csv = tmp_path / 'octanove.csv'
    octanove_csv.write_text(
        'headword,CEFR\nresilience,C1\nchallenging,C1\nobscure/arcane,C2\n',
        encoding='utf-8',
    )
    cefr_map = fetcher.load_cefr_map(cefr_csv, octanove_csv)
    assert cefr_map == {
        'resilience': ('B2', 'cefrj'),
        'challenging': ('C1', 'octanove'),
        'obscure': ('C2', 'octanove'),
        'arcane': ('C2', 'octanove'),
    }

    # 2. ECDICT CSV streaming parser
    ecdict_csv = tmp_path / 'ecdict.csv'
    ecdict_csv.write_text(
        'word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange\n'
        'resilience,rɪˈzɪljəns,n. ability to recover,n. 韧性,,3,1,ielts,4200,3800,s:resiliences\n',
        encoding='utf-8',
    )
    ec_items = list(fetcher.iter_ecdict_csv(ecdict_csv, cefr_map=cefr_map))
    assert len(ec_items) == 1
    assert (ec_items[0]['cefr'], ec_items[0]['cefr_source']) == ('B2', 'cefrj')
    assert ec_items[0]['oxford_3000'] == 1
    assert ec_items[0]['ipa_uk'] == '/rɪˈzɪljəns/'
    assert ec_items[0]['ipa_us'] is None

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
            'senses': [
                {'glosses': ['lasting for a very short time']},
                {'glosses': ['transient']},
                {'glosses': ['short-lived']},
                {'glosses': ['fleeting']},
            ],
        },
    ]
    with gzip.open(kaikki_gz, 'wb') as gz:
        for rec in records:
            gz.write((json.dumps(rec) + '\n').encode('utf-8'))
    kk_items = list(fetcher.iter_kaikki_jsonl(kaikki_gz))
    assert len(kk_items) == 1
    assert kk_items[0]['word'] == 'ephemeral'
    assert kk_items[0]['word_len'] == len('ephemeral')
    assert kk_items[0]['ipa_uk'] == '/ɪˈfɛm.ə.ɹəl/'
    assert kk_items[0]['ipa_us'] == '/əˈfɛm.ɚ.əl/'
    assert (kk_items[0]['cefr'], kk_items[0]['cefr_source']) == (None, None)
    assert kk_items[0]['senses'][0][1] == '短暂的'
    assert kk_items[0]['senses'][0][2] == 'lasting for a very short time; transient; short-lived'

    # 4. ManyThings cmn-eng.zip parser with attribution preservation
    mt_zip = tmp_path / 'cmn-eng.zip'
    with zipfile.ZipFile(mt_zip, 'w') as zf:
        zf.writestr('_about.txt', 'License header')
        zf.writestr(
            'cmn.txt',
            'Small daily steps build lasting fluency.\t每天的一小步造就持久的流利度。\t'
            'CC-BY 2.0 (France) Attribution: tatoeba.org #123\n'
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
        source = fetcher.UpstreamSource(dest_file.name, 'https://example.org/sample.csv')
        p1 = fetcher.fetch_upstream(source, dest_file.parent)
        assert p1.read_bytes() == b'cached-corpus-payload'
        p2 = fetcher.fetch_upstream(source, dest_file.parent)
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


def test_schema_and_migration_declare_binary_headword_collation() -> None:
    """Keeps new and migrated databases on the same headword definition."""
    column = (
        'word VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin '
        "NOT NULL COMMENT 'Canonical headword (case-preserved)'"
    )
    schema_sql = ' '.join(_SCHEMA_PATH.read_text(encoding='utf-8').split())
    assert re.search(
        r'CREATE TABLE IF NOT EXISTS words \([^;]*\b' + re.escape(column + ','),
        schema_sql,
    )
    migration_sql = _HEADWORD_MIGRATION_PATH.read_text(encoding='utf-8')
    assert not _DATABASE_TARGET_STATEMENT.search(migration_sql)
    assert f'ALTER TABLE words MODIFY COLUMN {column};' in ' '.join(migration_sql.split())


def test_apply_schema_does_not_create_or_select_database() -> None:
    """Checks the statements sent to the already-connected database."""
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value

    publisher.apply_schema(conn, _SCHEMA_PATH)

    statements = [call.args[0] for call in cursor.execute.call_args_list]
    assert any(stmt.upper().startswith('CREATE TABLE ') for stmt in statements)
    for stmt in statements:
        assert not _DATABASE_TARGET_STATEMENT.search(stmt), stmt


@pytest.mark.parametrize(
    ('collation', 'init_schema', 'verify_only', 'migration_expected', 'blocked'),
    [
        (None, True, False, False, False),
        (None, False, False, False, False),
        ('utf8mb4_bin', True, False, False, False),
        ('utf8mb4_bin', False, False, False, False),
        ('utf8mb4_unicode_ci', True, False, True, False),
        ('utf8mb4_unicode_ci', False, False, False, True),
        ('utf8mb4_unicode_ci', True, True, False, False),
    ],
)
def test_etl_headword_collation_preflight(
    collation: str | None,
    init_schema: bool,
    verify_only: bool,
    migration_expected: bool,
    blocked: bool,
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Exercises the write guard and read-only CLI mode on the selected DB."""
    cfg_path = tmp_path / 'etl.yaml'
    cfg_path.write_text(
        f'etl:\n  init_schema: {str(init_schema).lower()}\n',
        encoding='utf-8',
    )
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value
    pending = {'collation_name': collation} if collation and collation != 'utf8mb4_bin' else None
    cursor.fetchone.side_effect = [{'acquired': 1}, pending, None, None, None, None, None]
    monkeypatch.setattr(publisher, 'connect_mysql', lambda **_: conn)
    publish = mock.Mock(return_value={'version': 1})
    monkeypatch.setattr(publisher, 'publish_corpus', publish)
    monkeypatch.setattr(run_etl, '_unchanged_dataset', lambda *_: None)
    verify_database = mock.Mock(return_value={})
    monkeypatch.setattr(publisher, 'verify_database', verify_database)
    args = ['--config', str(cfg_path)]
    if verify_only:
        args.append('--verify-only')

    with caplog.at_level('INFO'):
        if blocked:
            migration_ref = f'scripts/migrations/{_HEADWORD_MIGRATION_PATH.name}'
            with pytest.raises(RuntimeError, match=re.escape(migration_ref)):
                run_etl.main(args)
        else:
            assert run_etl.main(args) == 0

    statements = [call.args[0] for call in cursor.execute.call_args_list]
    if verify_only:
        assert not statements
        verify_database.assert_called_once_with(conn)
    else:
        assert 'GET_LOCK' in statements[0]
        assert 'FROM information_schema.COLUMNS' in statements[2]
        assert 'TABLE_SCHEMA = DATABASE()' in statements[2]
        assert 'RELEASE_LOCK' in statements[-1]
    if blocked or verify_only:
        publish.assert_not_called()
    else:
        publish.assert_called_once()
    alter_statements = [sql for sql in statements if sql.startswith('ALTER TABLE words')]
    if migration_expected:
        assert len(alter_statements) == 1
        assert alter_statements[0] in _HEADWORD_MIGRATION_PATH.read_text(encoding='utf-8')
        assert _HEADWORD_MIGRATION_PATH.name in caplog.text
    else:
        assert not alter_statements
    if blocked:
        assert len(statements) == 4
        conn.commit.assert_not_called()


@pytest.mark.parametrize(
    ('buckets', 'columns', 'init_schema', 'expected'),
    [
        (True, True, True, ['002', '003']),
        (True, True, False, ['002']),
        (False, True, False, ['003']),
        (False, False, True, []),
        (False, False, False, []),
    ],
)
def test_legacy_sampling_migrations(
    buckets: bool,
    columns: bool,
    init_schema: bool,
    expected: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value
    cursor.fetchone.side_effect = [
        None,
        {'TABLE_NAME': 'word_random_buckets'} if buckets else None,
        {'COLUMN_NAME': 'rand_key'} if columns else None,
        None,
        None,
        None,
    ]
    apply = mock.Mock()
    monkeypatch.setattr(publisher, 'apply_schema', apply)
    if expected and not init_schema:
        with pytest.raises(RuntimeError, match=f'scripts/migrations/{expected[0]}_'):
            publisher.apply_pending_migrations(conn, _SCHEMA_PATH.parent, init_schema=False)
        apply.assert_not_called()
        conn.commit.assert_not_called()
    else:
        publisher.apply_pending_migrations(conn, _SCHEMA_PATH.parent, init_schema=init_schema)
        assert [call.args[1].name[:3] for call in apply.call_args_list] == expected


@pytest.mark.parametrize('init_schema', [True, False])
@pytest.mark.parametrize('cefr_pending', [True, False])
@pytest.mark.parametrize('synset_pending', [True, False])
def test_cefr_source_and_synset_migration_preflight(
    init_schema: bool,
    cefr_pending: bool,
    synset_pending: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    cur.fetchone.side_effect = [
        None,
        None,
        None,
        {'TABLE_NAME': 'words'} if cefr_pending else None,
        {'COLUMN_NAME': 'synset_id'} if synset_pending else None,
        None,
    ]
    expected = []
    if cefr_pending:
        expected.append(_CEFR_MIGRATION_PATH)
    if synset_pending:
        expected.append(_SYNSET_MIGRATION_PATH)
    apply = mock.Mock()
    monkeypatch.setattr(publisher, 'apply_schema', apply)
    if expected and not init_schema:
        migration_ref = f'scripts/migrations/{expected[0].name}'
        with pytest.raises(RuntimeError, match=re.escape(migration_ref)):
            publisher.apply_pending_migrations(conn, _SCHEMA_PATH.parent, init_schema=False)
        apply.assert_not_called()
    else:
        publisher.apply_pending_migrations(conn, _SCHEMA_PATH.parent, init_schema=init_schema)
        assert apply.call_args_list == [mock.call(conn, path) for path in expected]

    probes = [call.args[0] for call in cur.execute.call_args_list]
    assert "TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'words'" in probes[3]
    assert "COLUMN_NAME = 'cefr_source'" in probes[3]
    if init_schema or not cefr_pending:
        assert 'FROM information_schema.COLUMNS' in probes[4]
        assert 'TABLE_SCHEMA = DATABASE()' in probes[4]
        assert "TABLE_NAME = 'word_senses' AND COLUMN_NAME = 'synset_id'" in probes[4]
    if init_schema or (not cefr_pending and not synset_pending):
        assert "TABLE_NAME = 'dataset_meta' AND COLUMN_NAME = 'etl_fingerprint'" in probes[5]


def test_etl_lock_held_fails_before_any_write(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg_path = tmp_path / 'etl.yaml'
    cfg_path.write_text('etl:\n  init_schema: true\n', encoding='utf-8')
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    cur.fetchone.return_value = {'acquired': 0}
    monkeypatch.setattr(publisher, 'connect_mysql', lambda **_: conn)

    assert run_etl.main(['--config', str(cfg_path), '--lock-timeout', '7']) == 75

    cur.execute.assert_called_once_with(
        "SELECT GET_LOCK(CONCAT('ode_etl:', DATABASE()), %s) AS acquired", (7,)
    )
    cur.executemany.assert_not_called()
    conn.commit.assert_not_called()
    conn.close.assert_called_once()


@pytest.mark.parametrize('interrupt', [False, True])
def test_failed_import_cleans_staging_without_swapping_or_versioning(interrupt: bool) -> None:
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    cur.fetchone.side_effect = [
        {'acquired': 1},
        {'n': 0},
        *[{'Create Table': 'AUTO_INCREMENT=19'}] * 4,
    ]
    if interrupt:
        words = mock.MagicMock()
        words.__iter__.side_effect = KeyboardInterrupt
        expected_error = pytest.raises(KeyboardInterrupt)
    else:
        words = [{'word': ' '}]
        expected_error = pytest.raises(ValueError, match='Headword must not be empty')

    with expected_error, publisher.etl_lock(conn):
        publisher.publish_corpus(
            conn,
            mode='seed',
            words=words,
            examples=(),
            quotes=(),
            lemma_lookup={},
        )

    statements = [call.args[0] for call in cur.execute.call_args_list]
    assert 'ALTER TABLE words_staging AUTO_INCREMENT = 19' in statements
    assert not any('RENAME TABLE' in sql or 'dataset_meta' in sql for sql in statements)
    assert statements[-2] == (
        'DROP TABLE IF EXISTS words_staging, word_senses_staging, examples_staging, '
        'word_example_map_staging, daily_quotes_staging'
    )
    assert 'RELEASE_LOCK' in statements[-1]
    conn.rollback.assert_called_once()


def test_atomic_publish_renames_all_tables_before_repair_and_version() -> None:
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    cur.fetchone.side_effect = [{'n': 7}, {'n': 8}, {'n': 9}, {'version': 3}]

    assert publisher._atomic_publish(conn, 'mode:seed') == {
        'version': 3,
        'word_count': 7,
        'example_count': 8,
        'quote_count': 9,
    }

    statements = [call.args[0].strip() for call in cur.execute.call_args_list]
    tables = ('words', 'word_senses', 'examples', 'word_example_map', 'daily_quotes')
    assert [sql for sql in statements if sql.startswith('RENAME TABLE ')] == [
        'RENAME TABLE ' + ', '.join(f'{t} TO {t}_old, {t}_staging TO {t}' for t in tables)
    ]
    assert statements[0].startswith('RENAME TABLE ')
    assert [sql.split()[2] for sql in statements[1:4]] == [
        'word_senses',
        'words',
        'daily_quotes',
    ]
    assert all('daily_editions' in sql for sql in statements[1:4])
    assert statements[-3].startswith('INSERT INTO dataset_meta')
    assert statements[-1] == 'DROP TABLE ' + ', '.join(f'{t}_old' for t in tables)
    assert conn.mock_calls.index(mock.call.commit()) < conn.mock_calls.index(
        mock.call.cursor().__enter__().execute(statements[-1])
    )


def test_missing_id_batches_scan_sparse_ids_without_loading_all_deletions() -> None:
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value
    cur = cursor.__enter__.return_value
    cur.fetchall.side_effect = [
        [{'id': 2}, {'id': 100}],
        [{'id': 150}, {'id': 801}],
        [{'id': 900}],
    ]

    batches = publisher._missing_id_batches(conn, 'words_staging', 'id', {100, 900}, 2)
    assert next(batches) == [2]
    cursor.__exit__.assert_called_once()
    assert cur.fetchall.call_count == 1  # The caller can delete this batch now.
    assert list(batches) == [[150, 801]]
    assert [call.args for call in cur.execute.call_args_list] == [
        ('SELECT id FROM words_staging WHERE id > %s ORDER BY id LIMIT %s', (after, 2))
        for after in (0, 100, 801)
    ]


def test_full_prune_preserves_edition_references(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    monkeypatch.setattr(
        publisher,
        '_missing_id_batches',
        mock.Mock(side_effect=[[[1]], [[2]], [[3]]]),
    )
    cur.execute.return_value = 0
    publisher.prune_full_corpus(conn, publisher._STAGING, {5}, {'sample'}, {'hash'})

    deletes = [call.args for call in cur.execute.call_args_list]
    assert deletes[:3] == [
        (
            'DELETE FROM words_staging WHERE id IN (%s) AND NOT EXISTS '
            '(SELECT 1 FROM daily_editions d WHERE d.word_id = words_staging.id)',
            [1],
        ),
        ('DELETE FROM examples_staging WHERE id IN (%s)', [2]),
        (
            'DELETE FROM daily_quotes_staging WHERE id IN (%s) AND NOT EXISTS '
            '(SELECT 1 FROM daily_editions d WHERE d.quote_id = daily_quotes_staging.id)',
            [3],
        ),
    ]
    assert 'LEFT JOIN words_staging' in deletes[3][0]
    assert 'LEFT JOIN examples_staging' in deletes[4][0]


@pytest.mark.parametrize(('words', 'quotes'), [(set(), {'hash'}), ({5}, set())])
def test_full_prune_rejects_empty_words_or_quotes(
    words: set[int],
    quotes: set[str],
) -> None:
    conn = mock.MagicMock()
    with pytest.raises(ValueError, match='at least one word and one quote'):
        publisher.prune_full_corpus(conn, publisher._STAGING, words, set(), quotes)
    conn.cursor.assert_not_called()


def test_full_prune_cannot_remove_all_senses(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    cur.execute.side_effect = [1, 0]
    cur.fetchone.return_value = None
    monkeypatch.setattr(publisher, '_missing_id_batches', mock.Mock(return_value=[]))

    with pytest.raises(ValueError, match='cannot empty word_senses_staging'):
        publisher.prune_full_corpus(conn, publisher._STAGING, {5}, set(), {'hash'})

    conn.commit.assert_not_called()


def test_upsert_attaches_senses_to_trimmed_case_distinct_headwords() -> None:
    """Resolves both spellings in a single batch without mutating input."""
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value
    cursor.fetchall.return_value = [
        {'word': 'polish', 'id': 41},
        {'word': 'Polish', 'id': 42},
    ]
    records = [
        {**_CASE_DISTINCT_WORDS[0], 'word': ' Polish '},
        _CASE_DISTINCT_WORDS[1],
    ]

    written: set[int] = set()
    assert publisher.upsert_words_and_senses(conn, records, written=written) == 2
    assert written == {41, 42}

    word_call, sense_call = cursor.executemany.call_args_list
    assert [params[:3] for params in word_call.args[1]] == [
        ('Polish', 'polish', 6),
        ('polish', 'polish', 6),
    ]
    assert 'INSERT INTO words_staging' in word_call.args[0]
    assert 'INSERT INTO word_senses_staging' in sense_call.args[0]
    assert 'synset_id' not in sense_call.args[0]
    assert sense_call.args[0].count('%s') == 6
    assert cursor.execute.call_args.args[1] == ['Polish', 'polish']
    assert sense_call.args[1] == [
        (42, 'adj', '波兰的', 'of Poland', 'curated', 0),
        (41, 'v', '擦亮', 'make shiny', 'curated', 0),
    ]
    assert records[0]['word'] == ' Polish '
    conn.commit.assert_called_once()


def test_word_upsert_carries_cefr_and_source_together() -> None:
    conn = mock.MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    curated = seed_corpus.SEED_WORDS[0]
    cur.fetchall.return_value = [{'word': curated['word'], 'id': 42}]
    records = [
        {'word': curated['word'], 'cefr': 'A2', 'cefr_source': 'cefrj'},
        curated,
        {'word': curated['word'], 'cefr': None, 'cefr_source': None},
    ]

    assert publisher.upsert_words_and_senses(conn, records) == 3
    sql, params = cur.executemany.call_args_list[0].args
    assert 'ipa_us, cefr, cefr_source, ngsl_tier' in sql
    assert [row[5:7] for row in params] == [
        ('A2', 'cefrj'),
        (curated['cefr'], 'curated'),
        (None, None),
    ]


def test_upsert_rolls_back_when_headword_id_is_missing() -> None:
    """Rejects an incomplete ID lookup instead of losing a spelling's senses."""
    conn = mock.MagicMock()
    cursor = conn.cursor.return_value.__enter__.return_value
    cursor.fetchall.return_value = [{'word': 'Polish', 'id': 42}]

    with pytest.raises(RuntimeError, match="'polish'"):
        publisher.upsert_words_and_senses(conn, _CASE_DISTINCT_WORDS)

    cursor.executemany.assert_called_once()
    conn.rollback.assert_called_once()
    conn.commit.assert_not_called()


def test_upsert_rejects_whitespace_only_headwords() -> None:
    """Rejects an empty trimmed spelling before inserting the batch."""
    conn = mock.MagicMock()

    with pytest.raises(ValueError, match='Headword must not be empty'):
        publisher.upsert_words_and_senses(conn, [{'word': ' \t '}])

    conn.cursor.assert_not_called()


@pytest.mark.parametrize('reverse', [False, True])
def test_example_alignment_prefers_lowercase_then_unique_variant(
    reverse: bool,
) -> None:
    """Keeps exact lowercase and unique variants, skipping ambiguous tokens."""
    conn = mock.MagicMock()
    stream_cursor = mock.MagicMock()
    cursor = mock.MagicMock()
    conn.cursor.side_effect = [stream_cursor, cursor]
    words = ['Polish', 'POLISH', 'polish', 'English', 'May', 'MAY']
    rows = [
        {'word': word, 'id': idx, 'exchange_json': None} for idx, word in enumerate(words, start=1)
    ]
    stream_cursor.__enter__.return_value.__iter__.return_value = rows[::-1] if reverse else rows
    cur = cursor.__enter__.return_value
    cur.fetchall.return_value = [{'source_key': 'sample', 'id': 21}]
    example = {
        'source_key': 'sample',
        'en': 'English speakers may polish silver.',
        'zh': '讲英语的人可能会擦亮银器。',
        'source': 'curated_cc0',
        'attribution': 'Open Daily English',
        'license': 'CC0-1.0',
    }

    assert publisher.upsert_examples_and_align(conn, [example], {}) == (1, 2)
    stream_cursor.__enter__.return_value.execute.assert_called_once_with(
        'SELECT id, word, exchange_json FROM words_staging ORDER BY id'
    )

    assert {
        (word_id, example_id) for word_id, example_id, _ in cur.executemany.call_args.args[1]
    } == {(3, 21), (4, 21)}


def test_example_alignment_refreshes_links_with_headwords_and_exchange() -> None:
    conn = mock.MagicMock()
    stream = conn.cursor.return_value.__enter__.return_value
    words = [
        'News',
        'new',
        'evening',
        'even',
        'during',
        'dur',
        'dure',
        'series',
        'sery',
        'cat',
        'go',
        'run',
        'runn',
        'runne',
    ]
    ids = {word: index for index, word in enumerate(words, start=1)}
    stream.__iter__.return_value = [
        {'word': word, 'id': wid, 'exchange_json': '{"i":"running"}' if word == 'run' else None}
        for word, wid in ids.items()
    ]
    stream.fetchall.return_value = [{'source_key': 'sample', 'id': 21}]
    example = {
        **seed_corpus.SEED_EXAMPLES[0],
        'source_key': 'sample',
        'en': 'The news that evening: during the series, cats went running.',
    }
    lemmas = {'went': 'go', 'running': 'runn'}
    assert publisher.upsert_examples_and_align(conn, [example], lemmas) == (1, 7)
    assert lemmas == {'went': 'go', 'running': 'runn'}
    assert stream.execute.call_args == mock.call(
        'DELETE FROM word_example_map_staging WHERE example_id IN (%s)',
        [21],
    )
    assert {
        (word_id, example_id) for word_id, example_id, _ in stream.executemany.call_args.args[1]
    } == {(ids[word], 21) for word in ('News', 'evening', 'during', 'series', 'cat', 'go', 'run')}


def test_example_alignment_exchange_conflict_prefers_highest_word_id() -> None:
    # Use real SQL ordering: insert out of ID order and make alphabetical order
    # disagree with ID order too. The final row overrides even the upstream lemma.
    with contextlib.closing(sqlite3.connect(':memory:')) as db:
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE words_staging (id INTEGER, word TEXT, exchange_json TEXT)')
        db.executemany(
            'INSERT INTO words_staging VALUES (?, ?, ?)',
            [
                (30, 'amble', '{"i":"roaming"}'),
                (10, 'wander', '{"i":"roaming"}'),
                (20, 'travel', None),
            ],
        )
        conn = mock.MagicMock()
        stream_cursor = mock.MagicMock()
        scan = stream_cursor.__enter__.return_value
        scan.__iter__.side_effect = lambda: iter(db.execute(*scan.execute.call_args.args))
        cursor = mock.MagicMock()
        cursor.__enter__.return_value.fetchall.return_value = [{'source_key': 'sample', 'id': 21}]
        conn.cursor.side_effect = [stream_cursor, cursor]
        example = {
            **seed_corpus.SEED_EXAMPLES[0],
            'source_key': 'sample',
            'en': 'They went roaming through the nearby hills.',
        }

        assert publisher.upsert_examples_and_align(conn, [example], {'roaming': 'travel'}) == (1, 1)
        assert cursor.__enter__.return_value.executemany.call_args.args[1] == [(30, 21, 98)]


def test_daily_eligibility_requires_learner_relevance_and_bilingual_sense() -> None:
    seed = seed_corpus.SEED_WORDS[0]
    words = [
        # ID, CEFR, source, Oxford, Collins, tags
        (1, 'B1', 'inferred', 0, 0, None),  # Like Tom: an example alone is insufficient.
        (2, 'B1', 'inferred', 0, 1, None),  # No example; inferred CEFR cannot qualify.
        (3, 'B1', None, 1, 0, None),  # Legacy level without provenance cannot qualify.
        (4, 'B1', 'cefrj', 0, 0, None),
        (5, 'C1', 'octanove', 0, 0, None),
        (6, 'B2', 'curated', 0, 0, None),
        (7, None, None, 1, 0, None),  # Oxford and example.
        (8, None, None, 0, 3, None),  # Collins supplies both signals.
        (9, None, None, 0, 0, 'business,ky'),  # Exam tag and example.
        (10, None, None, 0, 0, 'business,notgre,ngsl'),  # No standalone exam tag.
        (11, None, None, 0, 0, ''),  # Empty tags do not count.
        (12, None, None, 1, 5, 'cet4'),  # English and Chinese in separate senses.
        (13, 'B2', 'inferred', 0, 1, None),  # An example can still qualify.
        (14, 'A2', 'cefrj', 0, 0, None),  # Learner relevance alone is insufficient.
        (15, seed['cefr'], seed['cefr_source'], seed['oxford_3000'], seed['collins'], seed['tags']),
    ]
    conn = mock.MagicMock()
    publisher.recompute_daily_eligibility(conn, publisher._STAGING)
    args = conn.cursor.return_value.__enter__.return_value.execute.call_args.args
    sql = args[0].replace('UPDATE words_staging w', 'UPDATE words_staging AS w')
    sql = sql.replace('SET w.is_daily_eligible', 'SET is_daily_eligible').replace('%s', '?')

    with contextlib.closing(sqlite3.connect(':memory:')) as db:
        db.create_function(
            'regexp',
            2,
            lambda pattern, value: bool(re.search(pattern, value)) if value is not None else None,
        )
        db.executescript("""
            CREATE TABLE words_staging (
                id, cefr, cefr_source, oxford_3000, collins, tag_csv, is_daily_eligible
            );
            CREATE TABLE word_senses_staging (word_id, zh_def, en_def);
            CREATE TABLE word_example_map_staging (word_id);
        """)
        db.executemany('INSERT INTO words_staging VALUES (?, ?, ?, ?, ?, ?, 1)', words)
        db.executemany(
            'INSERT INTO word_senses_staging VALUES (?, ?, ?)',
            [(ident, '中文', 'English') for ident in range(1, 15) if ident != 12]
            + [(12, '中文', None), (12, None, 'English')]
            + [(15, zh, en) for _, zh, en, _ in seed['senses']],
        )
        db.executemany(
            'INSERT INTO word_example_map_staging VALUES (?)',
            [(ident,) for ident in (1, 7, 9, 10, 11, 12, 13)],
        )
        db.execute(sql, *(args[1:]))
        assert {
            row[0]
            for row in db.execute(
                'SELECT id FROM words_staging WHERE is_daily_eligible = 1',
            )
        } == {4, 5, 6, 7, 8, 9, 13, 15}
    conn.commit.assert_called_once()


@pytest.mark.parametrize(
    ('responses', 'message'),
    [
        ([None], 'dataset_meta'),
        ([{'version': 1}, {'bad': 1}], 'attribution/license'),
        ([{'version': 1}, None, None, {'n': 0}], 'words is empty'),
        ([{'version': 1}, None, None, {'n': 2}, {'n': 0}, {'n': 0}], 'daily_quotes is empty'),
        ([{'version': 1}, None, None, *[{'n': 2}] * 3, None], 'no daily-eligible word'),
        (
            [{'version': 1}, None, None, *[{'n': 2}] * 3, {}, {'edition_date': '2026-11-28'}],
            'missing word or quote',
        ),
        (
            [{'version': 1}, None, None, *[{'n': 2}] * 3, {}, None, {'name': 'words_staging'}],
            'leftover corpus swap table',
        ),
    ],
)
def test_verify_database_rejects_broken_invariants(
    responses: list[dict[str, object] | None],
    message: str,
) -> None:
    conn = mock.MagicMock()
    conn.cursor.return_value.__enter__.return_value.fetchone.side_effect = responses
    with pytest.raises(publisher.VerificationError, match=message):
        publisher.verify_database(conn)


@pytest.mark.skipif(
    not os.environ.get('TEST_MYSQL_PORT'),
    reason='Live MySQL test port not set',
)
def test_idempotent_mysql_publish_cli_and_least_privilege(
    tmp_path: pathlib.Path,
    capsys: pytest.CaptureFixture[str],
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

    args = ['--config', str(cfg_file)]
    legacy_quote = {**seed_corpus.SEED_QUOTES[0], 'en': 'Legacy edition quote.'}
    late_quote = {**legacy_quote, 'en': 'Last-minute edition quote.'}
    retired_quote = {**legacy_quote, 'en': 'Retired corpus quote.'}
    retired_example = {
        **seed_corpus.SEED_EXAMPLES[0],
        'source_key': 'test:retired-example',
        'en': 'Please polish the clean silverware.',
    }
    seed_ipa = seed_corpus.SEED_WORDS[0]
    duplicate_without_us = {
        'word': seed_ipa['word'],
        'ipa_uk': '/test/',
        'ipa_us': None,
    }
    late_word = {
        'word': 'lateword',
        'senses': [('n', '临时词', 'word used by a late edition', 'curated')],
    }
    with (
        contextlib.closing(publisher.connect_mysql(host, port, rw_user, rw_pass, db)) as rw_conn,
        contextlib.closing(publisher.connect_mysql(host, port, ro_user, ro_pass, db)) as ro_conn,
    ):
        # Re-create the old schema shape and the recovery tables from an interrupted swap.
        with rw_conn.cursor() as cur:
            # Drop this test's own editions from an earlier run; they would keep
            # the words and quotes it expects a full import to prune.
            cur.execute(
                'DELETE FROM daily_editions WHERE edition_date IN (%s, %s)',
                _LIVE_TEST_EDITION_DATES,
            )
            cur.execute('ALTER TABLE dataset_meta DROP COLUMN etl_fingerprint')
            cur.execute('ALTER TABLE words DROP COLUMN cefr_source')
            cur.execute('ALTER TABLE word_senses ADD COLUMN synset_id VARCHAR(32) AFTER en_def')
            for table in ('words', 'word_senses', 'daily_quotes'):
                cur.execute(f'CREATE TABLE {table}_old LIKE {table}')
            cur.execute(
                'CREATE TABLE word_random_buckets (bucket_key VARCHAR(32), seq_no INT, word_id INT)'
            )
            cur.execute(
                'ALTER TABLE words ADD COLUMN rand_key DOUBLE NOT NULL DEFAULT 0, '
                'ADD COLUMN bnc_rank INT UNSIGNED NOT NULL DEFAULT 0, '
                'ADD COLUMN frq_rank INT UNSIGNED NOT NULL DEFAULT 0, '
                'ADD INDEX idx_cefr_rand (cefr, rand_key)'
            )
        rw_conn.commit()

        def dataset_meta() -> dict[str, object]:
            with rw_conn.cursor() as cur:
                cur.execute('SELECT * FROM dataset_meta WHERE id = 1')
                meta = cur.fetchone()
            rw_conn.commit()
            assert meta is not None
            return meta

        before_migrate = dataset_meta()
        assert run_etl.main([*args, '--migrate-only']) == 0
        assert json.loads(capsys.readouterr().out) == {'migrated': True}
        after_migrate = dataset_meta()
        assert after_migrate == {**before_migrate, 'etl_fingerprint': None}
        columns = list(before_migrate)
        columns.insert(columns.index('etl_source_ts') + 1, 'etl_fingerprint')
        assert list(after_migrate) == columns

        publish_corpus = publisher.publish_corpus

        def check_migrated_schema(conn: connections.Connection, **kwargs) -> dict[str, int]:
            # Observe the actual CLI migration before staging writes any data.
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT cefr, cefr_source FROM words WHERE word = %s',
                    (seed_ipa['word'],),
                )
                assert cur.fetchone() == {'cefr': seed_ipa['cefr'], 'cefr_source': None}
                cur.execute('SELECT cefr_source FROM words_old LIMIT 1')
                cur.execute(
                    'SELECT COLUMN_NAME FROM information_schema.COLUMNS '
                    'WHERE TABLE_SCHEMA = DATABASE() '
                    "AND TABLE_NAME IN ('word_senses', 'word_senses_old') "
                    "AND COLUMN_NAME = 'synset_id'"
                )
                assert cur.fetchone() is None
            # Standalone migrations are safe to rerun with the restricted account.
            publisher.apply_schema(conn, _CEFR_MIGRATION_PATH)
            publisher.apply_schema(conn, _SYNSET_MIGRATION_PATH)
            return publish_corpus(conn, **kwargs)

        with (
            mock.patch.object(
                publisher,
                'publish_corpus',
                side_effect=check_migrated_schema,
            ),
            mock.patch.multiple(
                seed_corpus,
                SEED_WORDS=[
                    {**seed_ipa, 'cefr': 'A1', 'cefr_source': 'cefrj'},
                    *seed_corpus.SEED_WORDS,
                    *_CASE_DISTINCT_WORDS,
                    late_word,
                    duplicate_without_us,
                ],
                SEED_EXAMPLES=[*seed_corpus.SEED_EXAMPLES, retired_example],
                SEED_QUOTES=[
                    *seed_corpus.SEED_QUOTES,
                    legacy_quote,
                    late_quote,
                    retired_quote,
                ],
            ),
        ):
            assert run_etl.main(args) == 0

        def word_ids() -> dict[str, int]:
            with ro_conn.cursor() as cur:
                cur.execute('SELECT word, id FROM words')
                ids = {row['word']: row['id'] for row in cur.fetchall()}
            ro_conn.commit()
            return ids

        with ro_conn.cursor() as cur:
            cur.execute(
                'SELECT ipa_uk, ipa_us, cefr, cefr_source FROM words WHERE word = %s',
                (seed_ipa['word'],),
            )
            assert cur.fetchone() == {
                'ipa_uk': '/test/',
                'ipa_us': seed_ipa['ipa_us'],
                'cefr': seed_ipa['cefr'],
                'cefr_source': 'curated',
            }
            cur.execute('SELECT cefr, cefr_source FROM words WHERE word = %s', (late_word['word'],))
            assert cur.fetchone() == {'cefr': None, 'cefr_source': None}
        ro_conn.commit()

        original_ids = word_ids()
        assert original_ids['Polish'] != original_ids['polish']
        publisher.apply_schema(rw_conn, _SYNSET_MIGRATION_PATH)
        assert run_etl.main(args) == 0
        assert word_ids() == original_ids
        capsys.readouterr()
        # Backdate the marker so an unintended rewrite is visible even on a
        # server with second-precision timestamps.
        with rw_conn.cursor() as cur:
            cur.execute("UPDATE dataset_meta SET updated_at = '2026-01-01 00:00:00' WHERE id = 1")
        rw_conn.commit()
        unchanged = dataset_meta()
        assert run_etl.main(args) == 0
        skipped = json.loads(capsys.readouterr().out)
        assert skipped['skipped'] is True
        assert skipped['dataset_version'] == unchanged['version']
        assert dataset_meta() == unchanged

        assert run_etl.main([*args, '--force']) == 0
        forced = json.loads(capsys.readouterr().out)
        assert not forced.get('skipped', False)
        assert forced['dataset_version'] == skipped['dataset_version'] + 1
        assert dataset_meta()['updated_at'] != unchanged['updated_at']
        assert word_ids() == original_ids
        assert run_etl.main([*args, '--verify-only']) == 0

        with rw_conn.cursor() as cur:
            cur.execute('SELECT quote_hash, id FROM daily_quotes')
            quotes = {row['quote_hash']: row['id'] for row in cur.fetchall()}
            cur.execute(
                'SELECT id FROM examples WHERE source_key = %s',
                (retired_example['source_key'],),
            )
            retired_example_id = cur.fetchone()['id']
            cur.execute(
                'SELECT 1 FROM word_example_map WHERE word_id = %s AND example_id = %s',
                (original_ids['polish'], retired_example_id),
            )
            assert cur.fetchone() is not None
        rw_conn.commit()
        legacy_quote_id = quotes[normalizer.sha1_hex(legacy_quote['en'])]
        late_quote_id = quotes[normalizer.sha1_hex(late_quote['en'])]
        retired_quote_id = quotes[normalizer.sha1_hex(retired_quote['en'])]

        def insert_edition(date: str, word_id: int, quote_id: int) -> None:
            with ro_conn.cursor() as cur:
                cur.execute(
                    'INSERT IGNORE INTO daily_editions '
                    '(edition_date, word_id, quote_id, server_tz) '
                    "VALUES (%s, %s, %s, 'Asia/Shanghai')",
                    (date, word_id, quote_id),
                )
            ro_conn.commit()

        insert_edition(_LIVE_TEST_EDITION_DATES[0], original_ids['Polish'], legacy_quote_id)
        with pytest.raises(err.OperationalError), ro_conn.cursor() as cur:
            cur.execute('DELETE FROM words WHERE id = %s', (original_ids['Polish'],))
        ro_conn.rollback()

        with publisher.etl_lock(rw_conn):
            assert run_etl.main(args) == 75

        atomic_publish = publisher._atomic_publish

        def insert_late_edition(
            conn: connections.Connection,
            source_tag: str,
            fingerprint: str | None,
        ) -> dict[str, int]:
            # Still visible to the API after staging pruning and before RENAME.
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT COUNT(*) AS n FROM words_staging WHERE id = %s',
                    (original_ids['lateword'],),
                )
                assert cur.fetchone()['n'] == 0
            insert_edition(_LIVE_TEST_EDITION_DATES[1], original_ids['lateword'], late_quote_id)
            return atomic_publish(conn, source_tag, fingerprint)

        before_full = publisher.verify_database(rw_conn)
        rw_conn.commit()
        with (
            publisher.etl_lock(rw_conn),
            mock.patch.object(publisher, '_atomic_publish', side_effect=insert_late_edition),
        ):
            summary = publisher.publish_corpus(
                rw_conn,
                mode='full',
                words=seed_corpus.SEED_WORDS,
                examples=seed_corpus.SEED_EXAMPLES,
                quotes=seed_corpus.SEED_QUOTES,
                lemma_lookup={},
            )

        assert summary['version'] == before_full['dataset_version'] + 1

        # A completed import must never queue the upstream bootstrap again.
        capsys.readouterr()
        initialized = dataset_meta()
        assert initialized['etl_source_ts'] == 'mode:full'
        assert run_etl.main([*args, '--bootstrap', '--mode', 'full']) == 0
        assert json.loads(capsys.readouterr().out) == {
            'bootstrap': 'initialized',
            'dataset_version': initialized['version'],
            'upstream_pending': False,
            'upstream_mode': 'full',
        }
        assert dataset_meta() == initialized
        assert word_ids() == {
            word: ident for word, ident in original_ids.items() if word != 'polish'
        }
        report = publisher.verify_database(rw_conn)
        assert report['status'] == 'OK'
        assert report['dataset_version'] == summary['version']
        with rw_conn.cursor() as cur:
            cur.execute(
                'SELECT w.word, s.en_def FROM words w '
                'JOIN word_senses s ON s.word_id = w.id '
                'WHERE w.word IN (%s, %s, %s)',
                ('Polish', 'polish', 'lateword'),
            )
            assert {row['word']: row['en_def'] for row in cur.fetchall()} == {
                'Polish': 'of Poland',
                'lateword': 'word used by a late edition',
            }
            cur.execute(
                'SELECT id FROM daily_quotes WHERE id IN (%s, %s, %s)',
                (legacy_quote_id, late_quote_id, retired_quote_id),
            )
            assert {row['id'] for row in cur.fetchall()} == {legacy_quote_id, late_quote_id}
            for query, param in (
                ('SELECT 1 FROM word_senses WHERE word_id = %s', original_ids['polish']),
                ('SELECT 1 FROM word_example_map WHERE word_id = %s', original_ids['polish']),
                ('SELECT 1 FROM word_example_map WHERE example_id = %s', retired_example_id),
                ('SELECT 1 FROM examples WHERE id = %s', retired_example_id),
            ):
                cur.execute(query, (param,))
                assert cur.fetchone() is None
            cur.execute(
                'SELECT TABLE_NAME FROM information_schema.TABLES '
                'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s',
                ('word_random_buckets',),
            )
            assert cur.fetchone() is None
            cur.execute(
                'SELECT COLUMN_NAME FROM information_schema.COLUMNS '
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'words' "
                "AND COLUMN_NAME IN ('rand_key', 'bnc_rank', 'frq_rank')"
            )
            assert cur.fetchone() is None
        rw_conn.commit()


def test_infer_cefr_level_maps_ecdict_ky_tag_to_b2() -> None:
    assert normalizer.infer_cefr_level(None, 0, 0, 0, 'ky') == 'B2'
    assert normalizer.infer_cefr_level(None, 0, 0, 0, 'kaoyan') == 'B2'


def test_run_etl_encodes_inline_utf8_password_bytes(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg_file = tmp_path / 'etl.yaml'
    cfg_file.write_text(
        'database:\n'
        '  host: "127.0.0.1"\n'
        '  port: 3306\n'
        '  name: "open_daily_english"\n'
        '  user: "ode_etl_rw"\n'
        '  password: "密码-utf8"\n'
        'etl:\n'
        '  mode: "seed"\n',
        encoding='utf-8',
    )
    conn = mock.MagicMock()
    connect_mock = mock.MagicMock(return_value=conn)
    monkeypatch.setattr(publisher, 'connect_mysql', connect_mock)
    monkeypatch.setattr(publisher, 'verify_database', mock.MagicMock(return_value={'status': 'OK'}))

    assert run_etl.main(['--config', str(cfg_file), '--verify-only']) == 0
    assert connect_mock.call_args.kwargs['password'] == '密码-utf8'.encode()
