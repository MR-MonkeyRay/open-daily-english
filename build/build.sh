#!/bin/bash
#
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
#
# Unified build, release packaging, and container image build script.

set -euo pipefail

readonly SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
readonly MODULE_PATH="github.com/MR-MonkeyRay/open-daily-english"
readonly DEFAULT_REGISTRY="ghcr.io/mr-monkeyray/open-daily-english"

#######################################
# Writes an error message with timestamp to STDERR.
# Globals:
#   None
# Arguments:
#   Message string.
# Outputs:
#   Writes error log line to STDERR.
#######################################
err() {
  echo "[$(date +'%Y-%m-%dT%H:%M:%S%z')] ERROR: $*" >&2
}

#######################################
# Resolves canonical vX.Y.Z version string from VERSION file or override.
# Globals:
#   REPO_ROOT
#   VERSION
# Outputs:
#   Writes normalized version tag to STDOUT.
#######################################
resolve_version() {
  local raw="${VERSION:-}"
  if [[ -z "${raw}" && -f "${REPO_ROOT}/VERSION" ]]; then
    raw="$(tr -d '[:space:]' < "${REPO_ROOT}/VERSION")"
  fi
  if [[ -z "${raw}" ]]; then
    raw="v0.1.0"
  fi
  if [[ "${raw}" != v* ]]; then
    raw="v${raw}"
  fi
  echo "${raw}"
}

#######################################
# Resolves short git commit hash or falls back to "unknown".
# Globals:
#   REPO_ROOT
#   GIT_COMMIT
# Outputs:
#   Writes commit hash to STDOUT.
#######################################
resolve_commit() {
  if [[ -n "${GIT_COMMIT:-}" ]]; then
    echo "${GIT_COMMIT}"
    return 0
  fi
  if git -C "${REPO_ROOT}" rev-parse --short=12 HEAD >/dev/null 2>&1; then
    git -C "${REPO_ROOT}" rev-parse --short=12 HEAD
    return 0
  fi
  echo "unknown"
}

#######################################
# Compiles the Go api-server binary with injected version metadata.
# Globals:
#   REPO_ROOT
#   MODULE_PATH
# Arguments:
#   1: Target OS (default: host GOOS)
#   2: Target arch (default: host GOARCH)
#   3: Output binary path (default: bin/api-server)
#######################################
build_api_binary() {
  local target_os="${1:-$(go env GOOS)}"
  local target_arch="${2:-$(go env GOARCH)}"
  local out_path="${3:-${REPO_ROOT}/bin/api-server}"
  local ver
  local commit
  local build_time

  ver="$(resolve_version)"
  commit="$(resolve_commit)"
  build_time="$(date -u +'%Y-%m-%dT%H:%M:%SZ')"

  mkdir -p "$(dirname "${out_path}")"
  local ldflags="-s -w"
  ldflags+=" -X ${MODULE_PATH}/internal/version.version=${ver}"
  ldflags+=" -X ${MODULE_PATH}/internal/version.gitCommit=${commit}"
  ldflags+=" -X ${MODULE_PATH}/internal/version.buildTime=${build_time}"

  echo "[build] Compiling api-server (${target_os}/${target_arch}, version=${ver}, commit=${commit})..."
  (
    cd "${REPO_ROOT}"
    CGO_ENABLED=0 GOOS="${target_os}" GOARCH="${target_arch}" \
      go build -trimpath -ldflags="${ldflags}" -o "${out_path}" ./cmd/api-server
  )
}

#######################################
# Builds the Vue 3 + TypeScript production SPA bundle inside web/.
# Globals:
#   REPO_ROOT
#######################################
build_web_assets() {
  echo "[build] Building frontend SPA in web/..."
  (
    cd "${REPO_ROOT}/web"
    if [[ -f package-lock.json ]]; then
      npm ci --no-audit --no-fund
    else
      npm install --no-audit --no-fund
    fi
    npm run build
  )
}

#######################################
# Builds release tarballs and SHA256SUMS.txt into dist/.
# Globals:
#   REPO_ROOT
#######################################
build_release_packages() {
  local ver
  ver="$(resolve_version)"
  local dist_dir="${REPO_ROOT}/dist"

  rm -rf "${dist_dir}"
  mkdir -p "${dist_dir}"

  build_web_assets

  local arch
  for arch in amd64 arm64; do
    local stage_name="open-daily-english-${ver}-linux-${arch}"
    local stage_dir="${dist_dir}/${stage_name}"
    mkdir -p "${stage_dir}/bin"

    build_api_binary "linux" "${arch}" "${stage_dir}/bin/api-server"
    cp -a "${REPO_ROOT}/configs" "${stage_dir}/configs"
    cp -a "${REPO_ROOT}/deployments" "${stage_dir}/deployments"
    cp -a "${REPO_ROOT}/scripts" "${stage_dir}/scripts"
    cp -a "${REPO_ROOT}/api" "${stage_dir}/api"
    cp -a "${REPO_ROOT}/LICENSE" "${REPO_ROOT}/ATTRIBUTION.md" "${REPO_ROOT}/README.md" "${stage_dir}/"
    if [[ -f "${REPO_ROOT}/VERSION" ]]; then
      cp -a "${REPO_ROOT}/VERSION" "${stage_dir}/VERSION"
    fi
    rm -rf "${stage_dir}/scripts/__pycache__" "${stage_dir}/scripts/ode_etl/__pycache__" \
      "${stage_dir}/scripts/tests/__pycache__" "${stage_dir}/scripts/.pytest_cache"

    tar -C "${dist_dir}" -czf "${dist_dir}/${stage_name}.tar.gz" "${stage_name}"
    rm -rf "${stage_dir}"
  done

  tar -C "${REPO_ROOT}/web" -czf "${dist_dir}/open-daily-english-web-${ver}.tar.gz" dist
  (
    cd "${dist_dir}"
    sha256sum ./*.tar.gz > SHA256SUMS.txt
  )
  echo "[build] Release archives ready in ${dist_dir}:"
  ls -lh "${dist_dir}"
}

#######################################
# Builds (and optionally pushes) container images using build/package Dockerfiles.
# Globals:
#   REPO_ROOT
#   IMAGE_REGISTRY
#   PUSH_IMAGES
#######################################
build_container_images() {
  local ver
  local commit
  local build_time
  local registry="${IMAGE_REGISTRY:-${DEFAULT_REGISTRY}}"
  local push_flag="${PUSH_IMAGES:-false}"

  ver="$(resolve_version)"
  commit="$(resolve_commit)"
  build_time="$(date -u +'%Y-%m-%dT%H:%M:%SZ')"

  local -a services=("api-server:Dockerfile.api" "web-gateway:Dockerfile.web" "etl-worker:Dockerfile.etl")
  local entry
  for entry in "${services[@]}"; do
    local svc="${entry%%:*}"
    local df="${entry##*:}"
    local img_ver="${registry}/${svc}:${ver}"
    local img_latest="${registry}/${svc}:latest"

    echo "[build] Building container image ${img_ver} via build/package/${df}..."
    docker build \
      -f "${REPO_ROOT}/build/package/${df}" \
      --build-arg "VERSION=${ver}" \
      --build-arg "GIT_COMMIT=${commit}" \
      --build-arg "BUILD_TIME=${build_time}" \
      -t "${img_ver}" \
      -t "${img_latest}" \
      "${REPO_ROOT}"

    if [[ "${push_flag}" == "true" ]]; then
      docker push "${img_ver}"
      docker push "${img_latest}"
    fi
  done
}

#######################################
# Entrypoint dispatching build subcommands.
# Arguments:
#   Subcommand: all | api | web | package | images
#######################################
main() {
  local cmd="${1:-all}"
  case "${cmd}" in
    api)
      build_api_binary
      ;;
    web)
      build_web_assets
      ;;
    package)
      build_release_packages
      ;;
    images)
      build_container_images
      ;;
    all)
      build_api_binary
      build_web_assets
      ;;
    *)
      err "Unknown subcommand '${cmd}'. Expected: all | api | web | package | images"
      return 1
      ;;
  esac
}

main "$@"
