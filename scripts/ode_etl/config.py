# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""YAML configuration loader and validator for the `etl-worker` batch job."""

from __future__ import annotations

import dataclasses
import pathlib
from typing import Any

import yaml

VALID_MODES = frozenset({'seed', 'incremental', 'full'})
ROOT_FIELD_TYPES = {'database': dict, 'etl': dict}
DB_FIELD_TYPES = {
    'host': str,
    'port': int,
    'name': str,
    'user': str,
    'password': str,
}
ETL_FIELD_TYPES = {
    'mode': str,
    'data_dir': str,
    'init_schema': bool,
    'verify_after_import': bool,
    'max_upstream_words': int,
    'max_upstream_examples': int,
    'kaikki_jsonl_path': str,
    'http_user_agent': str,
}
_TYPE_LABELS = {dict: 'a mapping', str: 'a string', int: 'an integer', bool: 'a boolean'}


class ConfigError(ValueError):
    """Raised when an ETL YAML configuration file is invalid."""


@dataclasses.dataclass(frozen=True)
class DatabaseSettings:
    """External MySQL / MariaDB writer connection settings."""

    host: str = '127.0.0.1'
    port: int = 3306
    name: str = 'open_daily_english'
    user: str = 'ode_etl_rw'
    password: str = ''


@dataclasses.dataclass(frozen=True)
class JobSettings:
    """Batch ETL execution parameters."""

    mode: str = 'seed'
    data_dir: pathlib.Path = pathlib.Path('/work/data')
    init_schema: bool = True
    verify_after_import: bool = True
    max_upstream_words: int | None = None
    max_upstream_examples: int | None = None
    kaikki_jsonl_path: pathlib.Path | None = None
    http_user_agent: str | None = None


@dataclasses.dataclass(frozen=True)
class EtlConfig:
    """Top-level validated YAML configuration for `etl-worker`."""

    database: DatabaseSettings = dataclasses.field(
        default_factory=DatabaseSettings
    )
    etl: JobSettings = dataclasses.field(default_factory=JobSettings)


def default_config_path() -> pathlib.Path:
    """Resolves the default YAML configuration file path."""
    container_path = pathlib.Path('/etc/open-daily-english/etl.yaml')
    if container_path.exists():
        return container_path
    repo_root = pathlib.Path(__file__).resolve().parent.parent.parent
    active_deploy = repo_root / 'deployments' / 'configs' / 'etl.yaml'
    if active_deploy.exists():
        return active_deploy
    return repo_root / 'deployments' / 'configs' / 'etl.example.yaml'


def _validate_section(
    section_name: str,
    mapping: dict[str, Any],
    field_types: dict[str, type],
) -> None:
    prefix = f'{section_name}.' if section_name else ''
    unknown = mapping.keys() - field_types.keys()
    if unknown:
        joined = ', '.join(sorted(f'{prefix}{key}' for key in unknown))
        raise ConfigError(f'Unknown configuration keys: {joined}')
    null_keys = sorted(k for k, v in mapping.items() if v is None)
    if null_keys:
        joined_null = ', '.join(f'{prefix}{key}' for key in null_keys)
        raise ConfigError(
            f'Configuration fields must not be null ({joined_null}); '
            'comment out unused optional keys instead'
        )
    for key, value in mapping.items():
        expected = field_types[key]
        if type(value) is not expected:
            raise ConfigError(
                f'{prefix}{key} must be {_TYPE_LABELS[expected]}, '
                f'got {type(value).__name__}'
            )


def load_config(path: pathlib.Path) -> EtlConfig:
    """Loads and strictly validates an `EtlConfig` from `path`."""
    if not path.exists():
        raise ConfigError(f'ETL configuration file not found: {path}')

    try:
        raw = yaml.safe_load(path.read_text(encoding='utf-8'))
    except (OSError, UnicodeError, yaml.YAMLError) as exc:
        raise ConfigError(f'Invalid ETL configuration file: {path}') from exc
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ConfigError('Top-level YAML root must be a mapping')

    _validate_section('', raw, ROOT_FIELD_TYPES)

    db_raw = raw.get('database', {})
    _validate_section('database', db_raw, DB_FIELD_TYPES)

    db_port = db_raw.get('port', 3306)
    if db_port < 1 or db_port > 65535:
        raise ConfigError(f'database.port out of range: {db_port}')

    db_host = db_raw.get('host', '127.0.0.1').strip()
    db_name = db_raw.get('name', 'open_daily_english').strip()
    db_user = db_raw.get('user', 'ode_etl_rw').strip()
    for key, value in (('host', db_host), ('name', db_name), ('user', db_user)):
        if not value:
            raise ConfigError(f'database.{key} must be non-empty')

    db_cfg = DatabaseSettings(
        host=db_host,
        port=db_port,
        name=db_name,
        user=db_user,
        password=db_raw.get('password', ''),
    )

    etl_raw = raw.get('etl', {})
    _validate_section('etl', etl_raw, ETL_FIELD_TYPES)

    mode = etl_raw.get('mode', 'seed').strip()
    if mode not in VALID_MODES:
        raise ConfigError(
            f'Unsupported etl.mode {mode!r}; expected {sorted(VALID_MODES)}'
        )

    kaikki_raw = etl_raw.get('kaikki_jsonl_path')
    max_words = etl_raw.get('max_upstream_words')
    max_examples = etl_raw.get('max_upstream_examples')
    for key, limit in (
        ('max_upstream_words', max_words),
        ('max_upstream_examples', max_examples),
    ):
        if limit is not None and limit <= 0:
            raise ConfigError(f'etl.{key} must be a positive integer')

    job_cfg = JobSettings(
        mode=mode,
        data_dir=pathlib.Path(etl_raw.get('data_dir', '/work/data')),
        init_schema=etl_raw.get('init_schema', True),
        verify_after_import=etl_raw.get('verify_after_import', True),
        max_upstream_words=max_words,
        max_upstream_examples=max_examples,
        kaikki_jsonl_path=pathlib.Path(kaikki_raw) if kaikki_raw else None,
        http_user_agent=(
            etl_raw['http_user_agent'].strip()
            if etl_raw.get('http_user_agent')
            else None
        ),
    )

    return EtlConfig(database=db_cfg, etl=job_cfg)
