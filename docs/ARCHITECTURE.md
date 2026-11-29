# Architecture & Engineering Standards (`open-daily-english`)

## 1. Repository Layout (Go Module Standard + `build/` & `deployments/` Separation)

The repository follows the official Go team [Organizing a Go module — Server project](https://go.dev/doc/modules/layout) layout with `go.mod` and semantic `VERSION` at the repository root, executable entrypoints under `cmd/`, compiler-enforced private packages ([Go 1.4 internal packages](https://go.dev/doc/go1.4)) under `internal/`, all build scripts and container Dockerfiles isolated under `build/`, and pure deployment manifests isolated under `deployments/` ([golang-standards/project-layout](https://github.com/golang-standards/project-layout)):

```text
open-daily-english/
├── go.mod / go.sum                # Root Go module (github.com/MR-MonkeyRay/open-daily-english)
├── VERSION                        # Canonical SemVer version file (e.g. v0.1.0)
├── Makefile                       # Unified fmt, vet, test, build, package, and deploy targets
├── .github/workflows/ci.yml       # CI test pipeline + main-branch idempotent tag/GHCR publisher
├── cmd/
│   └── api-server/main.go         # Stateless HTTP API entrypoint (--version & graceful shutdown)
├── internal/
│   ├── clock/                     # Host /etc/localtime local midnight rollover & TZ offset
│   ├── config/                    # Environment loader & default 5-digit port (10620)
│   ├── formatter/                 # Dual-track 8-format content negotiator & renderers
│   ├── handler/                   # Go 1.22+ ServeMux routing, IP token-bucket & RFC 9457 errors
│   ├── lexicon/                   # Domain structs (Word, Sense, Example, Quote, Envelope)
│   ├── reloader/                  # Lock-free atomic.Pointer[sampler.Snapshot] hot reloader
│   ├── sampler/                   # Dense in-memory bucketed O(1) random & seeded sampler
│   ├── store/                     # Least-privilege MySQL queries & INSERT IGNORE daily edition
│   └── version/                   # Build-time -ldflags version & VCS metadata provider
├── build/
│   ├── build.sh                   # Unified binary, release tarball, and container build script
│   └── package/                   # Multi-stage Dockerfile.api, Dockerfile.web, Dockerfile.etl
├── deployments/
│   ├── docker-compose.yml         # Pull-only GHCR deployment topology (port 10620, external MySQL)
│   ├── .env.example               # Runtime environment & IMAGE_TAG template
│   └── nginx/nginx.conf           # Nginx SPA host & /api/v1 reverse proxy (:80 -> api-server:10620)
├── api/openapi.yaml               # OpenAPI 3.1 contract
├── web/                           # Vue 3 + TypeScript + Vite SPA (0ms prefetch + API Playground)
└── scripts/                       # Python 3.12 run-to-completion etl-worker + MySQL DDL/grants
```

## 2. Version Management & Idempotent GitHub Actions CI/CD

- **Single Source of Version Truth**: Root `VERSION` stores the canonical Go semantic version (`vMAJOR.MINOR.PATCH`). `internal/version` exposes `Info` (`Version`, `GitCommit`, `BuildTime`, `GoVersion`, `Platform`) injected via `-ldflags "-X ..."` during `build/build.sh` and `build/package/Dockerfile.api` builds, and `internal/version/version_test.go` enforces strict synchronization between `VERSION` and the Go package default during `go test ./...`.
- **Branch-Aware CI/CD Pipeline (`.github/workflows/ci.yml`)**:
  - **All Branches & PRs (`develop`, `feature/*`, `main`)**: Runs `gofmt` verification, `go vet`, `go test -race ./...`, Go binary build, Python `pytest` ETL unit tests, and frontend `npm ci` + `vue-tsc --noEmit` + `vite build`. Non-`main` branches finish right after build and unit tests pass.
  - **`main` Branch Idempotent Release Gate**: Inspects `VERSION` against remote Git tags (`git ls-remote --tags`), GitHub Releases (`gh release view`), and GitHub Container Registry manifests (`ghcr.io/mr-monkeyray/open-daily-english/{api-server,web-gateway,etl-worker}:<version>`). If all artifacts already exist, the job passes immediately as a no-op; otherwise it builds cross-platform release tarballs (`linux/amd64`, `linux/arm64`, `web`, `SHA256SUMS.txt`), pushes multi-arch images to GHCR (`:<version>` and `:latest`), and publishes the Git tag and GitHub Release.

## 3. Dual-Backend Physical Split & Zero-Downtime Hot Reload

1. **24/7 Stateless `api-server` (Go, default port `10620`)**:
   - Connects to external MySQL 8.0+ / MariaDB 10.6+ via least-privilege `ode_api_ro` (`SELECT` + `INSERT` on `daily_editions` only).
   - Mounts `/etc/localtime:/etc/localtime:ro` for server-local midnight rollover and swaps in-memory sampling snapshots (`[]WordMeta`) lock-free via `sync/atomic.Pointer` when `dataset_meta.version` increments, eliminating slow `ORDER BY RAND()` scans ([3,500s vs 0.637s MySQL benchmark](https://jan.kneschke.de/projects/mysql/order-by-rand/)).
2. **Run-to-Completion `etl-worker` (Python 3.12 in `scripts/`)**:
   - Runs via `docker compose --profile etl run --rm etl-worker`, swaps `word_random_buckets` atomically via `RENAME TABLE`, increments `dataset_meta.version`, and exits immediately.

## 4. Dual-Track 8-Format Content Negotiation & Google Style Compliance

- **Negotiation Priority**: `?format=<fmt>` > URL extension (`.json`, `.txt`, `.csv`, `.xml`, `.yaml`, `.md`, `.svg`, `.js`) > RFC 9110 `Accept` header > `application/json`, always emitting [Vary: Accept](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary) and [Access-Control-Expose-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers).
- **Style Guides**: Enforces [Google Go Style Guide](https://google.github.io/styleguide/go/), [Google Python Style Guide](https://google.github.io/styleguide/pyguide.html), [Google Shell Style Guide](https://google.github.io/styleguide/shellguide.html), [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html), and [Google HTML/CSS Style Guide](https://google.github.io/styleguide/htmlcssguide.html).
