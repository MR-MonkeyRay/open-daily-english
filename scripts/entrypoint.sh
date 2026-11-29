#!/bin/bash
#
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
#
# Run-to-completion entrypoint for the containerized etl-worker job.

set -euo pipefail

readonly DEFAULT_CONFIG_PATH="/etc/open-daily-english/etl.yaml"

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
# Executes the YAML-configured ETL pipeline.
# Globals:
#   DEFAULT_CONFIG_PATH
# Arguments:
#   Optional CLI flags forwarded to run_etl.py (e.g. --config /path/to/etl.yaml).
# Returns:
#   0 on success, non-zero on failure.
#######################################
main() {
  echo "[etl-worker] Starting YAML-configured batch ETL job..."
  if [[ $# -eq 0 ]]; then
    if ! python3 /app/run_etl.py --config "${DEFAULT_CONFIG_PATH}"; then
      err "run_etl.py failed with default config ${DEFAULT_CONFIG_PATH}"
      return 1
    fi
  else
    if ! python3 /app/run_etl.py "$@"; then
      err "run_etl.py failed"
      return 1
    fi
  fi
  echo "[etl-worker] Completed cleanly; exiting container to release memory."
}

main "$@"
