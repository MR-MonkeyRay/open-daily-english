#!/bin/bash
#
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
#
# Unified build, release packaging, and container image build script.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
readonly SCRIPT_DIR REPO_ROOT
readonly MODULE_PATH="github.com/MR-MonkeyRay/open-daily-english"
readonly DEFAULT_REGISTRY="ghcr.io/mr-monkeyray/open-daily-english"

#######################################
# Writes an error message with timestamp to STDERR.
#######################################
err() {
  echo "[$(date +'%Y-%m-%dT%H:%M:%S%z')] ERROR: $*" >&2
}

#######################################
# Resolves canonical vX.Y.Z version string from VERSION file or override.
#######################################
resolve_version() {
  local raw="${VERSION:-}"
  if [[ -z "${raw}" && -f "${REPO_ROOT}/VERSION" ]]; then
    raw="$(tr -d '[:space:]' < "${REPO_ROOT}/VERSION")"
  fi
  if [[ -z "${raw}" ]]; then
    err "No release version found. Set VERSION or add a version to ${REPO_ROOT}/VERSION."
    return 1
  fi
  if [[ "${raw}" != v* ]]; then
    raw="v${raw}"
  fi
  echo "${raw}"
}

#######################################
# Resolves short git commit hash or falls back to "unknown".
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
# Compiles Go commands into the output directory with shared version metadata.
#######################################
build_go_binaries() {
  local target_os="$1"
  local target_arch="$2"
  local out_dir="$3"
  shift 3
  local ver
  local commit
  local build_time

  ver="$(resolve_version)"
  commit="$(resolve_commit)"
  build_time="${BUILD_TIME:-$(date -u +'%Y-%m-%dT%H:%M:%SZ')}"

  local ldflags="-s -w"
  ldflags+=" -X ${MODULE_PATH}/internal/version.version=${ver}"
  ldflags+=" -X ${MODULE_PATH}/internal/version.gitCommit=${commit}"
  ldflags+=" -X ${MODULE_PATH}/internal/version.buildTime=${build_time}"

  mkdir -p "${out_dir}"
  echo "[build] Compiling $* (${target_os}/${target_arch}, version=${ver}, commit=${commit})..."
  (
    cd "${REPO_ROOT}"
    CGO_ENABLED=0 GOOS="${target_os}" GOARCH="${target_arch}" \
      go build -trimpath -ldflags="${ldflags}" -o "${out_dir}/" "$@"
  )
}

#######################################
# Builds the Vue 3 + TypeScript production SPA bundle inside web/.
#######################################
build_web_assets() {
  echo "[build] Building frontend SPA in web/..."
  (
    cd "${REPO_ROOT}/web"
    if [[ ! -d node_modules || "${CI:-}" == true || "${CLEAN_NPM:-}" == true ]]; then
      npm ci --no-audit --no-fund
    fi
    npm run build
  )
}

#######################################
# Builds clean release tarballs and SHA256SUMS.txt into dist/ without local secrets.
#######################################
build_release_packages() {
  local ver
  ver="$(resolve_version)"
  # Keep both architectures on the same timestamp even without a caller override.
  local BUILD_TIME="${BUILD_TIME:-$(date -u +'%Y-%m-%dT%H:%M:%SZ')}"
  local dist_dir="${REPO_ROOT}/dist"
  local sql_dir="${REPO_ROOT}/internal/etl/publish/sql"

  rm -rf "${dist_dir}"
  mkdir -p "${dist_dir}"

  build_web_assets

  local arch
  for arch in amd64 arm64; do
    local stage_name="open-daily-english-${ver}-linux-${arch}"
    local stage_dir="${dist_dir}/${stage_name}"
    mkdir -p "${stage_dir}/bin" "${stage_dir}/deployments/configs" \
      "${stage_dir}/deployments/nginx/cdn" "${stage_dir}/scripts" "${stage_dir}/sql/migrations"

    build_go_binaries linux "${arch}" "${stage_dir}/bin" ./cmd/api-server ./cmd/ode-etl

    cp -a "${REPO_ROOT}/deployments/docker-compose.yml" "${stage_dir}/deployments/"
    cp -a "${REPO_ROOT}/deployments/nginx/nginx.conf" "${stage_dir}/deployments/nginx/"
    cp -a "${REPO_ROOT}/deployments/nginx/cdn/origin-auth.map.example" "${stage_dir}/deployments/nginx/cdn/"
    cp -a "${REPO_ROOT}/deployments/configs/"*.example.yaml "${stage_dir}/deployments/configs/"

    cp -a "${REPO_ROOT}/scripts/grants.example.sql" "${stage_dir}/scripts/"
    cp "${sql_dir}/schema.sql" "${stage_dir}/sql/"
    cp "${sql_dir}/migrations/"*.sql "${stage_dir}/sql/migrations/"

    cp -a "${REPO_ROOT}/api" "${stage_dir}/api"
    cp -a "${REPO_ROOT}/docs" "${stage_dir}/docs"
    cp -a "${REPO_ROOT}/LICENSE" "${REPO_ROOT}/README.md" "${REPO_ROOT}/VERSION" "${stage_dir}/"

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
# IMAGE_PLATFORMS is a comma-separated platform list. With PUSH_IMAGES=true it
# defaults to linux/amd64,linux/arm64 and the multi-arch images are pushed;
# otherwise it defaults to the host platform and the images are loaded into the
# local Docker image store. Building a platform other than the host's needs QEMU
# (binfmt), and a multi-platform build needs a docker-container builder
# (`docker buildx create --use`) or the containerd image store.
#######################################
build_container_images() {
  local ver
  local commit
  local build_time
  local registry="${IMAGE_REGISTRY:-${DEFAULT_REGISTRY}}"
  local push_flag="${PUSH_IMAGES:-false}"
  local platforms="${IMAGE_PLATFORMS:-}"

  ver="$(resolve_version)"
  commit="$(resolve_commit)"
  build_time="${BUILD_TIME:-$(date -u +'%Y-%m-%dT%H:%M:%SZ')}"

  local -a output_args=(--load)
  if [[ "${push_flag}" == "true" ]]; then
    output_args=(--push)
    platforms="${platforms:-linux/amd64,linux/arm64}"
  fi
  local -a platform_args=()
  if [[ -n "${platforms}" ]]; then
    platform_args=(--platform "${platforms}")
  fi

  local -a services=("api-server:Dockerfile.api" "web-gateway:Dockerfile.web")
  local entry
  for entry in "${services[@]}"; do
    local svc="${entry%%:*}"
    local df="${entry##*:}"
    local img_ver="${registry}/${svc}:${ver}"
    local -a build_args=(--build-arg "VERSION=${ver}" --build-arg "GIT_COMMIT=${commit}")
    if [[ "${svc}" == api-server ]]; then
      build_args+=(--build-arg "BUILD_TIME=${build_time}")
    fi
    local -a tag_args=(-t "${img_ver}")
    if [[ "${ver}" != *-* ]]; then
      tag_args+=(-t "${registry}/${svc}:latest")
    fi

    echo "[build] Building container image ${img_ver} (${platforms:-host platform}) via build/package/${df}..."
    # The ${arr[@]+...} form keeps an empty array safe under `set -u` in Bash 3.2.
    docker buildx build \
      ${platform_args[@]+"${platform_args[@]}"} \
      "${output_args[@]}" \
      -f "${REPO_ROOT}/build/package/${df}" \
      "${build_args[@]}" \
      "${tag_args[@]}" \
      "${REPO_ROOT}"
  done
}

main() {
  local cmd="${1:-all}"
  case "${cmd}" in
    api)
      build_go_binaries "$(go env GOOS)" "$(go env GOARCH)" "${REPO_ROOT}/bin" ./cmd/api-server
      ;;
    etl)
      build_go_binaries "$(go env GOOS)" "$(go env GOARCH)" "${REPO_ROOT}/bin" ./cmd/ode-etl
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
      build_go_binaries "$(go env GOOS)" "$(go env GOARCH)" "${REPO_ROOT}/bin" ./cmd/api-server ./cmd/ode-etl
      build_web_assets
      ;;
    *)
      err "Unknown subcommand '${cmd}'. Expected: all | api | etl | web | package | images"
      return 1
      ;;
  esac
}

main "$@"
