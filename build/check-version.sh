#!/bin/bash
#
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
#
# Checks that the OpenAPI and npm release versions match the root VERSION file.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

release_version="$(tr -d '[:space:]' < VERSION)"
if [[ ! "${release_version}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  printf 'Invalid VERSION: "%s"; expected vMAJOR.MINOR.PATCH with an optional prerelease suffix.\n' \
    "${release_version}" >&2
  exit 1
fi
readonly expected="${release_version#v}"

#######################################
# Compares one manifest field with the unprefixed release version.
#######################################
check_version() {
  local field="$1"
  local actual="$2"
  if [[ "${actual}" != "${expected}" ]]; then
    printf 'Version mismatch: %s is "%s"; expected "%s" from VERSION.\n' \
      "${field}" "${actual}" "${expected}" >&2
    return 1
  fi
}

openapi_version="$(sed -n '/^info:[[:space:]]*$/,/^[^[:space:]#]/ s/^  version:[[:space:]]*//p' api/openapi.yaml)"
check_version 'api/openapi.yaml info.version' "${openapi_version}"

web_version="$(python3 -c 'import json, sys; print(json.load(sys.stdin).get("version", ""))' < web/package.json)"
check_version 'web/package.json version' "${web_version}"

printf 'Release version %s matches OpenAPI and web/package.json.\n' "${release_version}"
