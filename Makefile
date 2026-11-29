.PHONY: all fmt vet test test-go test-etl build-api build-web etl-seed compose-up compose-down clean

GO ?= go
PYTHON ?= python3
NPM ?= npm

all: fmt vet test build-api build-web

fmt:
	gofmt -s -w .

vet:
	$(GO) vet ./...

test: test-go test-etl

test-go:
	$(GO) test -v -race ./...

test-etl:
	PYTHONPATH=scripts $(PYTHON) -m pytest -v scripts/tests/test_etl.py

build-api:
	mkdir -p bin
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags="-s -w" -o bin/api-server ./cmd/api-server

build-web:
	cd web && $(NPM) install && $(NPM) run build

etl-seed:
	PYTHONPATH=scripts $(PYTHON) scripts/run_etl.py --mode seed
	PYTHONPATH=scripts $(PYTHON) scripts/verify_import.py

compose-up:
	docker compose up -d --build api-server web-gateway

compose-etl:
	docker compose --profile etl run --rm --build etl-worker

compose-down:
	docker compose down

clean:
	rm -rf bin web/dist .pytest_cache scripts/.pytest_cache
