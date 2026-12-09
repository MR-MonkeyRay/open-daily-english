#!/bin/bash
#
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
#
# Checks OpenAPI, web manifests, and API docs against VERSION, and that every Compose image
# defaults to the latest tag while staying overridable through ODE_VERSION.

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

openapi_version="$(sed -n '/^info:[[:space:]]*$/,/^[^[:space:]#]/ {
  /^  version:[[:space:]]*/ {
    s/^  version:[[:space:]]*//
    s/[[:space:]]*$//
    p
  }
}' api/openapi.yaml)"
case "${openapi_version}" in
  \"*\")
    openapi_version="${openapi_version#\"}"
    openapi_version="${openapi_version%\"}"
    ;;
  \'*\')
    openapi_version="${openapi_version#\'}"
    openapi_version="${openapi_version%\'}"
    ;;
esac
check_version 'api/openapi.yaml info.version' "${openapi_version}"

web_version="$(node -p 'require("./web/package.json").version ?? ""')"
check_version 'web/package.json version' "${web_version}"
lock_version="$(node -p 'require("./web/package-lock.json").version ?? ""')"
check_version 'web/package-lock.json version' "${lock_version}"
lock_root_version="$(node -p 'require("./web/package-lock.json").packages?.[""]?.version ?? ""')"
check_version 'web/package-lock.json packages[""].version' "${lock_root_version}"

# shellcheck disable=SC2016  # Match the Markdown backticks literally.
docs_version="$(sed -n 's/^本文档定义 Open Daily English \*\*`v\([^`]*\)`\*\*.*/\1/p' docs/api.md)"
check_version 'docs/api.md public API version' "${docs_version}"

# Every Compose image tracks the latest release by default; ODE_VERSION pins one.
# shellcheck disable=SC2016  # The pattern matches a literal ${ODE_VERSION:-latest} in the Compose file.
compose_latest="$(grep -c '^[[:space:]]*image:.*:\${ODE_VERSION:-latest}[[:space:]]*$' deployments/docker-compose.yml || true)"
compose_images="$(grep -c '^[[:space:]]*image:' deployments/docker-compose.yml)"
if [[ "${compose_latest}" -ne "${compose_images}" ]]; then
  # shellcheck disable=SC2016  # Prints the literal Compose interpolation syntax.
  printf 'Every image in deployments/docker-compose.yml must use ${ODE_VERSION:-latest}.\n' >&2
  exit 1
fi

printf 'Release version %s matches OpenAPI, web manifests, and API docs; Compose images default to latest.\n' "${release_version}"
