.PHONY: all fmt vet test test-go test-etl test-web build-api build-web package images etl-seed deploy-init compose-up compose-etl compose-down clean

GO ?= go
PYTHON ?= python3
NPM ?= npm
COMPOSE_FILE := deployments/docker-compose.yml
ETL_MODE ?= incremental
RACE_FLAG := $(shell [ "$$($(GO) env CGO_ENABLED)" = "1" ] && echo "-race")

all: fmt vet test build-api build-web

fmt:
	gofmt -s -w .

vet:
	$(GO) vet ./...

test: test-go test-etl test-web

test-go:
	$(GO) test -v $(RACE_FLAG) ./...

test-etl:
	PYTHONPATH=scripts $(PYTHON) -m pytest -v scripts/tests

test-web:
	cd web && $(NPM) run lint && $(NPM) test && $(NPM) run typecheck

build-api:
	./build/build.sh api

build-web:
	./build/build.sh web

package:
	./build/build.sh package

images:
	./build/build.sh images

etl-seed: deploy-init
	PYTHONPATH=scripts $(PYTHON) scripts/run_etl.py --config deployments/configs/etl.yaml --mode seed

deploy-init:
	mkdir -p deployments/data/api deployments/data/etl
	[ -f deployments/configs/api.yaml ] || cp deployments/configs/api.example.yaml deployments/configs/api.yaml
	[ -f deployments/configs/etl.yaml ] || cp deployments/configs/etl.example.yaml deployments/configs/etl.yaml

compose-up: deploy-init
	docker compose -f $(COMPOSE_FILE) up -d api-server web-gateway

compose-etl: deploy-init
	docker compose -f $(COMPOSE_FILE) exec api-server ode-etl --mode $(ETL_MODE)

compose-down:
	docker compose -f $(COMPOSE_FILE) down

clean:
	rm -rf bin dist web/dist web/coverage coverage.out .pytest_cache scripts/.pytest_cache
