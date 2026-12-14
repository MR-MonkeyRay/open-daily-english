#!/bin/bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only

# Only the requested tag may be absent. Buildx also fetches child manifests
# and config blobs; a missing child must never authorize a replacement push.
inspect_image() {
  local result
  if result="$(docker buildx imagetools inspect "$1" --format "$2" 2>&1)"; then
    if [[ -z "$result" ]]; then
      echo "Empty inspection result for $1" >&2
      return 1
    fi
    printf '%s\n' "$result"
  elif [[ "$result" != "ERROR: $1: not found" && "$result" != "$1: not found" ]]; then
    printf '%s\n' "$result" >&2
    return 1
  fi
}

image_digest() {
  inspect_image "$1" '{{.Manifest.Digest}}'
}

# Even a complete release may need to resume a repair on its tagged commit.
can_promote_images() {
  local prerelease="$1" tag_sha="$2" head_sha="$3"
  [[ "$prerelease" == false && ( -z "$tag_sha" || "$tag_sha" == "$head_sha" ) ]]
}

# A newer run may have moved either latest tag before its GitHub Release failed.
# Check both repositories before moving either tag, including on partial retries.
promote_stable_images() {
  local version="$1" stable="$2" image digest latest current newest
  shift 2
  local format='{{.Manifest.Digest}}{{range .Image}}{{"\n"}}{{or (index .Config.Labels "org.opencontainers.image.version") "unknown"}}{{end}}'
  local -a versions=("$version")
  local -A updates=()
  if [[ "$stable" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    versions+=("$stable")
  fi
  for image in "$@"; do
    digest="$(image_digest "$image:$version")" || return 1
    if [[ -z "$digest" ]]; then
      echo "Missing release image $image:$version" >&2
      return 1
    fi
    latest="$(inspect_image "$image:latest" "$format")" || return 1
    if [[ -n "$latest" ]]; then
      # Every platform must identify the same stable release.
      current="$(sort -u <<< "${latest#*$'\n'}")" || return 1
      if [[ ! "$current" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        echo "Cannot establish a single stable version for $image:latest" >&2
        return 1
      fi
      versions+=("$current")
    fi
    if [[ "${latest%%$'\n'*}" != "$digest" ]]; then
      updates[$image]="$digest"
    fi
  done

  newest="$(printf '%s\n' "${versions[@]}" | sort -V | tail -n1)" || return 1
  if [[ "$newest" != "$version" ]]; then
    echo "historical=true" >> "$GITHUB_OUTPUT"
    echo "Leaving latest unchanged; $newest is newer than $version."
    return 0
  fi
  for image in "$@"; do
    if [[ -n "${updates[$image]:-}" ]]; then
      docker buildx imagetools create --tag "$image:latest" "$image@${updates[$image]}" || return 1
    fi
  done
}
