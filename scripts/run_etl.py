#!/usr/bin/env python3
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""CLI entrypoint for the Open Daily English `etl-worker` batch service."""

from __future__ import annotations

import argparse
from collections.abc import Sequence
import contextlib
import json
import logging
import os
import pathlib
import sys

from ode_etl import fetcher
from ode_etl import publisher
from ode_etl import seed_corpus


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Parses command-line flags for the batch ETL job.

    Args:
        argv: Optional CLI argument list; defaults to `sys.argv[1:]`.

    Returns:
        Parsed `argparse.Namespace`.
    """
    parser = argparse.ArgumentParser(
        description='Open Daily English batch ETL worker'
    )
    parser.add_argument(
        '--mode',
        choices=['seed', 'incremental', 'full'],
        default=os.environ.get('ETL_MODE', 'seed'),
        help='ETL execution mode (default: env ETL_MODE or seed).',
    )
    parser.add_argument(
        '--data-dir',
        type=pathlib.Path,
        default=pathlib.Path(os.environ.get('ETL_DATA_DIR', './data_cache')),
        help='Directory for cached upstream corpus archives.',
    )
    parser.add_argument(
        '--init-schema',
        action='store_true',
        default=os.environ.get('ETL_INIT_SCHEMA', 'true').lower()
        in {'1', 'true', 'yes'},
        help='Apply idempotent schema.sql before importing.',
    )
    parser.add_argument(
        '--max-upstream-words',
        type=int,
        default=int(os.environ['ETL_MAX_WORDS'])
        if os.environ.get('ETL_MAX_WORDS')
        else None,
        help='Optional cap on upstream ECDICT/Kaikki rows.',
    )
    parser.add_argument(
        '--max-upstream-examples',
        type=int,
        default=int(os.environ['ETL_MAX_EXAMPLES'])
        if os.environ.get('ETL_MAX_EXAMPLES')
        else None,
        help='Optional cap on upstream bilingual sentence pairs.',
    )
    parser.add_argument(
        '--kaikki-jsonl',
        type=pathlib.Path,
        default=pathlib.Path(os.environ['KAIKKI_JSONL_PATH'])
        if os.environ.get('KAIKKI_JSONL_PATH')
        else None,
        help='Optional path to Kaikki.org English Wiktionary JSONL(.gz) dump.',
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the selected ETL pipeline and publishes buckets atomically.

    Args:
        argv: Optional CLI argument list.

    Returns:
        Process exit code (0 on success).
    """
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s %(levelname)s [etl-worker] %(message)s',
    )
    args = parse_args(argv)
    scripts_dir = pathlib.Path(__file__).resolve().parent
    schema_path = scripts_dir / 'schema.sql'

    host = os.environ.get('DB_HOST', '127.0.0.1')
    port = int(os.environ.get('DB_PORT', '3306'))
    user = os.environ.get('DB_USER') or os.environ.get(
        'DB_ETL_WRITER_USER', 'ode_etl_rw'
    )
    password = os.environ.get('DB_PASS') or os.environ.get(
        'DB_ETL_WRITER_PASS', ''
    )
    database = os.environ.get('DB_NAME', 'open_daily_english')

    logging.info(
        'Connecting to MySQL %s:%d/%s as %s (mode=%s)',
        host,
        port,
        database,
        user,
        args.mode,
    )

    with contextlib.closing(
        publisher.connect_mysql(
            host=host,
            port=port,
            user=user,
            password=password,
            database=database,
        )
    ) as conn:
        if args.init_schema:
            logging.info('Applying idempotent schema from %s', schema_path)
            publisher.apply_schema(conn, schema_path)

        lemma_lookup: dict[str, str] = {}

        if args.mode in {'incremental', 'full'}:
            data_dir: pathlib.Path = args.data_dir
            logging.info('Fetching upstream corpora into %s', data_dir)
            cefrj_path = fetcher.fetch_with_etag(
                fetcher.UPSTREAM_URLS['cefrj'],
                data_dir / 'cefrj.csv',
            )
            octanove_path = fetcher.fetch_with_etag(
                fetcher.UPSTREAM_URLS['octanove_c1c2'],
                data_dir / 'octanove_c1c2.csv',
            )
            lemma_path = fetcher.fetch_with_etag(
                fetcher.UPSTREAM_URLS['ecdict_lemma'],
                data_dir / 'lemma.en.txt',
            )
            ecdict_path = fetcher.fetch_with_etag(
                fetcher.UPSTREAM_URLS['ecdict_mini'],
                data_dir / 'ecdict.mini.csv',
            )
            manythings_path = fetcher.fetch_with_etag(
                fetcher.UPSTREAM_URLS['manythings_cmn'],
                data_dir / 'cmn-eng.zip',
            )

            cefr_map = fetcher.load_cefr_map(cefrj_path, octanove_path)
            lemma_lookup = fetcher.load_lemma_lookup(lemma_path)

            ec_total = publisher.upsert_words_and_senses(
                conn,
                fetcher.iter_ecdict_csv(
                    ecdict_path,
                    cefr_map=cefr_map,
                    max_rows=args.max_upstream_words,
                ),
            )
            logging.info('Upserted %d upstream ECDICT entries', ec_total)

            if (
                args.mode == 'full'
                and args.kaikki_jsonl
                and args.kaikki_jsonl.exists()
            ):
                kk_total = publisher.upsert_words_and_senses(
                    conn,
                    fetcher.iter_kaikki_jsonl(
                        args.kaikki_jsonl,
                        max_rows=args.max_upstream_words,
                    ),
                )
                logging.info('Upserted %d Kaikki Wiktionary entries', kk_total)

            seed_w_total = publisher.upsert_words_and_senses(
                conn,
                seed_corpus.SEED_WORDS,
            )
            logging.info('Overlaid %d curated modern entries', seed_w_total)

            ex_cnt, link_cnt = publisher.upsert_examples_and_align(
                conn,
                fetcher.iter_manythings_bilingual(
                    manythings_path,
                    max_rows=args.max_upstream_examples,
                ),
                lemma_lookup=lemma_lookup,
            )
            seed_ex, seed_links = publisher.upsert_examples_and_align(
                conn,
                seed_corpus.SEED_EXAMPLES,
                lemma_lookup=lemma_lookup,
            )
            logging.info(
                'Upserted %d bilingual examples (%d alignments)',
                ex_cnt + seed_ex,
                link_cnt + seed_links,
            )
        else:
            w_cnt = publisher.upsert_words_and_senses(
                conn,
                seed_corpus.SEED_WORDS,
            )
            ex_cnt, link_cnt = publisher.upsert_examples_and_align(
                conn,
                seed_corpus.SEED_EXAMPLES,
                lemma_lookup=lemma_lookup,
            )
            logging.info(
                'Seeded %d words and %d examples (%d alignments)',
                w_cnt,
                ex_cnt,
                link_cnt,
            )

        q_cnt = publisher.upsert_quotes(conn, seed_corpus.SEED_QUOTES)
        logging.info('Upserted %d bilingual quotes', q_cnt)

        summary = publisher.atomic_publish_buckets_and_bump_version(
            conn,
            source_tag=f'mode:{args.mode}',
        )
        print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
