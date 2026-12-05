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
_HEADWORD_MIGRATION_PATH = (
    _SCHEMA_PATH.parent / 'migrations' / '001_case_sensitive_headwords.sql'
)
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


def test_schema_and_migration_declare_binary_headword_collation() -> None:
    """Keeps new and migrated databases on the same headword definition."""
    column = (
        "word VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin "
        "NOT NULL COMMENT 'Canonical headword (case-preserved)'"
    )
    schema_sql = ' '.join(_SCHEMA_PATH.read_text(encoding='utf-8').split())
    assert re.search(
        r'CREATE TABLE IF NOT EXISTS words \([^;]*\b' + re.escape(column + ','),
        schema_sql,
    )
    migration_sql = _HEADWORD_MIGRATION_PATH.read_text(encoding='utf-8')
    assert not _DATABASE_TARGET_STATEMENT.search(migration_sql)
    assert f'ALTER TABLE words MODIFY COLUMN {column};' in ' '.join(
        migration_sql.split()
    )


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
    cursor.fetchone.return_value = (
        {'collation_name': collation} if collation is not None else None
    )
    monkeypatch.setattr(publisher, 'connect_mysql', lambda **_: conn)
    writes = mock.Mock()

    def upsert_words(*_args: object) -> int:
        statements = [call.args[0] for call in cursor.execute.call_args_list]
        assert 'FROM information_schema.COLUMNS' in statements[0]
        assert any(
            sql.startswith('ALTER TABLE words') for sql in statements
        ) == migration_expected
        return 0

    writes.upsert_words_and_senses.side_effect = upsert_words
    writes.upsert_examples_and_align.return_value = (0, 0)
    writes.upsert_quotes.return_value = 0
    writes.atomic_publish_buckets_and_bump_version.return_value = {}
    for function in (
        'upsert_words_and_senses', 'upsert_examples_and_align', 'upsert_quotes',
        'atomic_publish_buckets_and_bump_version',
    ):
        monkeypatch.setattr(publisher, function, getattr(writes, function))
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
        assert 'FROM information_schema.COLUMNS' in statements[0]
        assert 'TABLE_SCHEMA = DATABASE()' in statements[0]
    if blocked or verify_only:
        assert not writes.mock_calls
    else:
        writes.upsert_words_and_senses.assert_called_once()
    alter_statements = [
        sql for sql in statements if sql.startswith('ALTER TABLE words')
    ]
    if migration_expected:
        assert len(alter_statements) == 1
        assert alter_statements[0] in _HEADWORD_MIGRATION_PATH.read_text(
            encoding='utf-8'
        )
        assert _HEADWORD_MIGRATION_PATH.name in caplog.text
    else:
        assert not alter_statements
    if blocked:
        assert len(statements) == 1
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

    assert publisher.upsert_words_and_senses(conn, records) == 2

    word_call, sense_call = cursor.executemany.call_args_list
    assert [params[:3] for params in word_call.args[1]] == [
        ('Polish', 'polish', 6),
        ('polish', 'polish', 6),
    ]
    assert cursor.execute.call_args.args[1] == ['Polish', 'polish']
    assert sense_call.args[1] == [
        (42, 'adj', '波兰的', 'of Poland', None, 'curated', 0),
        (41, 'v', '擦亮', 'make shiny', None, 'curated', 0),
    ]
    assert records[0]['word'] == ' Polish '
    conn.commit.assert_called_once()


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
        {'word': word, 'id': idx, 'exchange_json': None}
        for idx, word in enumerate(words, start=1)
    ]
    stream_cursor.__enter__.return_value.__iter__.return_value = (
        rows[::-1] if reverse else rows
    )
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

    assert {
        (word_id, example_id)
        for word_id, example_id, _ in cur.executemany.call_args.args[1]
    } == {(3, 21), (4, 21)}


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

    with mock.patch.object(
        seed_corpus, 'SEED_WORDS', [*seed_corpus.SEED_WORDS, *_CASE_DISTINCT_WORDS]
    ):
        assert run_etl.main(['--config', str(cfg_file)]) == 0
    assert run_etl.main(['--config', str(cfg_file), '--verify-only']) == 0

    with contextlib.closing(
        publisher.connect_mysql(host, port, ro_user, ro_pass, db)
    ) as ro_conn:
        with ro_conn.cursor() as cur:
            cur.execute(
                'SELECT w.id, w.word, s.pos, s.en_def '
                'FROM words w JOIN word_senses s ON s.word_id = w.id '
                'WHERE w.word IN (%s, %s) AND s.source = %s',
                ('Polish', 'polish', 'curated'),
            )
            headwords = cur.fetchall()
            assert len({row['id'] for row in headwords}) == 2
            senses = {(row['word'], row['pos'], row['en_def']) for row in headwords}
            assert senses == {
                ('Polish', 'adj', 'of Poland'),
                ('polish', 'v', 'make shiny'),
            }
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
