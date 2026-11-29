#!/bin/bash
#
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
#
# Run-to-completion entrypoint for the containerized etl-worker job.

set -euo pipefail

readonly DEFAULT_ETL_MODE="seed"
readonly DEFAULT_DATA_DIR="/work/data"

#######################################
# Writes a timestamped error message to STDERR.
# Globals:
#   None
# Arguments:
#   Error message text.
# Outputs:
#   Writes formatted log line to STDERR.
#######################################
err() {
  echo "[$(date +'%Y-%m-%dT%H:%M:%S%z')]: $*" >&2
}

#######################################
# Executes the ETL ingestion pipeline and post-import verification.
# Globals:
#   ETL_MODE
#   ETL_DATA_DIR
#   DB_USER
#   DB_PASS
#   DB_ETL_WRITER_USER
#   DB_ETL_WRITER_PASS
# Arguments:
#   Optional CLI flags forwarded to run_etl.py.
# Returns:
#   0 on success, non-zero on failure.
#######################################
main() {
  local mode="${ETL_MODE:-${DEFAULT_ETL_MODE}}"
  local data_dir="${ETL_DATA_DIR:-${DEFAULT_DATA_DIR}}"
  local verify_user="${DB_USER:-${DB_ETL_WRITER_USER:-ode_etl_rw}}"
  local verify_pass="${DB_PASS:-${DB_ETL_WRITER_PASS:-}}"

  echo "[etl-worker] Starting batch ETL job (mode=${mode})..."
  if ! python3 /app/run_etl.py --mode "${mode}" --data-dir "${data_dir}" "$@"; then
    err "run_etl.py failed for mode=${mode}"
    return 1
  fi

  echo "[etl-worker] Running post-import verification..."
  if ! DB_USER="${verify_user}" DB_PASS="${verify_pass}" python3 /app/verify_import.py; then
    err "verify_import.py detected integrity violation"
    return 1
  fi

  echo "[etl-worker] Completed cleanly; exiting container to release memory."
}

main "$@"
