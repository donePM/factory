# donePM factory

Eine Software Factory: Tickets werden zu Ausführungspaketen, ein Worker lässt einen Coding-Agenten
(Claude Code) in einem eigenen Git-Worktree daran arbeiten, prüft das Ergebnis mit den Kommandos des
Projekts und integriert es per Fast-Forward in den Ziel-Branch – oder wartet auf eine Freigabe.

Postgres ist die einzige Quelle der Wahrheit (Leases, State Machine, Audit-Log in `state_transitions`).

- Architektur: [`docs/architecture/01-architecture-and-policies.md`](docs/architecture/01-architecture-and-policies.md)
- Schema: [`docs/architecture/02-schema.sql`](docs/architecture/02-schema.sql)
- State Machine und MVP: [`docs/architecture/03-state-machine-and-mvp.md`](docs/architecture/03-state-machine-and-mvp.md)
- Entscheidungen in Slice 1: [`docs/architecture/04-slice-1-decisions.md`](docs/architecture/04-slice-1-decisions.md)
- Entscheidungen in Slice 2: [`docs/architecture/05-slice-2-decisions.md`](docs/architecture/05-slice-2-decisions.md)

## Stand: Slice 2

CLI, Worker und lokale Web-UI für `SMALL_TASK`-Pakete: `READY → IMPLEMENTING → VERIFYING_LOCAL →
SECURITY_REVIEW → AWAITING_INTEGRATION → INTEGRATING → COMPLETED`, mit Re-Loops bei Verify-Fehlern,
Security-Findings und Rebase-Konflikten, Budgets, PR-Size-Guardrails, Eskalation, Reset und menschlicher
Freigabe. Die GitHub-PR-API folgt in Slice 3.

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

### Web-UI

```bash
docker compose --profile ui up -d --build factory-ui
```

Dann http://127.0.0.1:8080 öffnen: alle Pakete mit State und Zählern, pro Paket die Transition-Historie,
Security-Reviews, `git diff --stat`, Eskalationsdetails mit Log und die Buttons Approve, Retry, Reset und
Abort. Die UI hat keinen Login und hängt nur an `127.0.0.1`; wer einen anderen Port nimmt, muss `ORIGIN`
im Compose mitändern, sonst lehnt sie Formulare mit 403 ab.

### Smoke-Test mit echtem Claude

1. `.env` mit `FACTORY_DATA_DIR` und `CLAUDE_CODE_OAUTH_TOKEN` füllen, Postgres starten, migrieren (oben).
2. Ein Test-Repo anlegen, auf das `GITHUB_TOKEN` pushen darf, und es mit `factory project add` eintragen.
3. Ein kleines Ticket mit `factory item add` anlegen und `docker compose up -d factory-worker` starten.
4. Fortschritt in der UI oder mit `factory package show <id>` verfolgen: Das Paket läuft durch
   `IMPLEMENTING`, `VERIFYING_LOCAL` und `SECURITY_REVIEW` und landet als Fast-Forward auf `main`.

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
| `factory reset <id> --to <state>`    | `ready` (frischer Branch) oder `implementing` (Branch behalten), optional `--note`       |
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
Die UI auf dem Host: `DATABASE_URL=... FACTORY_DATA_DIR=... pnpm ui:dev` (http://127.0.0.1:8080, ohne
CSRF-Prüfung; die greift nur im Build mit `ORIGIN`).
