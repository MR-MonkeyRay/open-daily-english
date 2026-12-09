#!/bin/bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only

set -euo pipefail

# shellcheck source=build/release-image.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-image.sh"

docker() {
  case "$4" in
    example.test/api:existing) echo 'sha256:example' ;;
    example.test/api:missing) echo "ERROR: $4: not found" >&2; return 1 ;;
    example.test/api:denied) echo 'ERROR: failed to authorize: 403 Forbidden' >&2; return 1 ;;
    *) return 2 ;;
  esac
}

[[ "$(image_digest example.test/api:existing)" == sha256:example ]]
[[ -z "$(image_digest example.test/api:missing)" ]]
if image_digest example.test/api:denied 2>/dev/null; then
  echo 'An authorization failure must not be classified as an absent image.' >&2
  exit 1
fi
