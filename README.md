# donePM factory

Eine Software Factory: Tickets werden zu Ausführungspaketen, ein Worker lässt einen Coding-Agenten
(Claude Code) in einem eigenen Git-Worktree daran arbeiten, prüft das Ergebnis mit den Kommandos des
Projekts und integriert es per Fast-Forward in den Ziel-Branch – oder wartet auf eine Freigabe.

Postgres ist die einzige Quelle der Wahrheit (Leases, State Machine, Audit-Log in `state_transitions`).

- Architektur: [`docs/architecture/01-architecture-and-policies.md`](docs/architecture/01-architecture-and-policies.md)
- Schema: [`docs/architecture/02-schema.sql`](docs/architecture/02-schema.sql)
- State Machine und MVP: [`docs/architecture/03-state-machine-and-mvp.md`](docs/architecture/03-state-machine-and-mvp.md)
- Entscheidungen in Slice 1: [`docs/architecture/04-slice-1-decisions.md`](docs/architecture/04-slice-1-decisions.md)

## Stand: Slice 1

CLI und Worker für `SMALL_TASK`-Pakete: `READY → IMPLEMENTING → VERIFYING_LOCAL → AWAITING_INTEGRATION →
INTEGRATING → COMPLETED`, mit Re-Loops bei Verify-Fehlern und Rebase-Konflikten, Budgets, Eskalation und
menschlicher Freigabe. Die UI folgt in Slice 2, die GitHub-PR-API in Slice 3.

## Quickstart (Docker)

Voraussetzungen: Docker und ein Claude-Token (`claude setup-token`) oder ein Anthropic-API-Key.

```bash
cp .env.example .env   # FACTORY_DATA_DIR (absoluter Host-Pfad) und Token eintragen
docker compose up -d postgres
docker compose run --rm factory-worker factory migrate
```

Projekt und Ticket anlegen, dann den Worker starten:

```bash
docker compose run --rm factory-worker factory project add --slug demo --name Demo \
  --repo https://github.com/you/demo.git --branch main --commands /remotes/commands.json
docker compose run --rm factory-worker factory item add --project demo \
  --title "Fix typo in README" --body "Replace 'teh' with 'the' in README.md" --scope 'README.md'
docker compose up -d factory-worker
docker compose run --rm factory-worker factory package list
```

`commands.json` beschreibt, wie das Projekt geprüft wird (fehlende Schlüssel werden übersprungen):

```json
{ "setup": "composer install --no-interaction", "lint": "vendor/bin/pint --test", "test": "php artisan test" }
```

Die Policy (`--policy policy.json`) ist optional; Standardwerte stehen in Dokument 01 §4.2. Ohne Policy
merged die Factory `SMALL_TASK`-Pakete automatisch, außer sie ändern `database/migrations/**`,
`app/Domain/Auth/**` oder `app/Domain/Billing/**`.

Für Experimente ohne GitHub: ein Bare-Repo unter `./.local-remotes/demo.git` anlegen und als
`--repo file:///remotes/demo.git` eintragen. Mit `FACTORY_RUNNER=fake` arbeitet der Worker ohne
Claude: der Fake-Runner schreibt Dateien aus Blöcken der Form ` ```file:pfad ` im Ticket-Text.

## Bedienung

| Befehl                               | Zweck                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| `factory migrate`                    | Migrationen anwenden (idempotent)                                                        |
| `factory project add`                | Projekt anlegen (`--slug --name --repo [--branch --commands --policy]`)                  |
| `factory item add`                   | Ticket und Paket anlegen (`--project --title --body/--body-file [--scope --depends-on]`) |
| `factory package list` / `show <id>` | Pakete und ihren Verlauf ansehen (ID-Präfix genügt)                                      |
| `factory approve <id>`               | Freigabe aus `AWAITING_HUMAN_APPROVAL`                                                   |
| `factory retry <id> [--note]`        | eskaliertes Paket neu anstoßen, optional mit Hinweis an den Coder                        |
| `factory cancel <id>`                | Paket abbrechen                                                                          |
| `factory worker`                     | Worker-Loop (SIGTERM gibt die Lease sauber zurück)                                       |

Worktrees liegen unter `$FACTORY_DATA_DIR/worktrees/<projekt>/pkg-<id>` und lassen sich auf dem Host
in der IDE öffnen; vollständige Logs unter `$FACTORY_DATA_DIR/artifacts/pkg-<id>/`.
Mehrere Worker: `docker compose up -d --scale factory-worker=2`.

## Entwicklung

Node 26 (Type Stripping, kein Build-Schritt), pnpm, TypeScript 7 nur für den Typecheck.

```bash
pnpm install
docker compose up -d postgres
pnpm lint && pnpm typecheck && pnpm test
```

Tests laufen gegen echten Postgres (`TEST_DATABASE_URL`, Standard: die Compose-Datenbank; jede Testdatei
legt eine eigene Datenbank an) und echte Git-Repos unter `file://`.
Die CLI auf dem Host: `DATABASE_URL=... pnpm factory <befehl>`.
