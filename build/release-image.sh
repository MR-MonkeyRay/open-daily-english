#!/bin/bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only

# Print the registry digest, or nothing if the manifest does not exist.
image_digest() {
  local result
  if result="$(docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}' 2>&1)"; then
    echo "${result}"
  else
    # Only a missing manifest allows a push; never rebuild after a failed
    # auth, network, or registry check.
    case "${result}" in
      *': not found'|*'MANIFEST_UNKNOWN: '*|*'NAME_UNKNOWN: '*) return 0 ;;
      *) echo "${result}" >&2; return 1 ;;
    esac
  fi
}
