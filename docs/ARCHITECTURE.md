# Architecture & Engineering Standards (`open-daily-english`)

## 1. Repository Layout (Official Go Server Module Standard)

The repository follows the official Go team [Organizing a Go module — Server project](https://go.dev/doc/modules/layout) layout with `go.mod` at the repository root, executable entrypoints under `cmd/`, and compiler-enforced private packages (`go1.4` [internal packages](https://go.dev/doc/go1.4)) under `internal/`. In accordance with Russ Cox's guidance in [golang-standards/project-layout#117](https://github.com/golang-standards/project-layout/issues/117), we avoid artificial `pkg/` wrappers and generic `model/` or `util/` catch-all packages, retaining clean top-level directories (`api/`, `web/`, `scripts/`, `deployments/`, `docs/`) for non-Go assets:

```text
open-daily-english/
├── go.mod / go.sum                # Root Go module (github.com/MR-MonkeyRay/open-daily-english)
├── Makefile                       # Unified fmt, vet, test, build, and Compose workflows
├── docker-compose.yml             # Production topology (external MySQL; profiles: ["etl"])
├── .dockerignore / .env.example   # Build isolation & environment template
├── cmd/
│   └── api-server/main.go         # Stateless HTTP API entrypoint & graceful shutdown
├── internal/
│   ├── clock/                     # Host /etc/localtime local midnight rollover & TZ offset
│   ├── config/                    # Environment variable loader & MySQL DSN builder
│   ├── lexicon/                   # Domain structs (Word, Sense, Example, Quote, Envelope)
│   ├── sampler/                   # Dense in-memory bucketed O(1) random & seeded sampler
│   ├── store/                     # Least-privilege MySQL queries & INSERT IGNORE daily edition
│   ├── reloader/                  # Lock-free atomic.Pointer[sampler.Snapshot] hot reloader
│   ├── formatter/                 # Dual-track 8-format content negotiator & renderers
│   └── handler/                   # Go 1.22+ ServeMux routing, IP token-bucket & RFC 9457 errors
├── api/
│   └── openapi.yaml               # OpenAPI 3.1 contract
├── web/                           # Vue 3 + TypeScript + Vite SPA (0ms prefetch + API Playground)
├── scripts/                       # Python 3.12 run-to-completion etl-worker + MySQL DDL/grants
└── deployments/                   # Multi-stage Dockerfiles (api, web, etl) + Nginx gateway config
```

## 2. Dual-Backend Physical Split & Zero-Downtime Hot Reload

1. **24/7 Stateless `api-server` (Go)**:
   - Connects to external MySQL 8.0+ / MariaDB 10.6+ via a least-privilege account (`ode_api_ro`: `SELECT` on lexical tables + `INSERT` on `daily_editions` only; zero `UPDATE`/`DELETE`/`DROP` privileges).
   - Mounts `/etc/localtime:/etc/localtime:ro` from the host machine so daily word/quote rollover occurs strictly at `00:00:00` in the server's local timezone. Concurrent midnight requests converge safely via deterministic `HMAC-SHA256(date, salt)` candidate selection plus `INSERT IGNORE INTO daily_editions` and read-back.
   - Replaces `ORDER BY RAND()` full-table scans ([3,500s vs 0.637s MySQL benchmark](https://jan.kneschke.de/projects/mysql/order-by-rand/)) with an in-memory dense array (`[]WordMeta`, ~20 bytes/word) swapped atomically via `sync/atomic.Pointer[sampler.Snapshot]` whenever `dataset_meta.version` advances.

2. **Run-to-Completion `etl-worker` (Python 3.12 in `scripts/`)**:
   - Invoked on demand or via host cron (`docker compose --profile etl run --rm etl-worker`), exiting immediately upon completion so zero Python memory remains resident during normal serving.
   - Normalizes open-license corpora (`ECDICT`, `Kaikki/Wiktionary`, `OEWN 2025+`, `COW v1.1`, `CEFR-J / NGSL 1.2`, `Tatoeba / ManyThings`), populates a staging shadow table `word_random_buckets_staging`, swaps it atomically via `RENAME TABLE`, and increments `dataset_meta.version`.

## 3. Dual-Track 8-Format Content Negotiation

Inspired by [icanhazdadjoke](https://icanhazdadjoke.com/api), [wttr.in](https://github.com/chubin/wttr.in), and [MDN HTTP Content Negotiation](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Content_negotiation):
- **Priority**: `?format=<fmt>` query parameter > URL extension suffix (`.json`, `.txt`, `.csv`, `.xml`, `.yaml`, `.md`, `.svg`, `.js`) > weighted RFC 9110 `Accept` header (`q=` quality factors) > default `application/json`.
- **Cache Safety**: Every response sets [Vary: Accept](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary) and [Access-Control-Expose-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers) so CDN/Nginx caches and browser clients never mix representations.

## 4. Google Style Guides Compliance

All source files adhere strictly to the corresponding canonical Google Style Guides:
- **Go**: [Google Go Style Guide](https://google.github.io/styleguide/go/) ([Decisions](https://google.github.io/styleguide/go/decisions), [Best Practices](https://google.github.io/styleguide/go/best-practices.html)) — `gofmt -s`, uniform initialisms (`ID`, `IPA`, `CEFR`, `POS`, `URL`, `SQL`), no package-name stutter, consumer-side interfaces, lowercase error strings, and table-driven tests with `google/go-cmp/cmp` (`cmp.Diff(want, got)`).
- **Python**: [Google Python Style Guide](https://google.github.io/styleguide/pyguide.html) — module-level imports, `Args:`/`Returns:`/`Raises:` docstrings, `logging` lazy `%s` formatting, and context-managed MySQL connections.
- **Shell**: [Google Shell Style Guide](https://google.github.io/styleguide/shellguide.html) — `#!/bin/bash`, `set -euo pipefail`, `readonly` constants, function header blocks, `err()` to `STDERR`, and `main "$@"`.
- **TypeScript & HTML/CSS**: [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html) & [Google HTML/CSS Style Guide](https://google.github.io/styleguide/htmlcssguide.html) — named exports only, zero `any`, `snake_case.ts` module filenames, lowercase `<!doctype html>`, and zero inline `style=""` attributes.
