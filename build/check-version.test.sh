#!/bin/bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{api,build,deployments,docs,web}
cp VERSION "$fixture/"
cp api/openapi.yaml "$fixture/api/"
cp build/check-version.sh "$fixture/build/"
cp deployments/docker-compose.yml "$fixture/deployments/"
cp docs/api.md "$fixture/docs/"
cp web/package{,-lock}.json "$fixture/web/"
cd "$fixture"

expect_mismatch() {
  local field="$1" output
  if output="$(bash build/check-version.sh 2>&1)"; then
    printf 'Expected version mismatch in %s.\n' "$field" >&2
    return 1
  fi
  if [[ "$output" != *"Version mismatch: $field"* ]]; then
    printf '%s\n' "$output" >&2
    return 1
  fi
}

version="$(tr -d '[:space:]' < VERSION)"
for quote in '"' "'"; do
  printf 'info:\n  version: %s%s%s  \n' "$quote" "${version#v}" "$quote" > api/openapi.yaml
  bash build/check-version.sh
done

cp web/package-lock.json original-lock.json
for field in root workspace; do
  node - "$field" <<'JS'
const fs = require('node:fs');
const path = './web/package-lock.json';
const lock = require(path);
const entry = process.argv[2] === 'root' ? lock : lock.packages[''];
entry.version += '-mismatch';
fs.writeFileSync(path, JSON.stringify(lock));
JS
  expect_mismatch 'web/package-lock.json'
  cp original-lock.json web/package-lock.json
done

# shellcheck disable=SC2016  # Write the Markdown backticks literally.
printf '本文档定义 Open Daily English **`%s-mismatch`** 的公共 HTTP API 契约。\n' "$version" > docs/api.md
expect_mismatch 'docs/api.md'
