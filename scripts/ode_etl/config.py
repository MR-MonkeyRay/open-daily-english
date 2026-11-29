# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""YAML configuration loader and validator for the `etl-worker` batch job."""

from __future__ import annotations

import dataclasses
import pathlib
from typing import Any

import yaml

VALID_MODES = frozenset({'seed', 'incremental', 'full'})
ALLOWED_ROOT_KEYS = frozenset({'database', 'etl'})
ALLOWED_DB_KEYS = frozenset({'host', 'port', 'name', 'user', 'password'})
ALLOWED_ETL_KEYS = frozenset({
    'mode',
    'data_dir',
    'init_schema',
    'verify_after_import',
    'max_upstream_words',
    'max_upstream_examples',
    'kaikki_jsonl_path',
    'http_user_agent',
})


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


def _validate_section_keys_and_non_null(
    section_name: str,
    mapping: dict[str, Any],
    allowed: frozenset[str],
) -> None:
    unknown = set(mapping.keys()) - allowed
    if unknown:
        joined = ', '.join(sorted(unknown))
        raise ConfigError(f'Unknown keys in {section_name}: {joined}')
    null_keys = sorted(k for k, v in mapping.items() if v is None)
    if null_keys:
        joined_null = ', '.join(f'{section_name}.{k}' for k in null_keys)
        raise ConfigError(
            f'Configuration fields must not be null ({joined_null}); '
            'comment out unused optional keys instead'
        )


def load_config(path: pathlib.Path) -> EtlConfig:
    """Loads and strictly validates an `EtlConfig` from `path`."""
    if not path.exists():
        raise ConfigError(f'ETL configuration file not found: {path}')

    raw = yaml.safe_load(path.read_text(encoding='utf-8'))
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ConfigError('Top-level YAML root must be a mapping')

    _validate_section_keys_and_non_null('root', raw, ALLOWED_ROOT_KEYS)

    db_raw = raw.get('database', {})
    if not isinstance(db_raw, dict):
        raise ConfigError('database section must be a mapping')
    _validate_section_keys_and_non_null('database', db_raw, ALLOWED_DB_KEYS)

    db_port = int(db_raw.get('port', 3306))
    if db_port < 1 or db_port > 65535:
        raise ConfigError(f'database.port out of range: {db_port}')

    db_host = str(db_raw.get('host', '127.0.0.1')).strip()
    db_name = str(db_raw.get('name', 'open_daily_english')).strip()
    db_user = str(db_raw.get('user', 'ode_etl_rw')).strip()
    if not db_host or not db_name or not db_user:
        raise ConfigError(
            'database.host, database.name, and database.user must be non-empty'
        )

    db_cfg = DatabaseSettings(
        host=db_host,
        port=db_port,
        name=db_name,
        user=db_user,
        password=str(db_raw.get('password', '')),
    )

    etl_raw = raw.get('etl', {})
    if not isinstance(etl_raw, dict):
        raise ConfigError('etl section must be a mapping')
    _validate_section_keys_and_non_null('etl', etl_raw, ALLOWED_ETL_KEYS)

    mode = str(etl_raw.get('mode', 'seed')).strip()
    if mode not in VALID_MODES:
        raise ConfigError(
            f'Unsupported etl.mode {mode!r}; expected {sorted(VALID_MODES)}'
        )

    kaikki_raw = etl_raw.get('kaikki_jsonl_path')
    kaikki_path = pathlib.Path(str(kaikki_raw)) if kaikki_raw else None

    max_words = etl_raw.get('max_upstream_words')
    max_examples = etl_raw.get('max_upstream_examples')

    job_cfg = JobSettings(
        mode=mode,
        data_dir=pathlib.Path(str(etl_raw.get('data_dir', '/work/data'))),
        init_schema=bool(etl_raw.get('init_schema', True)),
        verify_after_import=bool(etl_raw.get('verify_after_import', True)),
        max_upstream_words=int(max_words) if max_words is not None else None,
        max_upstream_examples=(
            int(max_examples) if max_examples is not None else None
        ),
        kaikki_jsonl_path=kaikki_path,
        http_user_agent=(
            str(etl_raw['http_user_agent']).strip()
            if etl_raw.get('http_user_agent')
            else None
        ),
    )

    return EtlConfig(database=db_cfg, etl=job_cfg)
