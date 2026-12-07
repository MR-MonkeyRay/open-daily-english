# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Tests ETL YAML types, ranges, and connection settings."""

from __future__ import annotations

import datetime
import json
import pathlib
import re
import ssl
from typing import Any
from unittest import mock

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from pymysql import connections
import pytest

from ode_etl import config
from ode_etl import publisher
import run_etl


def test_default_config_path_uses_image_config_directory(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    original_is_dir = pathlib.Path.is_dir
    original_exists = pathlib.Path.exists
    expected = pathlib.Path('/etc/open-daily-english/etl.yaml')

    def image_config_dir_exists(path: pathlib.Path) -> bool:
        return path == expected.parent or original_is_dir(path)

    def config_file_exists(path: pathlib.Path) -> bool:
        return path != expected and original_exists(path)

    monkeypatch.setattr(pathlib.Path, 'is_dir', image_config_dir_exists)
    monkeypatch.setattr(pathlib.Path, 'exists', config_file_exists)

    path = config.default_config_path()
    assert path == expected
    with pytest.raises(config.ConfigError, match=f'ETL configuration file not found: {expected}'):
        config.load_config(path)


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
    with pytest.raises(config.ConfigError, match=re.escape(f'{section}.{key} must be {error}')):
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
        '  mode: incremental\n'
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
    assert cfg.etl.mode == 'incremental'
    assert cfg.etl.init_schema is False
    assert cfg.etl.verify_after_import is True
    assert cfg.etl.max_upstream_words == 1
    assert cfg.etl.max_upstream_examples == 2
    assert cfg.etl.kaikki_jsonl_path == pathlib.Path('/work/data/words.jsonl')
    assert cfg.etl.http_user_agent == 'Custom ETL'


@pytest.mark.parametrize(
    'literal',
    [
        'null',
        '123',
        '""',
        '"' + 'F' * 64 + '"',
        '"' + 'f' * 63 + '"',
        '"' + 'f' * 64 + ' "',
        '"' + 'g' * 64 + '"',
    ],
)
def test_config_rejects_invalid_manythings_digest(
    tmp_path: pathlib.Path,
    literal: str,
) -> None:
    path = tmp_path / 'etl.yaml'
    path.write_text(f'etl:\n  manythings_sha256: {literal}\n', encoding='utf-8')
    with pytest.raises(config.ConfigError, match=r'etl\.manythings_sha256'):
        config.load_config(path)


def test_config_loads_manythings_digest(tmp_path: pathlib.Path) -> None:
    path = tmp_path / 'etl.yaml'
    digest = 'd5' * 32
    path.write_text(f'etl:\n  manythings_sha256: "{digest}"\n', encoding='utf-8')
    assert config.load_config(path).etl.manythings_sha256 == digest


@pytest.mark.parametrize(
    ('secret', 'expected'),
    [
        ('密码', '密码'),
        (' secret \n', ' secret '),
        ('secret\r\n', 'secret'),
        ('secret\r\n\r\n', 'secret\r\n'),
        ('secret\r\n\n', 'secret\r\n'),
        ('sec\r\nret\r', 'sec\r\nret\r'),
    ],
)
def test_password_file_strips_one_trailing_newline(
    tmp_path: pathlib.Path, secret: str, expected: str
) -> None:
    password_file = tmp_path / 'password'
    password_file.write_bytes(secret.encode('utf-8'))
    path = tmp_path / 'etl.yaml'
    path.write_text(
        f'database:\n  password: ""\n  password_file: {json.dumps(str(password_file))}\n',
        encoding='utf-8',
    )

    assert config.load_config(path).database.password == expected


@pytest.mark.parametrize('secret', [b'', b'\n', b'\r\n', b'\xff', None])
def test_password_file_rejects_empty_or_unreadable_file(
    tmp_path: pathlib.Path, secret: bytes | None
) -> None:
    password_file = tmp_path / 'password'
    if secret is not None:
        password_file.write_bytes(secret)
    path = tmp_path / 'etl.yaml'
    path.write_text(
        f'database:\n  password_file: {json.dumps(str(password_file))}\n',
        encoding='utf-8',
    )

    with pytest.raises(
        config.ConfigError,
        match=rf'database\.password_file.*{re.escape(str(password_file))}',
    ):
        config.load_config(path)


@pytest.mark.parametrize(
    ('settings', 'key'),
    [
        ('password: "secret"\n  password_file: "secret.txt"', 'password_file'),
        ('password_file: false', 'password_file'),
        ('password_file: null', 'password_file'),
        ('tls: null', 'tls'),
        ('tls: false', 'tls'),
        ('tls: {mode: null}', 'tls.mode'),
        ('tls: {mode: false}', 'tls.mode'),
        ('tls: {mode: preferred}', 'tls.mode'),
        ('tls: {unknown: true}', 'tls.unknown'),
        ('tls: {mode: verify-full, ca_file: null}', 'tls.ca_file'),
        ('tls: {mode: verify-full, server_name: null}', 'tls.server_name'),
        ('tls: {mode: verify-full, ca_file: 123}', 'tls.ca_file'),
        ('tls: {mode: verify-full, server_name: 123}', 'tls.server_name'),
        ('tls: {ca_file: ""}', 'tls.ca_file'),
        ('tls: {mode: disabled, server_name: ""}', 'tls.server_name'),
        ('tls: {mode: skip-verify, ca_file: "ca.pem"}', 'tls.ca_file'),
        ('tls: {mode: skip-verify, server_name: "mysql.example.com"}', 'tls.server_name'),
    ],
)
def test_config_rejects_invalid_connection_settings(
    tmp_path: pathlib.Path, settings: str, key: str
) -> None:
    path = tmp_path / 'etl.yaml'
    path.write_text(f'database:\n  {settings}\n', encoding='utf-8')

    with pytest.raises(config.ConfigError, match=re.escape(f'database.{key}')):
        config.load_config(path)


@pytest.mark.parametrize(
    ('settings', 'verify_mode', 'check_hostname', 'server_name'),
    [
        ('mode: skip-verify', ssl.CERT_NONE, False, 'db.internal'),
        ('mode: verify-full', ssl.CERT_REQUIRED, True, 'db.internal'),
        (
            'mode: verify-full, server_name: mysql.example.com',
            ssl.CERT_REQUIRED,
            True,
            'mysql.example.com',
        ),
    ],
)
def test_tls_context_uses_expected_verification_and_name(
    tmp_path: pathlib.Path,
    settings: str,
    verify_mode: ssl.VerifyMode,
    check_hostname: bool,
    server_name: str,
) -> None:
    path = tmp_path / 'etl.yaml'
    path.write_text(
        f'database:\n  host: db.internal\n  tls: {{{settings}}}\n',
        encoding='utf-8',
    )
    with mock.patch.object(ssl.SSLContext, 'load_default_certs') as load_roots:
        database = config.load_config(path).database
    context = database.tls

    assert context is not None
    assert context.minimum_version == ssl.TLSVersion.TLSv1_2
    assert context.verify_mode == verify_mode
    assert context.check_hostname is check_hostname
    if check_hostname:
        load_roots.assert_called_once_with()
    else:
        load_roots.assert_not_called()

    sock = mock.Mock()
    with mock.patch.object(ssl.SSLSocket, '_create') as create_socket:
        context.wrap_socket(sock, server_hostname=database.host)
    create_socket.assert_called_once()
    assert create_socket.call_args.kwargs['server_hostname'] == server_name


@pytest.fixture
def ca_pem() -> bytes:
    signing_key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'Test CA')])
    now = datetime.datetime.now(datetime.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(signing_key.public_key())
        .serial_number(1)
        .not_valid_before(now)
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(signing_key, hashes.SHA256())
    )
    return certificate.public_bytes(serialization.Encoding.PEM)


def test_tls_loads_only_configured_ca(tmp_path: pathlib.Path, ca_pem: bytes) -> None:
    ca_file = tmp_path / 'ca.pem'
    ca_file.write_bytes(ca_pem)
    path = tmp_path / 'etl.yaml'
    path.write_text(
        f'database:\n  tls:\n    mode: verify-full\n    ca_file: {json.dumps(str(ca_file))}\n',
        encoding='utf-8',
    )

    context = config.load_config(path).database.tls

    assert context is not None
    assert context.get_ca_certs(binary_form=True) == [
        ssl.PEM_cert_to_DER_cert(ca_pem.decode('ascii'))
    ]


@pytest.mark.parametrize('content', [b'not a PEM certificate', b'', None])
def test_tls_rejects_unusable_ca_file(tmp_path: pathlib.Path, content: bytes | None) -> None:
    ca_file = tmp_path / 'ca.pem'
    if content is not None:
        ca_file.write_bytes(content)
    path = tmp_path / 'etl.yaml'
    path.write_text(
        f'database:\n  tls:\n    mode: verify-full\n    ca_file: {json.dumps(str(ca_file))}\n',
        encoding='utf-8',
    )

    with pytest.raises(
        config.ConfigError,
        match=rf'database\.tls\.ca_file.*{re.escape(str(ca_file))}',
    ):
        config.load_config(path)


@pytest.mark.parametrize('mode', [None, 'disabled', 'skip-verify', 'verify-full'])
def test_cli_passes_connection_options_to_pymysql(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch, mode: str | None
) -> None:
    password_file = tmp_path / 'password'
    password_file.write_bytes('密码\r\n'.encode())
    settings = f'database:\n  password_file: {json.dumps(str(password_file))}\n'
    if mode is not None:
        settings += f'  tls: {{mode: {mode}}}\n'
    path = tmp_path / 'etl.yaml'
    path.write_text(settings, encoding='utf-8')

    def deferred_connect(**kwargs: Any) -> mock.Mock:
        client = connections.Connection(defer_connect=True, **kwargs)
        assert client.password == '密码'.encode()
        if mode in {'skip-verify', 'verify-full'}:
            assert client.ssl
            assert isinstance(kwargs['ssl'], ssl.SSLContext)
            assert client.ctx is kwargs['ssl']
        else:
            assert not client.ssl
        return mock.Mock()

    connect = mock.Mock(side_effect=deferred_connect)
    monkeypatch.setattr(publisher.pymysql, 'connect', connect)
    monkeypatch.setattr(publisher, 'verify_database', mock.Mock(return_value={}))

    assert run_etl.main(['--config', str(path), '--verify-only']) == 0
    connect.assert_called_once()
