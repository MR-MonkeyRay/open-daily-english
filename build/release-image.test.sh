#!/bin/bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only

set -euo pipefail

# shellcheck source=build/release-image.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-image.sh"

fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
GITHUB_OUTPUT="$fixture/output"
api=example.test/api
web=example.test/web

docker() {
  if [[ "$3" == create ]]; then
    echo "$5 $6" >> "$fixture/pushes"
    return
  fi
  local version
  case "$4" in
    "$api:probe") echo "$failure" >&2; return 1 ;;
    "$api:latest") version="$api_latest" ;;
    "$web:latest") version="$web_latest" ;;
    "$api":v*|"$web":v*) echo "sha256:${4##*:}"; return ;;
    *) return 2 ;;
  esac
  if [[ -z "$version" ]]; then
    echo "ERROR: $4: not found" >&2
    return 1
  fi
  printf 'sha256:%s\n%s\n%s\n' "${version%%/*}" "${version%%/*}" "${version##*/}"
}

[[ "$(image_digest "$api:v1.0.0")" == sha256:v1.0.0 ]]
failure="ERROR: $api:probe: not found"
missing="$(image_digest "$api:probe")"
[[ -z "$missing" ]]
for failure in \
  'ERROR: failed to authorize: 403 Forbidden' \
  "ERROR: $api:other: not found" \
  "ERROR: $api:probe: failed to fetch $api@sha256:child: not found" \
  'ERROR: config blob sha256:config: not found' \
  'ERROR: MANIFEST_UNKNOWN: child manifest missing' \
  'ERROR: NAME_UNKNOWN: unknown repository'; do
  if image_digest "$api:probe" 2>/dev/null; then
    echo "Misclassified as a missing tag: $failure" >&2
    exit 1
  fi
done

promote() {
  api_latest="$3"
  web_latest="$4"
  : > "$fixture/pushes"
  : > "$GITHUB_OUTPUT"
  promote_stable_images "$1" "$2" "$api" "$web"
}

# First release, retry after one tag moved, then retry after both moved.
can_promote_images false '' new
promote v1.0.0 '' '' ''
[[ "$(<"$fixture/pushes")" == "$api:latest $api@sha256:v1.0.0"$'\n'"$web:latest $web@sha256:v1.0.0" ]]
promote v1.10.0 v1.9.0 v1.10.0 v1.9.0
[[ "$(<"$fixture/pushes")" == "$web:latest $web@sha256:v1.10.0" ]]
promote v1.10.0 v1.9.0 v1.10.0 v1.10.0
[[ ! -s "$fixture/pushes" && ! -s "$GITHUB_OUTPUT" ]]

# The GitHub Release already existed when a repair stopped after the first tag.
can_promote_images false tagged tagged
if can_promote_images false tagged other || can_promote_images true tagged tagged; then
  echo 'A different commit or a prerelease must not reconcile latest.' >&2
  exit 1
fi
promote v1.10.0 v1.10.0 v1.10.0 v1.9.0
[[ "$(<"$fixture/pushes")" == "$web:latest $web@sha256:v1.10.0" && ! -s "$GITHUB_OUTPUT" ]]

# A complete or incomplete historical run cannot roll back either floating tag
# or make a historical GitHub Release the latest.
promote v1.9.0 v1.9.0 v1.10.0 v1.10.0
[[ ! -s "$fixture/pushes" && "$(<"$GITHUB_OUTPUT")" == historical=true ]]
promote v1.9.0 v1.8.0 v1.8.0 v1.10.0
[[ ! -s "$fixture/pushes" && "$(<"$GITHUB_OUTPUT")" == historical=true ]]
promote v1.9.0 v1.10.0 '' ''
[[ ! -s "$fixture/pushes" && "$(<"$GITHUB_OUTPUT")" == historical=true ]]
for labels in unknown v1.8.0/v1.10.0; do
  if promote v1.9.0 v1.8.0 v1.8.0 "$labels" 2>/dev/null; then
    echo "Ambiguous latest labels must block promotion: $labels" >&2
    exit 1
  fi
  [[ ! -s "$fixture/pushes" ]]
done
