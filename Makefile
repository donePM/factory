# Komfort-Ziele für den lokalen Betrieb. `make` ohne Ziel zeigt die Hilfe.
# `down` stoppt alles inklusive UI und behält die Daten (kein `-v`).

COMPOSE := docker compose --profile ui
CLI := docker compose run --rm factory-worker factory
BACKUP ?= backup-$(shell date +%Y%m%d-%H%M%S).sql

.DEFAULT_GOAL := help
.PHONY: help up worker worker-stop ui fake down restart ps logs build migrate cli psql db-backup check setup-project

help: ## Zeigt diese Hilfe
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

HOST := scripts/host-worker.sh

up: ## Startet Postgres und Worker, auf dem Mac auch den Host-Worker für macos-Projekte
	docker compose up -d --wait postgres factory-worker
	@if $(HOST) needed; then $(HOST) up; fi

worker: ## Startet einen weiteren Host-Worker für macos-Projekte (mehrfach aufrufbar, `make down` stoppt alle)
	@$(HOST) add

worker-stop: ## Stoppt den zuletzt gestarteten weiteren Host-Worker (N=2 für einen bestimmten)
	@$(HOST) stop

ui: ## Baut und startet die Web-UI und öffnet sie im Browser
	$(COMPOSE) up -d --build factory-ui
	@echo "UI: http://127.0.0.1:8080"
	@open http://127.0.0.1:8080 2>/dev/null || xdg-open http://127.0.0.1:8080 >/dev/null 2>&1 || true

fake: ## Startet den Worker mit Fake-Runner und 10 s Ingest-Intervall
	FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d postgres factory-worker

down: ## Stoppt Host-Worker und alle Container inklusive UI, die Daten bleiben
	@$(HOST) down
	$(COMPOSE) down

restart: ## Startet den Worker neu (und den Host-Worker, falls er läuft)
	docker compose restart factory-worker
	@if $(HOST) status | grep -q 'läuft (' ; then $(HOST) down && $(HOST) up; fi

ps: ## Zeigt alle Container inklusive UI und den Host-Worker
	$(COMPOSE) ps
	@$(HOST) status

logs: ## Folgt den Worker-Logs (S=<dienst> für einen anderen Dienst, S=host für den Host-Worker, N=2 für den zweiten)
	@if [ "$(S)" = host ]; then $(HOST) logs; else docker compose logs -f $(or $(S),factory-worker); fi

build: ## Baut Worker- und UI-Image neu
	$(COMPOSE) build factory-worker factory-ui

migrate: ## Führt die DB-Migrationen aus
	$(CLI) migrate

cli: ## Ruft die CLI im Container auf, z. B. make cli ARGS="package list"
	$(CLI) $(ARGS)

psql: ## Öffnet psql auf der lokalen DB
	docker exec -it factory-postgres psql -U factory software_factory

db-backup: ## Schreibt einen pg_dump nach backup-<zeit>.sql (BACKUP=<datei>)
	docker exec factory-postgres pg_dump -U factory software_factory > $(BACKUP)
	@echo "Backup: $(BACKUP)"

setup-project: ## Richtet einen Ordner mit PRD und Mockups als Factory-Projekt ein (DIR=<ordner>)
	@test -n "$(DIR)" || { echo "DIR=<ordner> fehlt, z. B. make setup-project DIR=../folio" >&2; exit 1; }
	docker compose up -d --wait postgres
	@set -a; . ./.env; set +a; node apps/factory/src/cli/main.ts project init "$(DIR)"

check: ## Lint, Typecheck und Tests auf dem Host (Postgres muss laufen)
	pnpm lint && pnpm typecheck && pnpm test
