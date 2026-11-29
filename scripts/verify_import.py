#!/usr/bin/env python3
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Post-import integrity, bucket density, and license attribution verifier."""

from __future__ import annotations

import argparse
from collections.abc import Sequence
import contextlib
import json
import pathlib
import sys

from ode_etl import config as etl_config
from ode_etl import publisher


class VerificationError(RuntimeError):
    """Raised when post-import database integrity checks fail."""


def verify_database(
    host: str,
    port: int,
    user: str,
    password: str,
    database: str,
) -> dict[str, int | str]:
    """Validates dataset_meta, mandatory attributions, and gap-free buckets.

    Args:
        host: MySQL hostname or IP.
        port: MySQL port.
        user: MySQL username.
        password: MySQL password.
        database: Target schema name.

    Returns:
        Summary dictionary of verified dataset counts and bucket totals.

    Raises:
        VerificationError: If any integrity or attribution invariant is broken.
    """
    with contextlib.closing(
        publisher.connect_mysql(
            host=host,
            port=port,
            user=user,
            password=password,
            database=database,
        )
    ) as conn:
        with conn.cursor() as cur:
            cur.execute('SELECT * FROM dataset_meta WHERE id = 1')
            meta = cur.fetchone()
            if not meta or int(meta['version']) < 1:
                raise VerificationError(
                    'dataset_meta row missing or version < 1'
                )

            cur.execute(
                'SELECT COUNT(*) AS bad FROM examples '
                "WHERE attribution IS NULL OR attribution = '' "
                "OR license IS NULL OR license = ''"
            )
            if int(cur.fetchone()['bad']) != 0:
                raise VerificationError(
                    'examples table contains rows missing attribution/license'
                )

            cur.execute(
                'SELECT COUNT(*) AS bad FROM daily_quotes '
                "WHERE attribution IS NULL OR attribution = '' "
                "OR license IS NULL OR license = ''"
            )
            if int(cur.fetchone()['bad']) != 0:
                raise VerificationError(
                    'daily_quotes contains rows missing attribution/license'
                )

            cur.execute(
                """
                SELECT bucket_key,
                       COUNT(*) AS cnt,
                       MIN(seq_no) AS min_seq,
                       MAX(seq_no) AS max_seq
                FROM word_random_buckets
                GROUP BY bucket_key
                """
            )
            buckets = cur.fetchall()
            if len(buckets) < 3:
                raise VerificationError(
                    'expected at least all, daily, and POS/CEFR buckets'
                )
            for bucket in buckets:
                cnt = int(bucket['cnt'])
                min_seq = int(bucket['min_seq'])
                max_seq = int(bucket['max_seq'])
                if min_seq != 1 or max_seq != cnt:
                    raise VerificationError(
                        f"bucket {bucket['bucket_key']} has sequence gaps: "
                        f'min={min_seq}, max={max_seq}, count={cnt}'
                    )

            return {
                'status': 'OK',
                'dataset_version': int(meta['version']),
                'word_count': int(meta['word_count']),
                'example_count': int(meta['example_count']),
                'quote_count': int(meta['quote_count']),
                'verified_buckets': len(buckets),
            }


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Parses CLI flags for `verify_import.py`."""
    parser = argparse.ArgumentParser(
        description='Verify Open Daily English MySQL dataset integrity'
    )
    parser.add_argument(
        '--config',
        type=pathlib.Path,
        default=etl_config.default_config_path(),
        help='Path to etl.yaml configuration file.',
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    """Runs database verification using credentials from YAML configuration."""
    args = parse_args(argv)
    cfg = etl_config.load_config(args.config)
    report = verify_database(
        host=cfg.database.host,
        port=cfg.database.port,
        user=cfg.database.user,
        password=cfg.database.password,
        database=cfg.database.name,
    )
    print(json.dumps(report, indent=2, default=str))
    return 0


if __name__ == '__main__':
    sys.exit(main())
