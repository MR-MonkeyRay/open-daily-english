#!/bin/bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only

set -euo pipefail

usage() {
  echo "Usage: $0 <tag-or-ref> [previous-tag]" >&2
}

if [[ $# -lt 1 || $# -gt 2 ]]; then
  usage
  exit 1
fi

current="$1"
prev=""

if [[ -z "${current}" ]] || ! current_sha="$(git rev-parse --verify -q --end-of-options "${current}^{commit}")"; then
  echo "Error: unknown ref or commit: ${current}" >&2
  exit 1
fi

find_previous_tag() {
  local target="$1" target_sha="$2"
  local parents_line
  parents_line="$(git rev-list --parents -n 1 --end-of-options "${target_sha}" --)"
  local -a rev_parents=()
  read -r -a rev_parents <<< "${parents_line}"
  if (( ${#rev_parents[@]} <= 1 )); then
    return 0
  fi

  local -a describe_args=(--tags --abbrev=0 --match 'v[0-9]*')
  if [[ ! "${target}" =~ ^(refs/tags/)?v[0-9]+\.[0-9]+\.[0-9]+- ]]; then
    describe_args+=(--exclude '*-*')
  fi

  local best_tag="" best_dist=""
  local parent_sha cand cand_sha dist
  for parent_sha in "${rev_parents[@]:1}"; do
    cand="$(git describe "${describe_args[@]}" --end-of-options "${parent_sha}" 2>/dev/null || true)"
    if [[ -z "${cand}" || "${cand}" == "${best_tag}" ]]; then
      continue
    fi
    cand_sha="$(git rev-parse --verify -q --end-of-options "refs/tags/${cand}^{commit}")"
    dist="$(git rev-list --count --end-of-options "${cand_sha}..${target_sha}" --)"
    if [[ -z "${best_tag}" ]] || (( dist < best_dist )); then
      best_tag="${cand}"
      best_dist="${dist}"
    elif (( dist == best_dist )); then
      local higher
      higher="$(printf '%s\n%s\n' "${best_tag}" "${cand}" | sort -V | tail -n 1)"
      best_tag="${higher}"
    fi
  done

  if [[ -n "${best_tag}" ]]; then
    printf '%s\n' "${best_tag}"
  fi
}

prev_sha=""
if [[ $# -eq 2 ]]; then
  prev="$2"
  if [[ -z "${prev}" ]] || ! prev_sha="$(git rev-parse --verify -q --end-of-options "${prev}^{commit}")"; then
    echo "Error: unknown previous ref or commit: ${prev}" >&2
    exit 1
  fi
else
  prev="$(find_previous_tag "${current}" "${current_sha}")"
  if [[ -n "${prev}" ]]; then
    prev_sha="$(git rev-parse --verify -q --end-of-options "refs/tags/${prev}^{commit}")"
  fi
fi

if [[ -n "${prev_sha}" ]]; then
  range="${prev_sha}..${current_sha}"
else
  range="${current_sha}"
fi

log_output="$(git log --no-merges --topo-order --format='%an%x1f%ae%x1f%s' --end-of-options "${range}" --)"

feat_items=()
fix_items=()
perf_items=()
refactor_items=()
docs_items=()
test_items=()
build_ci_items=()
chore_items=()
other_items=()
dependabot_items=()
total=0

cc_regex='^([A-Za-z]+)(\([^)]+\))?!?:[[:space:]]'

if [[ -n "${log_output}" ]]; then
  while IFS=$'\x1f' read -r author email subject; do
    subject="${subject//$'\r'/}"
    if [[ -z "${subject}" ]]; then
      continue
    fi
    total=$((total + 1))

    if [[ "${author}" == "dependabot[bot]" || "${email}" == *'dependabot[bot]@users.noreply.github.com' ]]; then
      dependabot_items+=("${subject}")
      continue
    fi

    if [[ "${subject}" =~ ${cc_regex} ]]; then
      ctype="${BASH_REMATCH[1],,}"
      case "${ctype}" in
        feat) feat_items+=("${subject}") ;;
        fix) fix_items+=("${subject}") ;;
        perf) perf_items+=("${subject}") ;;
        refactor) refactor_items+=("${subject}") ;;
        docs) docs_items+=("${subject}") ;;
        test) test_items+=("${subject}") ;;
        build|ci) build_ci_items+=("${subject}") ;;
        chore|style|revert) chore_items+=("${subject}") ;;
        *) other_items+=("${subject}") ;;
      esac
    else
      other_items+=("${subject}")
    fi
  done <<< "${log_output}"
fi

print_group() {
  local heading="$1"
  shift
  if (( $# == 0 )); then
    return
  fi
  printf "\n%s\n\n" "${heading}"
  local item
  for item in "$@"; do
    printf -- "- %s\n" "${item}"
  done
}

printf "## What's Changed\n"

if (( total == 0 )); then
  printf "\n_No changes._\n"
else
  print_group "### ✨ Features" ${feat_items[@]+"${feat_items[@]}"}
  print_group "### 🐛 Bug Fixes" ${fix_items[@]+"${fix_items[@]}"}
  print_group "### ⚡ Performance" ${perf_items[@]+"${perf_items[@]}"}
  print_group "### ♻️ Refactoring" ${refactor_items[@]+"${refactor_items[@]}"}
  print_group "### 📝 Documentation" ${docs_items[@]+"${docs_items[@]}"}
  print_group "### ✅ Tests" ${test_items[@]+"${test_items[@]}"}
  print_group "### 🔧 Build & CI" ${build_ci_items[@]+"${build_ci_items[@]}"}
  print_group "### 🧹 Chores" ${chore_items[@]+"${chore_items[@]}"}
  print_group "### 📦 Other" ${other_items[@]+"${other_items[@]}"}
  print_group "### 🤖 Dependencies (Dependabot)" ${dependabot_items[@]+"${dependabot_items[@]}"}
fi

if [[ -n "${GITHUB_REPOSITORY:-}" ]]; then
  server_url="${GITHUB_SERVER_URL:-https://github.com}"
  server_url="${server_url%/}"
  if [[ -n "${prev}" ]]; then
    printf "\n**Full Changelog**: %s/%s/compare/%s...%s\n" "${server_url}" "${GITHUB_REPOSITORY}" "${prev}" "${current}"
  else
    printf "\n**Full Changelog**: %s/%s/commits/%s\n" "${server_url}" "${GITHUB_REPOSITORY}" "${current}"
  fi
fi
