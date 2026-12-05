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

# Every default image tag in the Compose file must be the release version.
# shellcheck disable=SC2016  # The pattern matches a literal ${ODE_VERSION:-...} in the Compose file.
compose_tags="$(sed -n 's/^[[:space:]]*image:.*:\${ODE_VERSION:-\([^}]*\)}[[:space:]]*$/\1/p' deployments/docker-compose.yml)"
compose_images="$(grep -c '^[[:space:]]*image:' deployments/docker-compose.yml)"
if [[ "$(printf '%s\n' "${compose_tags}" | grep -c .)" -ne "${compose_images}" ]]; then
  # shellcheck disable=SC2016  # Prints the literal Compose interpolation syntax.
  printf 'Version mismatch: every image in deployments/docker-compose.yml must use ${ODE_VERSION:-%s}.\n' \
    "${release_version}" >&2
  exit 1
fi
while IFS= read -r tag; do
  check_version 'deployments/docker-compose.yml image tag' "${tag#v}"
done <<< "${compose_tags}"

printf 'Release version %s matches OpenAPI, web/package.json and the Compose image tags.\n' "${release_version}"
