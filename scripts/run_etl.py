#!/usr/bin/env python3
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""CLI entrypoint for the Open Daily English `ode-etl` command."""

from __future__ import annotations

import argparse
from collections.abc import Iterable
from collections.abc import Mapping
from collections.abc import Sequence
import contextlib
import hashlib
import itertools
import json
import logging
import pathlib
import sys
from typing import Any

from pymysql import connections

from ode_etl import config as etl_config
from ode_etl import fetcher
from ode_etl import publisher
from ode_etl import seed_corpus


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description='Open Daily English batch ETL command (YAML-configured)'
    )
    parser.add_argument(
        '--config',
        type=pathlib.Path,
        default=etl_config.default_config_path(),
        help='Path to etl.yaml configuration file.',
    )
    parser.add_argument(
        '--mode',
        choices=['seed', 'incremental', 'full'],
        help='Optional CLI override for etl.mode in YAML.',
    )
    commands = parser.add_mutually_exclusive_group()
    commands.add_argument(
        '--verify-only',
        action='store_true',
        help='Only verify existing database integrity without importing.',
    )
    commands.add_argument(
        '--migrate-only', action='store_true', help='Only apply schema migrations.'
    )
    commands.add_argument(
        '--bootstrap', action='store_true', help='Initialize an empty database from seeds.'
    )
    parser.add_argument(
        '--force', action='store_true', help='Publish even if inputs are unchanged.'
    )
    parser.add_argument(
        '--lock-timeout',
        type=int,
        default=0,
        metavar='SECONDS',
        help='Seconds to wait for the ETL database lock (default: 0).',
    )
    args = parser.parse_args(argv)
    if args.lock_timeout < 0:
        parser.error('--lock-timeout must be at least 0')
    return args


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the configured ETL pipeline and publishes corpus tables atomically."""
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s %(levelname)s [ode-etl] %(message)s',
    )
    args = parse_args(argv)
    cfg = etl_config.load_config(args.config)
    mode = args.mode or cfg.etl.mode
    if not (args.verify_only or args.migrate_only or args.bootstrap):
        _validate_mode_inputs(cfg, mode)

    scripts_dir = pathlib.Path(__file__).resolve().parent
    schema_path = scripts_dir / 'schema.sql'

    logging.info(
        'Connecting to MySQL %s:%d/%s as %s (mode=%s, config=%s)',
        cfg.database.host,
        cfg.database.port,
        cfg.database.name,
        cfg.database.user,
        'verify-only' if args.verify_only else 'migrate-only' if args.migrate_only else mode,
        args.config,
    )

    with contextlib.closing(
        publisher.connect_mysql(
            host=cfg.database.host,
            port=cfg.database.port,
            user=cfg.database.user,
            # PyMySQL encodes str passwords as Latin-1; encode UTF-8 bytes consistently.
            password=cfg.database.password.encode('utf-8'),
            database=cfg.database.name,
            tls=cfg.database.tls or False,
        )
    ) as conn:
        if args.verify_only:
            report = publisher.verify_database(conn)
            print(json.dumps(report, indent=2, default=str))
            return 0

        try:
            with publisher.etl_lock(conn, args.lock_timeout):
                publisher.apply_pending_migrations(
                    conn, scripts_dir, init_schema=cfg.etl.init_schema
                )
                if cfg.etl.init_schema:
                    logging.info('Applying idempotent schema from %s', schema_path)
                    publisher.apply_schema(conn, schema_path)

                if args.migrate_only:
                    print(json.dumps({'migrated': True}))
                    return 0
                if args.bootstrap:
                    result = _bootstrap(conn, cfg, mode)
                    if cfg.etl.verify_after_import and result['bootstrap'] == 'seeded':
                        report = publisher.verify_database(conn)
                        logging.info('Post-bootstrap verification passed: %s', report)
                    print(json.dumps(result, ensure_ascii=False))
                    return 0

                summary = _import_corpus(conn, cfg, mode, force=args.force)
                if cfg.etl.verify_after_import:
                    report = publisher.verify_database(conn)
                    logging.info('Post-import verification passed: %s', report)
                print(json.dumps(summary, indent=2, ensure_ascii=False))
        except publisher.EtlLockHeldError as exc:
            logging.error('%s', exc)
            return 75

    return 0


def _import_corpus(
    conn: connections.Connection,
    cfg: etl_config.EtlConfig,
    mode: str,
    *,
    force: bool = False,
    source_tag: str | None = None,
) -> dict[str, Any]:
    """Loads configured sources in precedence order and publishes their records."""
    _validate_mode_inputs(cfg, mode)
    tag = source_tag or f'mode:{mode}'
    fetched = {}
    if mode in {'incremental', 'full'}:
        data_dir = cfg.etl.data_dir
        ua = cfg.etl.http_user_agent or fetcher.DEFAULT_USER_AGENT
        logging.info('Fetching upstream corpora into %s', data_dir)
        fetched = {
            key: fetcher.fetch_upstream_result(
                source,
                data_dir,
                user_agent=ua,
                rolling_sha256=(cfg.etl.manythings_sha256 if key == 'manythings_cmn' else None),
            )
            for key, source in fetcher.UPSTREAM_MANIFEST.items()
        }

    fingerprint = _etl_fingerprint(
        cfg, mode, tag, {key: result.sha256 for key, result in fetched.items()}
    )
    if not force and (prior := _unchanged_dataset(conn, fingerprint)) is not None:
        logging.info(
            'inputs unchanged since dataset version %d; skipping publish '
            '(use --force to republish)',
            prior['dataset_version'],
        )
        return {'skipped': True, **prior}

    words: Iterable[Mapping[str, Any]] = seed_corpus.SEED_WORDS
    examples: Iterable[Mapping[str, str]] = seed_corpus.SEED_EXAMPLES
    lemma_lookup: dict[str, str] = {}
    if fetched:
        paths = {key: result.path for key, result in fetched.items()}
        cefr_map = fetcher.load_cefr_map(paths['cefrj'], paths['octanove_c1c2'])
        lemma_lookup = fetcher.load_lemma_lookup(paths['ecdict_lemma'])
        upstream_words = fetcher.iter_ecdict_csv(
            paths['ecdict'],
            cefr_map=cefr_map,
            max_rows=cfg.etl.max_upstream_words,
        )
        kaikki_words: Iterable[Mapping[str, Any]] = ()
        if mode == 'full' and cfg.etl.kaikki_jsonl_path is not None:
            kaikki_words = fetcher.iter_kaikki_jsonl(cfg.etl.kaikki_jsonl_path)
        words = itertools.chain(upstream_words, kaikki_words, words)
        examples = itertools.chain(
            fetcher.iter_manythings_bilingual(
                paths['manythings_cmn'], max_rows=cfg.etl.max_upstream_examples
            ),
            examples,
        )

    summary = publisher.publish_corpus(
        conn,
        mode=mode,
        words=words,
        examples=examples,
        quotes=seed_corpus.SEED_QUOTES,
        lemma_lookup=lemma_lookup,
        source_tag=tag,
        fingerprint=fingerprint,
    )
    return {'dataset_version': summary['version'], **summary}


def _validate_mode_inputs(cfg: etl_config.EtlConfig, mode: str) -> None:
    """Rejects full imports whose debug inputs would delete valid corpus rows."""
    if mode != 'full':
        return
    if cfg.etl.max_upstream_words is not None or cfg.etl.max_upstream_examples is not None:
        raise ValueError('debug row limits would prune the corpus in full mode')
    kaikki = cfg.etl.kaikki_jsonl_path
    if kaikki is not None and not kaikki.is_file():
        raise ValueError(f'configured Kaikki JSONL is not an existing regular file: {kaikki}')


def _pipeline_revision(scripts_dir: pathlib.Path | None = None) -> str:
    """Hashes all code and SQL inputs that determine a published snapshot."""
    root = scripts_dir or pathlib.Path(__file__).resolve().parent
    paths = [root / 'run_etl.py', *sorted((root / 'ode_etl').rglob('*.py')), root / 'schema.sql']
    paths.extend(sorted((root / 'migrations').glob('*.sql')))
    digest = hashlib.sha256()
    for path in sorted(paths, key=lambda item: item.relative_to(root).as_posix()):
        relative = path.relative_to(root).as_posix().encode()
        digest.update(len(relative).to_bytes(4, 'big'))
        digest.update(relative)
        digest.update(path.read_bytes())
    return digest.hexdigest()


def _etl_fingerprint(
    cfg: etl_config.EtlConfig,
    mode: str,
    source_tag: str,
    upstream_digests: Mapping[str, str],
) -> str:
    kaikki = cfg.etl.kaikki_jsonl_path if mode == 'full' else None
    kaikki_info = None
    if kaikki is not None:
        resolved = kaikki.resolve()
        stat = resolved.stat()
        kaikki_info = {
            'path': str(resolved),
            'size': stat.st_size,
            'mtime_ns': stat.st_mtime_ns,
        }
    document = {
        'source_tag': source_tag,
        'mode': mode,
        'pipeline_revision': _pipeline_revision(),
        'upstream_sha256': dict(sorted(upstream_digests.items())),
        'max_upstream_words': cfg.etl.max_upstream_words,
        'max_upstream_examples': cfg.etl.max_upstream_examples,
        'kaikki': kaikki_info,
    }
    encoded = json.dumps(document, sort_keys=True, separators=(',', ':')).encode()
    return hashlib.sha256(encoded).hexdigest()


def _dataset_meta(conn: connections.Connection) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            'SELECT version, word_count, example_count, quote_count, '
            'etl_source_ts, etl_fingerprint FROM dataset_meta WHERE id = 1'
        )
        row = cur.fetchone()
    return row or {
        'version': 0,
        'word_count': 0,
        'example_count': 0,
        'quote_count': 0,
        'etl_source_ts': None,
        'etl_fingerprint': None,
    }


def _unchanged_dataset(conn: connections.Connection, fingerprint: str) -> dict[str, int] | None:
    meta = _dataset_meta(conn)
    if int(meta['version']) < 1 or meta['etl_fingerprint'] != fingerprint:
        return None
    with conn.cursor() as cur:
        swap_tables = publisher._SWAP_TABLES
        placeholders = ','.join(['%s'] * len(swap_tables))
        cur.execute(
            'SELECT 1 FROM information_schema.TABLES '
            f'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ({placeholders}) LIMIT 1',
            swap_tables,
        )
        if cur.fetchone() is not None:
            return None
    return {
        'dataset_version': int(meta['version']),
        'word_count': int(meta['word_count']),
        'example_count': int(meta['example_count']),
        'quote_count': int(meta['quote_count']),
    }


def _bootstrap(
    conn: connections.Connection, cfg: etl_config.EtlConfig, target_mode: str
) -> dict[str, Any]:
    meta = _dataset_meta(conn)
    seeded = int(meta['version']) == 0
    if seeded:
        _import_corpus(conn, cfg, 'seed', force=True, source_tag='bootstrap:seed')
        meta = _dataset_meta(conn)
    pending = target_mode != 'seed' and meta['etl_source_ts'] == 'bootstrap:seed'
    return {
        'bootstrap': 'seeded' if seeded else 'initialized',
        'dataset_version': int(meta['version']),
        'upstream_pending': pending,
        'upstream_mode': target_mode,
    }


if __name__ == '__main__':
    sys.exit(main())
