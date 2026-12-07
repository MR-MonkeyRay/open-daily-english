# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Compare the two ETL parity schemas in place with bounded diagnostics."""

from __future__ import annotations

import argparse
from collections.abc import Mapping
from collections.abc import Sequence
from contextlib import closing
from dataclasses import dataclass
import json
import os
import re
import sys

SCHEMAS = ('ode_parity_py', 'ode_parity_go')
RW_USER = 'ode_etl_rw'
CORPUS_TABLES = ('words', 'word_senses', 'examples', 'word_example_map', 'daily_quotes')
TABLES = (*CORPUS_TABLES, 'dataset_meta')
SAMPLE_LIMIT = 10


def database_options(env: Mapping[str, str]) -> dict:
    host = env.get('PARITY_DB_HOST', '127.0.0.1')
    if not host.strip():
        raise ValueError('PARITY_DB_HOST must not be empty')
    try:
        port = int(env.get('PARITY_DB_PORT', '3306'))
        if not 1 <= port <= 65535:
            raise ValueError
    except ValueError:
        raise ValueError('PARITY_DB_PORT must be an integer in 1..65535') from None
    return {'host': host, 'port': port}


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=('seed', 'incremental', 'full'), help='report label')
    return parser.parse_args(argv)


def ident(name: str) -> str:
    return '`' + name.replace('`', '``') + '`'


def relation(schema: str, table: str, alias: str) -> str:
    return f'{ident(schema)}.{ident(table)} AS {alias}'


def field(alias: str, name: str) -> str:
    return f'{alias}.{ident(name)}'


@dataclass(frozen=True)
class Column:
    name: str
    data_type: str
    charset: str | None = None
    default: str | None = None
    extra: str = ''

    @property
    def maintained_timestamp(self) -> bool:
        return self.data_type in {'timestamp', 'datetime'} and (
            bool(re.fullmatch(r'current_timestamp(?:\(\d*\))?', self.default or '', re.I))
            or 'on update' in self.extra.lower()
        )


@dataclass(frozen=True)
class Table:
    columns: tuple[Column, ...]
    primary_key: tuple[str, ...]


def read_table(cur, schema: str, table: str) -> Table:
    cur.execute(
        'SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_SET_NAME, COLUMN_DEFAULT, EXTRA '
        'FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s '
        'ORDER BY ORDINAL_POSITION',
        (schema, table),
    )
    columns = tuple(Column(*row) for row in cur.fetchall())
    cur.execute(
        'SELECT COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = %s '
        "AND TABLE_NAME = %s AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION",
        (schema, table),
    )
    primary_key = tuple(row[0] for row in cur.fetchall())
    if not columns or not primary_key:
        raise ValueError(f'{schema}.{table}: missing table or primary key')
    return Table(columns, primary_key)


def excluded_columns(table: str, metadata: Table) -> set[str]:
    # etl_source_ts is a source label, not a timestamp.
    exclusions = {col.name for col in metadata.columns if col.maintained_timestamp}
    if table == 'dataset_meta':
        exclusions.add('etl_fingerprint')
    return exclusions


# Use the physical uniqueness suffix for senses: a word can have several rows
# with the same POS. Joining on (word, pos) alone would multiply rows and counts.
_NATURAL_KEYS = {
    'words': ('word',),
    'word_senses': ('pos', 'sort_order'),
    'examples': ('source_key',),
    'word_example_map': (),
    'daily_quotes': ('quote_hash',),
}
_REFERENCES = {
    'word_senses': (('word_id', 'words', 'word'),),
    'word_example_map': (('word_id', 'words', 'word'), ('example_id', 'examples', 'source_key')),
}
_SURROGATES = {
    'words': {'id'},
    'word_senses': {'id', 'word_id'},
    'examples': {'id'},
    'word_example_map': {'word_id', 'example_id'},
    'daily_quotes': {'id'},
}


@dataclass(frozen=True)
class Join:
    from_sql: str
    missing: str
    different: str
    fields: tuple[tuple[str, str, str], ...]

    def counts(self, *, compare_values: bool) -> str:
        aggregates = ['COUNT(*) AS row_count', f'COUNT(CASE WHEN {self.missing} THEN 1 END)']
        if compare_values:
            aggregates.append(f'COUNT(CASE WHEN {self.different} THEN 1 END)')
        return f'SELECT {", ".join(aggregates)} {self.from_sql}'

    def samples(self, *, differing: bool, reverse: bool = False) -> str:
        left, right = ('go', 'py') if reverse else ('py', 'go')
        select = [f'{lval} AS {ident(f"{left}_{name}")}' for name, lval, _ in self.fields]
        if differing:
            select.extend(f'{rval} AS {ident(f"{right}_{name}")}' for name, _, rval in self.fields)
        where = self.different if differing else self.missing
        return f'SELECT {", ".join(select)} {self.from_sql} WHERE {where} LIMIT {SAMPLE_LIMIT}'


def build_join(
    table: str, metadata: Table, *, natural: bool = False, reverse: bool = False
) -> Join:
    left, right = SCHEMAS[::-1] if reverse else SCHEMAS
    ignored = excluded_columns(table, metadata)
    keys = metadata.primary_key
    joins = [f'FROM {relation(left, table, "l")}']
    match = []
    fields = []
    equality = []
    if natural:
        ignored |= _SURROGATES[table]
        keys = _NATURAL_KEYS[table]
        for fk, parent, key in _REFERENCES.get(table, ()):
            la, ra = f'l_{parent}', f'r_{parent}'
            lkey, rkey = field(la, key), field(ra, key)
            joins.append(f'LEFT JOIN {relation(left, parent, la)} ON {la}.id = {field("l", fk)}')
            joins.append(f'LEFT JOIN {relation(right, parent, ra)} ON {rkey} = {lkey}')
            match.append(f'{field("r", fk)} = {ra}.id')
            fields.append((key, lkey, rkey))
            equality.append(f'(CAST({lkey} AS BINARY) <=> CAST({rkey} AS BINARY))')

    # Use ordinary indexed equality for lookups, then test exact values in the
    # joined row. In particular, a CI collation must not hide case/accents.
    match.extend(f'{field("r", key)} = {field("l", key)}' for key in keys)
    joins.append(f'LEFT JOIN {relation(right, table, "r")} ON {" AND ".join(match)}')
    for col in metadata.columns:
        if col.name in ignored:
            continue
        lval, rval = field('l', col.name), field('r', col.name)
        fields.append((col.name, lval, rval))
        if col.charset is not None:
            lval, rval = f'CAST({lval} AS BINARY)', f'CAST({rval} AS BINARY)'
        equality.append(f'({lval} <=> {rval})')
    marker = field('r', metadata.primary_key[0])
    different = f'{marker} IS NOT NULL AND NOT ({" AND ".join(equality) or "TRUE"})'
    return Join(' '.join(joins), f'{marker} IS NULL', different, tuple(fields))


def compare_table(cur, table: str, metadata: Table, *, natural: bool = False) -> bool:
    forward = build_join(table, metadata, natural=natural)
    reverse = build_join(table, metadata, natural=natural, reverse=True)
    cur.execute(forward.counts(compare_values=True))
    py_count, only_py, differing = cur.fetchone()
    cur.execute(reverse.counts(compare_values=False))
    go_count, only_go = cur.fetchone()
    label = 'natural key' if natural else 'primary key'
    print(
        f'{table} [{label}]: py={py_count} go={go_count} '
        f'only-in-py={only_py} only-in-go={only_go} differing={differing}',
        flush=True,
    )
    categories = (
        ('only-in-py', only_py, forward, False, False),
        ('only-in-go', only_go, reverse, False, True),
        ('differing', differing, forward, True, False),
    )
    for category, count, join, changed, swapped in categories:
        if count:
            cur.execute(join.samples(differing=changed, reverse=swapped))
            names = [col[0] for col in cur.description]
            for row in cur.fetchall():
                print(
                    f'  {category}: {json.dumps(dict(zip(names, row, strict=True)), default=str)}'
                )
    return py_count == go_count and not (only_py or only_go or differing)


def compare(cur, mode: str | None) -> bool:
    metadata = {}
    identical = True
    for table in TABLES:
        py, go = (read_table(cur, schema, table) for schema in SCHEMAS)
        if (
            {(col.name, col.data_type, col.charset) for col in py.columns}
            != {(col.name, col.data_type, col.charset) for col in go.columns}
            or py.primary_key != go.primary_key
            or excluded_columns(table, py) != excluded_columns(table, go)
        ):
            print(f'{table}: incompatible comparison columns or primary keys', file=sys.stderr)
            identical = False
        else:
            metadata[table] = py
    exclusions = [
        f'{table}.{name}'
        for table, schema in metadata.items()
        for name in sorted(excluded_columns(table, schema))
    ]
    print(
        f'ETL parity ({mode or "current snapshots"}); excluded: {", ".join(exclusions) or "none"}',
        flush=True,
    )

    strict = {table: compare_table(cur, table, schema) for table, schema in metadata.items()}
    identical &= all(strict.values())
    for table in CORPUS_TABLES:
        # Natural joins for child tables require their parent keys.
        parents = {parent for _, parent, _ in _REFERENCES.get(table, ())}
        if table in metadata and parents <= metadata.keys():
            natural_match = compare_table(cur, table, metadata[table], natural=True)
            if not strict[table] and natural_match:
                print(f'{table}: surrogate ID drift only')
            identical &= natural_match
    return identical


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    import pymysql

    try:
        options = database_options(os.environ)
        with (
            closing(
                pymysql.connect(
                    **options,
                    user=RW_USER,
                    password=os.environ['PARITY_DB_RW_PASSWORD'],
                    charset='utf8mb4',
                    ssl_disabled=True,
                )
            ) as conn,
            conn.cursor() as cur,
        ):
            return 0 if compare(cur, args.mode) else 1
    except (KeyError, ValueError, pymysql.MySQLError) as exc:
        print(f'ETL parity comparison failed: {exc}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
