.PHONY: all fmt vet lint check-version test test-go test-etl test-web build-api build-etl build-web package images etl-seed deploy-init compose-up compose-etl compose-down clean

GO ?= go
NPM ?= npm
COMPOSE_FILE := deployments/docker-compose.yml
ETL_MODE ?= incremental
RACE_FLAG := $(shell [ "$$($(GO) env CGO_ENABLED)" = "1" ] && echo "-race")

all: fmt vet test build-api build-etl build-web

fmt:
	gofmt -s -w cmd internal

vet:
	$(GO) vet ./cmd/... ./internal/...

lint:
	golangci-lint run ./cmd/... ./internal/...

check-version:
	./build/check-version.sh

# test-go already includes the Go ETL tests.
test: test-go test-web

# Live packages share a seeded database and reset the disposable ETL schema.
test-go:
	$(GO) test -v $(if $(TEST_MYSQL_PORT),-p 1) $(RACE_FLAG) ./cmd/... ./internal/...

test-etl:
	$(GO) test -p 1 $(RACE_FLAG) ./internal/etl/... ./cmd/ode-etl/...

test-web:
	cd web && $(NPM) run lint && $(NPM) test && $(NPM) run typecheck

build-api:
	./build/build.sh api

build-etl:
	./build/build.sh etl

build-web:
	./build/build.sh web

package:
	./build/build.sh package

images:
	./build/build.sh images

etl-seed: deploy-init
	$(GO) run ./cmd/ode-etl --config deployments/configs/etl.yaml --mode seed

deploy-init:
	mkdir -p deployments/data/api deployments/data/etl
	@for name in api etl; do \
		file=deployments/configs/$$name.yaml; \
		if [ ! -e "$$file" ]; then install -m 600 deployments/configs/$$name.example.yaml "$$file" || exit 1; fi; \
		[ -f "$$file" ] || { echo "$$file must be a regular file" >&2; exit 1; }; \
	done

compose-up:
	docker compose -f $(COMPOSE_FILE) up -d api-server web-gateway

compose-etl:
	docker compose -f $(COMPOSE_FILE) exec api-server ode-etl --mode $(ETL_MODE)

compose-down:
	docker compose -f $(COMPOSE_FILE) down

clean:
	rm -rf bin dist web/dist web/coverage coverage.out
