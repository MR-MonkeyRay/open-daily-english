# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Tests ETL YAML types, ranges, and connection settings."""

from __future__ import annotations

import pathlib
import re

import pytest

from ode_etl import config


@pytest.mark.parametrize(
    ('section', 'key', 'literal', 'error'),
    [
        ('database', 'host', '123', 'a string, got int'),
        ('database', 'name', 'false', 'a string, got bool'),
        ('database', 'user', '[]', 'a string, got list'),
        ('database', 'password', '123', 'a string, got int'),
        ('database', 'port', '"3306x"', 'an integer, got str'),
        ('database', 'port', '"3306"', 'an integer, got str'),
        ('database', 'port', 'true', 'an integer, got bool'),
        ('database', 'port', '3306.0', 'an integer, got float'),
        ('etl', 'mode', '123', 'a string, got int'),
        ('etl', 'data_dir', '{}', 'a string, got dict'),
        ('etl', 'kaikki_jsonl_path', 'false', 'a string, got bool'),
        ('etl', 'http_user_agent', 'false', 'a string, got bool'),
        ('etl', 'init_schema', '"false"', 'a boolean, got str'),
        ('etl', 'verify_after_import', '0', 'a boolean, got int'),
        ('etl', 'max_upstream_words', '"10"', 'an integer, got str'),
        ('etl', 'max_upstream_examples', 'true', 'an integer, got bool'),
    ],
)
def test_config_requires_yaml_types(
    tmp_path: pathlib.Path, section: str, key: str, literal: str, error: str
) -> None:
    path = tmp_path / 'etl.yaml'
    path.write_text(f'{section}:\n  {key}: {literal}\n', encoding='utf-8')
    with pytest.raises(
        config.ConfigError, match=re.escape(f'{section}.{key} must be {error}')
    ):
        config.load_config(path)


@pytest.mark.parametrize(
    ('section', 'key', 'value'),
    [
        ('database', 'port', 0),
        ('database', 'port', 65536),
        ('etl', 'max_upstream_words', 0),
        ('etl', 'max_upstream_words', -1),
        ('etl', 'max_upstream_examples', 0),
        ('etl', 'max_upstream_examples', -1),
    ],
)
def test_config_rejects_out_of_range_integers(
    tmp_path: pathlib.Path, section: str, key: str, value: int
) -> None:
    path = tmp_path / 'etl.yaml'
    path.write_text(f'{section}:\n  {key}: {value}\n', encoding='utf-8')
    with pytest.raises(config.ConfigError, match=re.escape(f'{section}.{key}')):
        config.load_config(path)


def test_config_preserves_valid_values(tmp_path: pathlib.Path) -> None:
    path = tmp_path / 'etl.yaml'
    path.write_text(
        'database:\n'
        '  port: 65535\n'
        '  password: "  123  "\n'
        'etl:\n'
        '  mode: full\n'
        '  init_schema: false\n'
        '  verify_after_import: true\n'
        '  max_upstream_words: 1\n'
        '  max_upstream_examples: 2\n'
        '  kaikki_jsonl_path: "/work/data/words.jsonl"\n'
        '  http_user_agent: "  Custom ETL  "\n',
        encoding='utf-8',
    )

    cfg = config.load_config(path)

    assert cfg.database.port == 65535
    assert cfg.database.password == '  123  '
    assert cfg.etl.mode == 'full'
    assert cfg.etl.init_schema is False
    assert cfg.etl.verify_after_import is True
    assert cfg.etl.max_upstream_words == 1
    assert cfg.etl.max_upstream_examples == 2
    assert cfg.etl.kaikki_jsonl_path == pathlib.Path('/work/data/words.jsonl')
    assert cfg.etl.http_user_agent == 'Custom ETL'
