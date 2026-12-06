# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""YAML configuration loader and validator for the `etl-worker` batch job."""

from __future__ import annotations

import dataclasses
import pathlib
import re
import socket
import ssl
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
    'password_file': str,
    'tls': dict,
}
TLS_FIELD_TYPES = {'mode': str, 'ca_file': str, 'server_name': str}
ETL_FIELD_TYPES = {
    'mode': str,
    'data_dir': str,
    'init_schema': bool,
    'verify_after_import': bool,
    'max_upstream_words': int,
    'max_upstream_examples': int,
    'kaikki_jsonl_path': str,
    'http_user_agent': str,
    'manythings_sha256': str,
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
    password_file: str = ''
    tls: ssl.SSLContext | None = None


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
    manythings_sha256: str | None = None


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


def _load_password(password: str, password_file: str) -> str:
    if not password_file:
        return password
    if password:
        raise ConfigError(
            'database.password and database.password_file cannot both be set'
        )
    try:
        password = pathlib.Path(password_file).read_bytes().decode('utf-8')
    except (OSError, ValueError) as exc:
        raise ConfigError(
            f'Cannot read database.password_file {password_file!r}'
        ) from exc
    if password.endswith('\r\n'):
        password = password[:-2]
    elif password.endswith('\n'):
        password = password[:-1]
    if not password:
        raise ConfigError(f'database.password_file {password_file!r} is empty')
    return password


class _ServerNameContext(ssl.SSLContext):
    """Uses the certificate name even when PyMySQL connects to another host."""

    def __new__(cls, server_name: str) -> _ServerNameContext:
        context = super().__new__(cls, ssl.PROTOCOL_TLS_CLIENT)
        context._server_name = server_name
        return context

    def wrap_socket(
        self,
        sock: socket.socket,
        server_side: bool = False,
        do_handshake_on_connect: bool = True,
        suppress_ragged_eofs: bool = True,
        server_hostname: str | None = None,
        session: ssl.SSLSession | None = None,
    ) -> ssl.SSLSocket:
        """Wraps the socket using the configured name for TLS identity checks."""
        return super().wrap_socket(
            sock,
            server_side=server_side,
            do_handshake_on_connect=do_handshake_on_connect,
            suppress_ragged_eofs=suppress_ragged_eofs,
            server_hostname=self._server_name,
            session=session,
        )


def _load_tls(tls_raw: dict[str, Any]) -> ssl.SSLContext | None:
    _validate_section('database.tls', tls_raw, TLS_FIELD_TYPES)
    mode = tls_raw.get('mode', 'disabled')
    if mode not in {'disabled', 'skip-verify', 'verify-full'}:
        raise ConfigError(
            f'Invalid database.tls.mode {mode!r}: '
            'use disabled, skip-verify, or verify-full'
        )
    if mode != 'verify-full':
        for key in ('ca_file', 'server_name'):
            if key in tls_raw:
                raise ConfigError(
                    f'database.tls.{key} requires database.tls.mode verify-full'
                )
    if mode == 'disabled':
        return None

    server_name = tls_raw.get('server_name')
    # PyMySQL supplies the connection host to wrap_socket by default.
    context = (
        _ServerNameContext(server_name)
        if server_name
        else ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    )
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    if mode == 'skip-verify':
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    else:
        ca_file = tls_raw.get('ca_file')
        if ca_file:
            try:
                context.load_verify_locations(cafile=ca_file)
            except (OSError, ValueError) as exc:
                raise ConfigError(
                    f'Cannot load PEM certificates from database.tls.ca_file {ca_file!r}'
                ) from exc
            if not context.cert_store_stats()['x509']:
                raise ConfigError(
                    f'database.tls.ca_file {ca_file!r} contains no PEM certificates'
                )
        else:
            context.load_default_certs()
    return context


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

    password_file = db_raw.get('password_file', '')
    db_cfg = DatabaseSettings(
        host=db_host,
        port=db_port,
        name=db_name,
        user=db_user,
        password=_load_password(db_raw.get('password', ''), password_file),
        password_file=password_file,
        tls=_load_tls(db_raw.get('tls', {})),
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

    manythings_sha256 = etl_raw.get('manythings_sha256')
    if manythings_sha256 is not None and not re.fullmatch(r'[0-9a-f]{64}', manythings_sha256):
        raise ConfigError('etl.manythings_sha256 must be 64 lowercase hexadecimal characters')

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
        manythings_sha256=manythings_sha256,
    )

    return EtlConfig(database=db_cfg, etl=job_cfg)
