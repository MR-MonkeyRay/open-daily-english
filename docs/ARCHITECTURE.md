# Architecture & Engineering Standards (`open-daily-english`)

## 1. Repository Layout & Configuration Architecture

The repository follows the official Go team [Organizing a Go module — Server project](https://go.dev/doc/modules/layout) layout with `go.mod` and semantic `VERSION` at the repository root, compiler-enforced private packages ([Go 1.4 internal packages](https://go.dev/doc/go1.4)) under `internal/`, structured YAML configuration files under `configs/`, build scripts and Dockerfiles under `build/`, and pure deployment manifests under `deployments/` ([golang-standards/project-layout](https://github.com/golang-standards/project-layout)):

```text
open-daily-english/
├── go.mod / go.sum                # Root Go module (github.com/MR-MonkeyRay/open-daily-english)
├── VERSION                        # Canonical SemVer version file (e.g. v0.1.0)
├── Makefile                       # Unified fmt, vet, test, build, package, and deploy targets
├── .github/workflows/ci.yml       # CI test pipeline + main-branch idempotent tag/GHCR publisher
├── configs/
│   ├── api.yaml                   # Structured YAML config for api-server (port 10621)
│   └── etl.yaml                   # Structured YAML config for etl-worker batch job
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
│   └── package/                   # Multi-stage Dockerfiles (default ENV TZ=Asia/Shanghai)
├── deployments/
│   ├── docker-compose.yml         # Pull-only GHCR deployment (10620 web / 10621 api)
│   └── nginx/nginx.conf           # Nginx gateway (:10620 -> api-server:10621 + limit_req_zone)
├── api/openapi.yaml               # OpenAPI 3.1 contract
├── web/                           # Vue 3 + TypeScript + Vite SPA (dev port 10620 -> 10621)
└── scripts/                       # Python 3.12 run-to-completion etl-worker + MySQL DDL/grants
```

## 2. File-Based YAML Configuration, Timezone & Sequential Ports

- **Strict YAML Configuration (Zero Env Overrides)**: Both `api-server` (`configs/api.yaml` via `gopkg.in/yaml.v3` `KnownFields(true)`) and `etl-worker` (`configs/etl.yaml` via `scripts/ode_etl/config.py`) read all runtime settings strictly from YAML files passed via `-config` / `--config`, rejecting unknown keys at startup so configuration typos fail fast.
- **Default `Asia/Shanghai` Timezone in Dockerfiles**: `build/package/Dockerfile.{api,web,etl}` install `tzdata` and set `ENV TZ=Asia/Shanghai` directly inside the image layers. Operators only need to populate `server.timezone` in `configs/api.yaml` when overriding `Asia/Shanghai`.
- **Sequential Service Ports & Gateway-First Rate Limiting**:
  - **`10620` (`web-gateway` / Nginx & Vite)**: Hosts static SPA bundles, reverse-proxies `/api/` and `/healthz` to `api-server:10621`, and enforces IP rate limiting via `limit_req_zone` (`25r/s`, `burst=50`), returning RFC 9457 `application/problem+json` on HTTP `429`.
  - **`10621` (`api-server` / Go)**: Stateless REST backend. `security.rate_limit.enabled` in `configs/api.yaml` defaults to `false` to avoid redundant double-throttling behind Nginx, while preserving `requests_per_second` and `burst` settings so operators exposing `:10621` directly can flip `enabled: true`.

## 3. Dual-Backend Split, Hot Reload & Content Negotiation

1. **24/7 Stateless `api-server`**: Uses least-privilege `ode_api_ro` (`SELECT` + `INSERT` on `daily_editions` only) and swaps dense in-memory sampling buckets (`[]WordMeta`) lock-free via `sync/atomic.Pointer` when `dataset_meta.version` advances, avoiding `ORDER BY RAND()` full-table scans ([3,500s vs 0.637s MySQL benchmark](https://jan.kneschke.de/projects/mysql/order-by-rand/)).
2. **Run-to-Completion `etl-worker`**: Normalizes open-license corpora, atomically swaps `word_random_buckets` via `RENAME TABLE`, increments `dataset_meta.version`, verifies integrity, and exits immediately.
3. **8-Format Content Negotiation & Style Guides**: Resolves `?format=<fmt>` > `.ext` > `Accept` > `application/json` with [Vary: Accept](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary) and [Access-Control-Expose-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers), strictly following [Google Go](https://google.github.io/styleguide/go/), [Python](https://google.github.io/styleguide/pyguide.html), [Shell](https://google.github.io/styleguide/shellguide.html), [TypeScript](https://google.github.io/styleguide/tsguide.html), and [HTML/CSS](https://google.github.io/styleguide/htmlcssguide.html) Style Guides.
