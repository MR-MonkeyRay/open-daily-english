#!/bin/bash
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only

set -euo pipefail

export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null

script_path="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/release-notes.sh"

fixture="$(mktemp -d)"
trap 'rm -rf "${fixture}"' EXIT

repo="${fixture}/repo"
mkdir -p "${repo}"
git -C "${repo}" init -q -b main

ts=1700000000
commit_as() {
  local name="$1" email="$2" msg="$3"
  ts=$((ts + 10))
  GIT_AUTHOR_NAME="${name}" \
  GIT_AUTHOR_EMAIL="${email}" \
  GIT_COMMITTER_NAME="${name}" \
  GIT_COMMITTER_EMAIL="${email}" \
  GIT_AUTHOR_DATE="@${ts} +0000" \
  GIT_COMMITTER_DATE="@${ts} +0000" \
  git -C "${repo}" commit -q --allow-empty -m "${msg}"
}

tag_annotated() {
  local name="$1"
  ts=$((ts + 10))
  GIT_COMMITTER_NAME="Dev" \
  GIT_COMMITTER_EMAIL="dev@example.test" \
  GIT_COMMITTER_DATE="@${ts} +0000" \
  git -C "${repo}" tag -a "${name}" -m "Release ${name}"
}

commit_as "Dev" "dev@example.test" "chore: initial import"
tag_annotated "v0.1.0"
tag_annotated "release-note-ignored"

commit_as "Dev" "dev@example.test" "feat(web): add calendar"
commit_as "Dev" "dev@example.test" "fix(api): handle empty date"
commit_as "Dev" "dev@example.test" "docs: update readme"
commit_as "Dev" "dev@example.test" "Update LICENSE year"
commit_as "Dev" "dev@example.test" "refactor!: drop legacy route"
commit_as "Dev" "dev@example.test" "ci: cache npm"
commit_as "Dev" "dev@example.test" "build: bump go"
commit_as "Dev" "dev@example.test" "perf(store): batch lookups"
commit_as "Dev" "dev@example.test" "test: cover sitemap"
commit_as "Dev" "dev@example.test" "revert: undo style tweak"
commit_as "dependabot[bot]" "49699333+dependabot[bot]@users.noreply.github.com" "build(deps): bump nginx in /build/package"

# Non-v tag and prerelease tag between stable tags should be skipped by stable v0.2.0.
tag_annotated "v0.2.0-rc.1"

git -C "${repo}" checkout -q -b feat/gateway
commit_as "Dev" "dev@example.test" "feat(gateway): add favicon cache"
git -C "${repo}" checkout -q main
ts=$((ts + 10))
GIT_AUTHOR_NAME="Dev" \
GIT_AUTHOR_EMAIL="dev@example.test" \
GIT_COMMITTER_NAME="Dev" \
GIT_COMMITTER_EMAIL="dev@example.test" \
GIT_AUTHOR_DATE="@${ts} +0000" \
GIT_COMMITTER_DATE="@${ts} +0000" \
git -C "${repo}" merge -q --no-ff feat/gateway -m "Merge pull request #9 from x/y"

tag_annotated "v0.2.0"
tag_annotated "v0.2.1"

# Create a working-tree file matching a tag name to guard against revision/path ambiguity.
touch "${repo}/v0.1.0"

assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "FAIL [${label}]: output mismatch" >&2
    diff -u <(printf '%s\n' "${expected}") <(printf '%s\n' "${actual}") >&2 || true
    exit 1
  fi
}

# (a) Auto-detected previous tag with GITHUB_REPOSITORY set (skips v0.2.0-rc.1 and non-v tags).
expected_v020="$(cat <<'EOF'
## What's Changed

### ✨ Features

- feat(gateway): add favicon cache
- feat(web): add calendar

### 🐛 Bug Fixes

- fix(api): handle empty date

### ⚡ Performance

- perf(store): batch lookups

### ♻️ Refactoring

- refactor!: drop legacy route

### 📝 Documentation

- docs: update readme

### ✅ Tests

- test: cover sitemap

### 🔧 Build & CI

- build: bump go
- ci: cache npm

### 🧹 Chores

- revert: undo style tweak

### 📦 Other

- Update LICENSE year

### 🤖 Dependencies (Dependabot)

- build(deps): bump nginx in /build/package

**Full Changelog**: https://github.com/o/r/compare/v0.1.0...v0.2.0
EOF
)"

actual_a="$(cd "${repo}" && GITHUB_REPOSITORY="o/r" GITHUB_SERVER_URL="" bash "${script_path}" v0.2.0)"
assert_eq "auto previous tag v0.2.0" "${expected_v020}" "${actual_a}"

# (b) Explicit previous tag produces identical Markdown.
actual_b="$(cd "${repo}" && GITHUB_REPOSITORY="o/r" GITHUB_SERVER_URL="" bash "${script_path}" v0.2.0 v0.1.0)"
assert_eq "explicit previous tag v0.2.0 v0.1.0" "${expected_v020}" "${actual_b}"

# (c) First tag (no previous tag, even with colliding filename) includes initial commit and /commits/ link.
expected_v010="$(cat <<'EOF'
## What's Changed

### 🧹 Chores

- chore: initial import

**Full Changelog**: https://git.example.test/o/r/commits/v0.1.0
EOF
)"
actual_c="$(cd "${repo}" && GITHUB_REPOSITORY="o/r" GITHUB_SERVER_URL="https://git.example.test/" bash "${script_path}" v0.1.0)"
assert_eq "first tag v0.1.0 with custom server URL" "${expected_v010}" "${actual_c}"

# (d) Empty range prints _No changes._.
expected_empty="$(cat <<'EOF'
## What's Changed

_No changes._

**Full Changelog**: https://github.com/o/r/compare/v0.2.0...v0.2.1
EOF
)"
actual_d="$(cd "${repo}" && GITHUB_REPOSITORY="o/r" GITHUB_SERVER_URL="" bash "${script_path}" v0.2.1 v0.2.0)"
assert_eq "empty range v0.2.1 v0.2.0" "${expected_empty}" "${actual_d}"

# (e) Without GITHUB_REPOSITORY, omit Full Changelog line.
actual_e="$(cd "${repo}" && env -u GITHUB_REPOSITORY bash "${script_path}" v0.1.0)"
if [[ "${actual_e}" == *"Full Changelog"* ]]; then
  echo "FAIL [no GITHUB_REPOSITORY]: unexpected Full Changelog line" >&2
  exit 1
fi
expected_no_repo="$(cat <<'EOF'
## What's Changed

### 🧹 Chores

- chore: initial import
EOF
)"
assert_eq "without GITHUB_REPOSITORY" "${expected_no_repo}" "${actual_e}"

# (f) Special characters, case-insensitive CC types, style, unknown CC type, and Dependabot email-only match.
commit_as "Dev" "dev@example.test" 'FEAT(api)!: support %s \n * glob'
commit_as "Dev" "dev@example.test" 'style: format css'
commit_as "Dev" "dev@example.test" 'wip: experimental flag'
commit_as "Dev" "dev@example.test" '- leading dash subject'
commit_as "Bot Alias" "49699333+dependabot[bot]@users.noreply.github.com" 'chore(deps): bump action'
tag_annotated "v0.3.0-rc.1"

expected_rc="$(cat <<'EOF'
## What's Changed

### ✨ Features

- FEAT(api)!: support %s \n * glob

### 🧹 Chores

- style: format css

### 📦 Other

- - leading dash subject
- wip: experimental flag

### 🤖 Dependencies (Dependabot)

- chore(deps): bump action
EOF
)"
actual_rc="$(cd "${repo}" && env -u GITHUB_REPOSITORY bash "${script_path}" v0.3.0-rc.1 v0.2.1)"
assert_eq "special chars and edge cases" "${expected_rc}" "${actual_rc}"

# (g) Prerelease auto-detection (rc.2 -> rc.1) vs stable auto-detection (v0.3.0 skips RCs -> v0.2.1).
commit_as "Dev" "dev@example.test" 'fix(rc): second rc polish'
tag_annotated "v0.3.0-rc.2"

expected_rc2_auto="$(cat <<'EOF'
## What's Changed

### 🐛 Bug Fixes

- fix(rc): second rc polish

**Full Changelog**: https://github.com/o/r/compare/v0.3.0-rc.1...v0.3.0-rc.2
EOF
)"
actual_rc2_auto="$(cd "${repo}" && GITHUB_REPOSITORY="o/r" GITHUB_SERVER_URL="" bash "${script_path}" v0.3.0-rc.2)"
assert_eq "prerelease auto-detect v0.3.0-rc.2 -> v0.3.0-rc.1" "${expected_rc2_auto}" "${actual_rc2_auto}"

commit_as "Dev" "dev@example.test" 'docs: finalize v0.3.0'
tag_annotated "v0.3.0"
actual_v030_auto="$(cd "${repo}" && GITHUB_REPOSITORY="o/r" GITHUB_SERVER_URL="" bash "${script_path}" v0.3.0)"
if [[ "${actual_v030_auto}" != *"- FEAT(api)!: support %s \n * glob"* ]] || \
   [[ "${actual_v030_auto}" != *"- fix(rc): second rc polish"* ]] || \
   [[ "${actual_v030_auto}" != *"- docs: finalize v0.3.0"* ]] || \
   [[ "${actual_v030_auto}" == *"/compare/v0.3.0-rc"* ]]; then
  echo "FAIL [stable v0.3.0 skips prereleases]: unexpected output" >&2
  printf '%s\n' "${actual_v030_auto}" >&2
  exit 1
fi

# (h) Merge commit whose latest prior tag lies on the second parent (^2).
git -C "${repo}" checkout -q -b release/hotfix v0.3.0
commit_as "Dev" "dev@example.test" 'fix(hotfix): urgent patch'
tag_annotated "v0.3.1"
git -C "${repo}" checkout -q main
commit_as "Dev" "dev@example.test" 'feat(next): post-0.3.0 feature'
ts=$((ts + 10))
GIT_AUTHOR_NAME="Dev" \
GIT_AUTHOR_EMAIL="dev@example.test" \
GIT_COMMITTER_NAME="Dev" \
GIT_COMMITTER_EMAIL="dev@example.test" \
GIT_AUTHOR_DATE="@${ts} +0000" \
GIT_COMMITTER_DATE="@${ts} +0000" \
git -C "${repo}" merge -q --no-ff v0.3.1 -m "Merge tag v0.3.1 into main"
tag_annotated "v0.4.0"

expected_v040="$(cat <<'EOF'
## What's Changed

### ✨ Features

- feat(next): post-0.3.0 feature

**Full Changelog**: https://github.com/o/r/compare/v0.3.1...v0.4.0
EOF
)"
actual_v040="$(cd "${repo}" && GITHUB_REPOSITORY="o/r" GITHUB_SERVER_URL="" bash "${script_path}" v0.4.0)"
assert_eq "second-parent tag discovery v0.4.0 -> v0.3.1" "${expected_v040}" "${actual_v040}"

# (i) Missing/extra/empty/dash/unknown args all exit non-zero.
for bad_case in \
  "" \
  "nope" \
  "--help" \
  "v0.2.0 nope" \
  "v0.2.0 v0.1.0 extra"
do
  # shellcheck disable=SC2086
  if (cd "${repo}" && bash "${script_path}" ${bad_case} >/dev/null 2>&1); then
    echo "FAIL [bad args: ${bad_case:-<none>}]: expected non-zero exit" >&2
    exit 1
  fi
done
if (cd "${repo}" && bash "${script_path}" "" >/dev/null 2>&1); then
  echo "FAIL [empty arg]: expected non-zero exit" >&2
  exit 1
fi

echo "release-notes.test.sh: all assertions passed"
