#!/usr/bin/env bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
#
# Compare Python and Go ETL on one disposable MySQL/MariaDB server:
#   export PARITY_DATA_DIR=/absolute/path/to/cached-corpora
#   export PARITY_DB_ROOT_PASSWORD PARITY_DB_RW_PASSWORD  # already set in your shell
#   scripts/tools/etl_parity.sh
#
# WARNING: Drops and recreates ode_parity_py and ode_parity_go. Run only on a
# test server and do not run two copies against the same server. The schemas
# are left in place for inspection; private temporary configs/caches are removed.
#
# Install scripts/requirements.txt in the active Python environment and have
# the Go toolchain available (or point GO_ETL_CMD at a prebuilt binary).
# PARITY_DB_HOST defaults to 127.0.0.1, PARITY_DB_PORT to 3306, and
# PARITY_DB_ROOT_USER to root. Set both password variables (empty is allowed).
# The admin account must be able to grant schema privileges to the existing
# 'ode_etl_rw'@'%' account. Imports and comparisons use only that writer.
#
# PARITY_DATA_DIR must contain ecdict.csv, lemma.en.txt, cefrj.csv,
# octanove_c1c2.csv, cmn-eng.zip and cmn-eng.zip.etag.json. Keep these files
# unchanged while the test runs. ManyThings still revalidates over HTTPS;
# an HTTP 200 with a different ZIP body fails the run rather than comparing
# different inputs. PARITY_KAIKKI optionally points to a local .jsonl or
# .jsonl.gz file used only by full mode.
#
# Seed always runs first. PARITY_MODES defaults to 'incremental full';
# set it to the empty string to run only seed. Use a space-separated list
# of incremental/full modes. For each mode: Python, then Go, then comparison.
# PY_ETL_CMD defaults to 'python scripts/run_etl.py' and GO_ETL_CMD to
# 'go run ./cmd/ode-etl'. Overrides are whitespace-separated argv, not shell
# expressions; use a wrapper executable for complex arguments. Commands run
# from the repo root; relative input paths resolve from the caller's directory.
# Use a prebuilt Go binary to measure the ETL without go run compilation costs.
# Report timings go to stderr; stdout shows the ETL JSON and parity reports.

set -euo pipefail
umask 077

: "${PARITY_DATA_DIR:?set PARITY_DATA_DIR to the upstream cache directory}"
: "${PARITY_DB_ROOT_PASSWORD?set PARITY_DB_ROOT_PASSWORD}"
: "${PARITY_DB_RW_PASSWORD?set PARITY_DB_RW_PASSWORD}"
export PARITY_DB_ROOT_PASSWORD PARITY_DB_RW_PASSWORD

die() { printf '%s\n' "$*" >&2; exit 2; }
caller_dir=$PWD
repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)

read -r -a extra_modes <<< "${PARITY_MODES-incremental full}"
for mode in "${extra_modes[@]}"; do
    case "$mode" in
        incremental|full) ;;
        *) die "Invalid PARITY_MODES entry: $mode (expected incremental or full)" ;;
    esac
done

read -r -a py_cmd <<< "${PY_ETL_CMD-python scripts/run_etl.py}"
read -r -a go_cmd <<< "${GO_ETL_CMD-go run ./cmd/ode-etl}"
(( ${#py_cmd[@]} )) || die 'PY_ETL_CMD is empty'
(( ${#go_cmd[@]} )) || die 'GO_ETL_CMD is empty'

data_dir=$(cd -- "$PARITY_DATA_DIR" && pwd)
for file in ecdict.csv lemma.en.txt cefrj.csv octanove_c1c2.csv cmn-eng.zip cmn-eng.zip.etag.json; do
    [[ -f "$data_dir/$file" && -r "$data_dir/$file" ]] || die "Missing cache file: $data_dir/$file"
done
kaikki=${PARITY_KAIKKI-}
if [[ -n "$kaikki" ]]; then
    [[ "$kaikki" == /* ]] || kaikki="$caller_dir/$kaikki"
    [[ -f "$kaikki" && -r "$kaikki" ]] || die "Cannot read PARITY_KAIKKI: $kaikki"
fi

work_dir=$(mktemp -d)
work_dir=$(cd -- "$work_dir" && pwd)
trap 'rm -rf -- "$work_dir"' EXIT
for impl in py go; do
    mkdir -- "$work_dir/$impl"
    cp -RL -- "$data_dir" "$work_dir/$impl/data"
done
cd -- "$repo_root"
command -v -- "${py_cmd[0]}" >/dev/null || die "Command not found: ${py_cmd[0]}"
command -v -- "${go_cmd[0]}" >/dev/null || die "Command not found: ${go_cmd[0]}"

# Generate both configs before resetting the test schemas. Root credentials
# stay out of both configs and all later ETL/comparator subprocesses.
PYTHONPATH="scripts/tools${PYTHONPATH:+:$PYTHONPATH}" python - "$work_dir" "$kaikki" <<'PY'
from contextlib import closing
import hashlib
import os
from pathlib import Path
import sys

import pymysql
import yaml

from etl_parity_compare import RW_USER, SCHEMAS, database_options, ident

work_dir, kaikki = Path(sys.argv[1]), sys.argv[2]
options = database_options(os.environ)
with (work_dir / 'py' / 'data' / 'cmn-eng.zip').open('rb') as fh:
    zip_digest = hashlib.file_digest(fh, 'sha256').hexdigest()

for impl, schema in zip(('py', 'go'), SCHEMAS, strict=True):
    folder = work_dir / impl
    etl = {
        'mode': 'seed',
        'init_schema': True,
        'verify_after_import': True,
        'data_dir': str(folder / 'data'),
        'manythings_sha256': zip_digest,
    }
    if kaikki:
        etl['kaikki_jsonl_path'] = kaikki
    config = {
        'database': {
            **options, 'name': schema, 'user': RW_USER,
            'password': os.environ['PARITY_DB_RW_PASSWORD'],
        },
        'etl': etl,
    }
    (folder / 'etl.yaml').write_text(yaml.safe_dump(config), encoding='utf-8')

with (
    closing(pymysql.connect(
        **options, user=os.environ.get('PARITY_DB_ROOT_USER', 'root'),
        password=os.environ['PARITY_DB_ROOT_PASSWORD'], charset='utf8mb4',
        ssl_disabled=True, autocommit=True,
    )) as conn,
    conn.cursor() as cur,
):
    cur.execute("SHOW VARIABLES WHERE Variable_name = 'partial_revokes'")
    partial_revokes = cur.fetchone()
    literal_grants = partial_revokes is not None and partial_revokes[1] == 'ON'
    # Require the existing account even on servers where GRANT can create it.
    cur.execute("SHOW GRANTS FOR 'ode_etl_rw'@'%'")
    for schema in SCHEMAS:
        db = ident(schema)
        grant_db = db if literal_grants else ident(schema.replace('_', r'\_'))
        cur.execute(f'DROP DATABASE IF EXISTS {db}')
        cur.execute(f'CREATE DATABASE {db} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci')
        cur.execute(f"""
            CREATE TABLE {db}.daily_editions (
                edition_date DATE NOT NULL PRIMARY KEY,
                word_id INT UNSIGNED NOT NULL,
                quote_id INT UNSIGNED NOT NULL,
                server_tz VARCHAR(64) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_word (word_id),
                KEY idx_quote (quote_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        """)
        cur.execute(
            f'GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER '
            f"ON {grant_db}.* TO 'ode_etl_rw'@'%'"
        )
PY
unset PARITY_DB_ROOT_PASSWORD PARITY_DB_ROOT_USER

timer=()
if [[ -x /usr/bin/time ]] && /usr/bin/time -v true >/dev/null 2>&1; then
    timer=(/usr/bin/time -v)
fi

run_etl() {
    local impl=$1 mode=$2
    shift 2
    local result="$work_dir/$impl/result.json"
    printf '\n--- %s / %s ---\n' "$impl" "$mode" >&2
    if (( ${#timer[@]} )); then
        "${timer[@]}" "$@" --config "$work_dir/$impl/etl.yaml" --mode "$mode" --force >"$result"
    else
        time "$@" --config "$work_dir/$impl/etl.yaml" --mode "$mode" --force >"$result"
    fi
    python -m json.tool "$result"
}

status=0
for mode in seed "${extra_modes[@]}"; do
    run_etl py "$mode" "${py_cmd[@]}"
    run_etl go "$mode" "${go_cmd[@]}"
    if python scripts/tools/etl_parity_compare.py --mode "$mode"; then
        :
    else
        rc=$?
        (( rc == 1 )) || exit "$rc"
        status=1
    fi
done
exit "$status"
