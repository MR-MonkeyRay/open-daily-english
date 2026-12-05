#!/usr/bin/env python3
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""CLI entrypoint for the Open Daily English `etl-worker` batch service."""

from __future__ import annotations

import argparse
from collections.abc import Iterable
from collections.abc import Mapping
from collections.abc import Sequence
import contextlib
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
    """Parses command-line flags for the batch ETL job."""
    parser = argparse.ArgumentParser(
        description='Open Daily English batch ETL worker (YAML-configured)'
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
        default=None,
        help='Optional CLI override for etl.mode in YAML.',
    )
    parser.add_argument(
        '--verify-only',
        action='store_true',
        help='Only verify existing database integrity without importing.',
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the configured ETL pipeline and publishes corpus tables atomically."""
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s %(levelname)s [etl-worker] %(message)s',
    )
    args = parse_args(argv)
    cfg = etl_config.load_config(args.config)
    mode = args.mode or cfg.etl.mode

    scripts_dir = pathlib.Path(__file__).resolve().parent
    schema_path = scripts_dir / 'schema.sql'

    logging.info(
        'Connecting to MySQL %s:%d/%s as %s (mode=%s, config=%s)',
        cfg.database.host,
        cfg.database.port,
        cfg.database.name,
        cfg.database.user,
        'verify-only' if args.verify_only else mode,
        args.config,
    )

    with contextlib.closing(
        publisher.connect_mysql(
            host=cfg.database.host,
            port=cfg.database.port,
            user=cfg.database.user,
            # PyMySQL encodes str passwords as Latin-1; keep file secrets UTF-8.
            password=(
                cfg.database.password.encode('utf-8')
                if cfg.database.password_file
                else cfg.database.password
            ),
            database=cfg.database.name,
            tls=cfg.database.tls or False,
        )
    ) as conn:
        if args.verify_only:
            report = publisher.verify_database(conn)
            print(json.dumps(report, indent=2, default=str))
            return 0

        with publisher.etl_lock(conn):
            publisher.apply_pending_migrations(
                conn, scripts_dir, init_schema=cfg.etl.init_schema
            )
            if cfg.etl.init_schema:
                logging.info('Applying idempotent schema from %s', schema_path)
                publisher.apply_schema(conn, schema_path)

            summary = _import_corpus(conn, cfg, mode)
            print(json.dumps(summary, indent=2, ensure_ascii=False))

            if cfg.etl.verify_after_import:
                report = publisher.verify_database(conn)
                logging.info('Post-import verification passed: %s', report)

    return 0


def _import_corpus(
    conn: connections.Connection, cfg: etl_config.EtlConfig, mode: str
) -> dict[str, int]:
    """Loads configured sources in precedence order and publishes their records."""
    words: Iterable[Mapping[str, Any]] = seed_corpus.SEED_WORDS
    examples: Iterable[Mapping[str, str]] = seed_corpus.SEED_EXAMPLES
    lemma_lookup: dict[str, str] = {}

    if mode in {'incremental', 'full'}:
        data_dir = cfg.etl.data_dir
        ua = cfg.etl.http_user_agent or fetcher.DEFAULT_USER_AGENT
        logging.info('Fetching upstream corpora into %s', data_dir)
        cefrj_path = fetcher.fetch_with_etag(
            fetcher.UPSTREAM_URLS['cefrj'],
            data_dir / 'cefrj.csv',
            user_agent=ua,
        )
        octanove_path = fetcher.fetch_with_etag(
            fetcher.UPSTREAM_URLS['octanove_c1c2'],
            data_dir / 'octanove_c1c2.csv',
            user_agent=ua,
        )
        lemma_path = fetcher.fetch_with_etag(
            fetcher.UPSTREAM_URLS['ecdict_lemma'],
            data_dir / 'lemma.en.txt',
            user_agent=ua,
        )
        ecdict_path = fetcher.fetch_with_etag(
            fetcher.UPSTREAM_URLS['ecdict_mini'],
            data_dir / 'ecdict.mini.csv',
            user_agent=ua,
        )
        manythings_path = fetcher.fetch_with_etag(
            fetcher.UPSTREAM_URLS['manythings_cmn'],
            data_dir / 'cmn-eng.zip',
            user_agent=ua,
        )

        cefr_map = fetcher.load_cefr_map(cefrj_path, octanove_path)
        lemma_lookup = fetcher.load_lemma_lookup(lemma_path)

        upstream_words = fetcher.iter_ecdict_csv(
            ecdict_path, cefr_map=cefr_map, max_rows=cfg.etl.max_upstream_words
        )
        kaikki_words: Iterable[Mapping[str, Any]] = ()
        if (
            mode == 'full'
            and cfg.etl.kaikki_jsonl_path
            and cfg.etl.kaikki_jsonl_path.exists()
        ):
            kaikki_words = fetcher.iter_kaikki_jsonl(
                cfg.etl.kaikki_jsonl_path, max_rows=cfg.etl.max_upstream_words
            )
        words = itertools.chain(upstream_words, kaikki_words, words)
        examples = itertools.chain(
            fetcher.iter_manythings_bilingual(
                manythings_path, max_rows=cfg.etl.max_upstream_examples
            ),
            examples,
        )

    return publisher.publish_corpus(
        conn, mode=mode, words=words, examples=examples,
        quotes=seed_corpus.SEED_QUOTES, lemma_lookup=lemma_lookup,
    )


if __name__ == '__main__':
    sys.exit(main())
