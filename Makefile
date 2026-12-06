# Komfort-Ziele für den lokalen Betrieb. `make` ohne Ziel zeigt die Hilfe.
# `down` stoppt alles inklusive UI und behält die Daten (kein `-v`).

COMPOSE := docker compose --profile ui
CLI := docker compose run --rm factory-worker factory
BACKUP ?= backup-$(shell date +%Y%m%d-%H%M%S).sql

.DEFAULT_GOAL := help
.PHONY: help up ui fake down restart ps logs build migrate cli psql db-backup check

help: ## Zeigt diese Hilfe
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  \033[36m%-10s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

up: ## Startet Postgres und Worker
	docker compose up -d postgres factory-worker

ui: ## Baut und startet die Web-UI (http://127.0.0.1:8080)
	$(COMPOSE) up -d --build factory-ui

fake: ## Startet den Worker mit Fake-Runner und 10 s Ingest-Intervall
	FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d postgres factory-worker

down: ## Stoppt alle Container inklusive UI, die Daten bleiben
	$(COMPOSE) down

restart: ## Startet den Worker neu
	docker compose restart factory-worker

ps: ## Zeigt alle Container inklusive UI
	$(COMPOSE) ps

logs: ## Folgt den Worker-Logs (S=<dienst> für einen anderen Dienst)
	docker compose logs -f $(or $(S),factory-worker)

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

check: ## Lint, Typecheck und Tests auf dem Host (Postgres muss laufen)
	pnpm lint && pnpm typecheck && pnpm test
