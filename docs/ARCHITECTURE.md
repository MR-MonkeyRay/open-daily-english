# Architecture & Engineering Standards (`open-daily-english`)

## 1. Repository Layout & Self-Contained `deployments/` Topology

The repository follows the official Go team [Organizing a Go module — Server project](https://go.dev/doc/modules/layout) layout with `go.mod` and semantic `VERSION` at the repository root, compiler-enforced private packages ([Go 1.4 internal packages](https://go.dev/doc/go1.4)) under `internal/`, build scripts and Dockerfiles under `build/`, and a 100% self-contained deployment directory under `deployments/` ([golang-standards/project-layout](https://github.com/golang-standards/project-layout)):

```text
open-daily-english/
├── go.mod / go.sum                # Root Go module (github.com/MR-MonkeyRay/open-daily-english)
├── VERSION                        # Canonical SemVer version file (e.g. v0.1.0)
├── Makefile                       # Unified fmt, vet, test, build, package, and deploy targets
├── .github/workflows/ci.yml       # CI test pipeline + main-branch idempotent tag/GHCR publisher
├── configs/                       # Default YAML configs for local development & image defaults
│   ├── api.yaml
│   └── etl.yaml
├── cmd/
│   └── api-server/main.go         # Stateless HTTP API entrypoint (-config & -version flags)
├── internal/
│   ├── clock/                     # Timezone resolution & local midnight rollover utilities
│   ├── config/                    # Strict KnownFields YAML parser & schema validator
│   ├── formatter/                 # Dual-track 8-format content negotiator & renderers
│   ├── handler/                   # Go 1.22+ ServeMux routing, opt-in limiter & RFC 9457 errors
│   ├── lexicon/                   # Domain structs (Word, Sense, Example, Quote, Envelope)
│   ├── reloader/                  # Lock-free atomic.Pointer[sampler.Snapshot] hot reloader
│   ├── sampler/                   # Dense in-memory bucketed O(1) random & seeded sampler
│   ├── store/                     # Least-privilege MySQL pool & INSERT IGNORE daily edition
│   └── version/                   # Build-time -ldflags version & VCS metadata provider
├── build/
│   ├── build.sh                   # Unified binary, release tarball, and container build script
│   └── package/                   # Multi-stage Dockerfiles (TZ=Asia/Shanghai, USER 1000:1000)
├── deployments/                   # Self-contained deployment tree (bind mounts only, no named volumes)
│   ├── docker-compose.yml         # Pull-only GHCR deployment (user: "1000:1000", 10620/10621)
│   ├── configs/                   # Tracked deployment YAML templates (*.example.yaml)
│   │   ├── api.example.yaml
│   │   └── etl.example.yaml
│   ├── data/etl/                  # Host directory bind mount for ETL cache
│   └── nginx/nginx.conf           # Rootless Nginx gateway (:10620 -> :10621 + limit_req_zone)
├── api/openapi.yaml               # OpenAPI 3.1 contract
├── web/                           # Vue 3 + TypeScript + Vite SPA (dev port 10620 -> 10621)
└── scripts/                       # Python 3.12 run-to-completion etl-worker + MySQL DDL/grants
```

## 2. YAML Configuration, Rootless `1000:1000` Security & Gateway Rate Limiting

- **Strict YAML Configuration & Synced Deployment Examples**: Both `api-server` and `etl-worker` load configuration exclusively from YAML files (`-config` / `--config`) with unknown-key rejection. Unit tests in `internal/config/config_test.go` and `scripts/tests/test_etl.py` verify that `deployments/configs/{api,etl}.example.yaml` remain strictly synchronized with `configs/{api,etl}.yaml`.
- **Current-Directory Bind Mounts & `1000:1000` User Enforcement**:
  - `deployments/docker-compose.yml` uses only `./...` bind mounts inside `deployments/` (`./configs/api.yaml`, `./configs/etl.yaml`, `./nginx/nginx.conf`, `./data/etl`), completely eliminating opaque Docker-managed named volumes.
  - All three images (`Dockerfile.api`, `Dockerfile.web`, `Dockerfile.etl`) set `ENV TZ=Asia/Shanghai` and `USER 1000:1000`, and `deployments/docker-compose.yml` enforces `user: "1000:1000"`. `deployments/nginx/nginx.conf` writes PID and proxy temp files under `/tmp` so Nginx runs cleanly without root privileges.
- **Sequential Service Ports & Gateway-First Rate Limiting**:
  - **`10620` (`web-gateway`)**: Serves SPA static assets, proxies `/api/` and `/healthz` to `api-server:10621`, and enforces IP rate limiting via `limit_req_zone` (`25r/s`, `burst=50`).
  - **`10621` (`api-server`)**: Stateless Go backend with `security.rate_limit.enabled: false` by default (configurable to `true` when exposed directly without Nginx).

## 3. Dual-Backend Split, Hot Reload & Content Negotiation

1. **24/7 Stateless `api-server`**: Uses least-privilege `ode_api_ro` (`SELECT` + `INSERT` on `daily_editions` only) and swaps dense in-memory sampling buckets (`[]WordMeta`) lock-free via `sync/atomic.Pointer` when `dataset_meta.version` advances, avoiding `ORDER BY RAND()` full-table scans ([3,500s vs 0.637s MySQL benchmark](https://jan.kneschke.de/projects/mysql/order-by-rand/)).
2. **Run-to-Completion `etl-worker`**: Normalizes open-license corpora, atomically swaps `word_random_buckets` via `RENAME TABLE`, increments `dataset_meta.version`, verifies integrity, and exits immediately.
3. **8-Format Content Negotiation & Style Guides**: Resolves `?format=<fmt>` > `.ext` > `Accept` > `application/json` with [Vary: Accept](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary) and [Access-Control-Expose-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers), strictly following [Google Go](https://google.github.io/styleguide/go/), [Python](https://google.github.io/styleguide/pyguide.html), [Shell](https://google.github.io/styleguide/shellguide.html), [TypeScript](https://google.github.io/styleguide/tsguide.html), and [HTML/CSS](https://google.github.io/styleguide/htmlcssguide.html) Style Guides.
