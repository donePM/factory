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
- Entscheidungen in Slice 3: [`docs/architecture/06-slice-3-decisions.md`](docs/architecture/06-slice-3-decisions.md)
- Entscheidungen in Slice 4: [`docs/architecture/07-slice-4-decisions.md`](docs/architecture/07-slice-4-decisions.md)
- GitHub App und Login: [`docs/architecture/08-github-app-decisions.md`](docs/architecture/08-github-app-decisions.md)
- Entscheidungen in Slice 5: [`docs/architecture/09-slice-5-decisions.md`](docs/architecture/09-slice-5-decisions.md)
- Entscheidungen in Slice 6: [`docs/architecture/10-slice-6-decisions.md`](docs/architecture/10-slice-6-decisions.md)
- Roadmap Slice 4–6: [`docs/architecture/04-roadmap-slices-4-to-6.md`](docs/architecture/04-roadmap-slices-4-to-6.md)

## Stand: Slice 6

CLI, Worker und lokale Web-UI für `SMALL_TASK`-, `PRD_FEATURE`-, `PR_REMEDIATION`- und
`DEPENDABOT_BATCH`-Pakete: `READY → IMPLEMENTING →
VERIFYING_LOCAL → SECURITY_REVIEW → REVIEWING → AWAITING_INTEGRATION → INTEGRATING → COMPLETED`, mit
Re-Loops bei Verify-Fehlern, Security- und Review-Findings und Rebase-Konflikten, Budgets,
PR-Size-Guardrails, Eskalation, Reset und menschlicher Freigabe. Tickets kommen per Hand, aus GitHub
(Issues, PRs) oder aus Jira. Pakete ohne Auto-Merge bekommen einen GitHub-PR.

Neu in Slice 6:

- Pakete mit überlappendem Scope warten in `READY`; bei PRDs zählen auch die Dateien aus dem Plan.
- Tokens und Kosten pro Paket und pro Übergang; `budgets.max_tokens_per_package` in der Policy
  eskaliert ein Paket, sobald es das Limit erreicht.
- `factory project add --target local|hybrid|cloud`; ein Worker zieht nur Projekte aus
  `WORKER_EXECUTION_TARGETS` (Standard `local,hybrid`).
- Housekeeping im Ingest-Intervall: entfernt Worktrees fertiger Pakete und abgelaufene Branch-Locks.
- `--target macos` für Projekte, die nur auf dem Mac bauen (Swift); der Container-Worker zieht sie nie
  (Doku 11).

Neu in Slice 5 (Web-UI):

- Startseite mit Kacheln pro Projekt: aktiv, wartet, eskaliert, Vorschläge, Outbox.
- Eskalierte Pakete: neu planen (Rescope), aufteilen (Split) oder nach eigenem Fix auf dem Branch
  fortsetzen.
- Gruppierungsvorschläge unter `/suggestions` annehmen oder verwerfen.
- Pro Projekt (`/projects/<slug>`) `commands_json`, `policy_json` und die Sources bearbeiten.

Neu in Slice 4:

- PRDs (`item add --kind prd` oder Label `prd`) werden erst geplant und bei mehr als `max_files` Dateien
  in Teilpakete zerlegt, die nacheinander laufen.
- PRs mit dem Label `factory:fix` repariert die Factory auf ihrem eigenen Branch (rote Checks, Konflikte)
  und kommentiert den PR. Sie merged ihn nicht.
- Dependabot-PRs werden pro PR nach dem Cool-Down gebündelt (`bundle_by`), die Einzel-PRs danach
  geschlossen.
- Neue Pakete warten, solange `max_open_factory_prs` erreicht ist.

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

### Makefile

Kurzformen für den Alltag; `make` ohne Ziel listet alle Ziele.

| Ziel                              | Was es tut                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------ |
| `make up`                         | Postgres und Worker starten, auf dem Mac auch den Host-Worker (macos-Projekte) |
| `make ui`                         | Web-UI bauen, starten und im Browser öffnen                                    |
| `make fake`                       | Worker mit Fake-Runner (10 s Ingest) starten                                   |
| `make down`                       | Alles stoppen, auch die UI; die Daten bleiben                                  |
| `make ps` / `make logs`           | Container zeigen / Worker-Logs folgen (`S=postgres` für einen anderen Dienst)  |
| `make restart` / `make build`     | Worker neu starten / Images neu bauen                                          |
| `make migrate`                    | Migrationen ausführen                                                          |
| `make cli ARGS="package list"`    | Beliebigen CLI-Befehl im Container ausführen                                   |
| `make psql` / `make db-backup`    | psql öffnen / `pg_dump` nach `backup-<zeit>.sql`                               |
| `make check`                      | Lint, Typecheck und Tests auf dem Host                                         |
| `make setup-project DIR=<ordner>` | Ordner mit PRD und Mockups geführt als Projekt einrichten (siehe unten)        |

Ein schlichtes `docker compose down` übergeht die UI (Profil `ui`); `make down` nimmt sie mit.
`docker compose down -v` löscht zusätzlich das Volume mit der Datenbank, das Makefile bietet das
bewusst nicht an.

### Web-UI

```bash
docker compose --profile ui up -d --build factory-ui
```

Dann http://127.0.0.1:8080 öffnen: Projekt-Kacheln, alle Pakete mit State und Zählern, pro Paket die
Transition-Historie, Reviews, `git diff --stat`, Eskalationsdetails mit Log und die Buttons Approve, Retry, Reset und
Abort, bei Eskalation die Workbench (siehe [Dokument 09](docs/architecture/09-slice-5-decisions.md)). Die UI hängt nur an `127.0.0.1`; wer einen anderen Port nimmt, muss `ORIGIN` im Compose
mitändern, sonst lehnt sie Formulare mit 403 ab. Ohne GitHub App hat sie keinen Login; mit App (siehe
[GitHub App](#github-app-empfohlen)) melden sich nur die Logins aus `FACTORY_UI_ALLOWED_USERS` an, und
Aktionen erscheinen als `github:<login>` in der Historie.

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

| Befehl                               | Zweck                                                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `factory migrate`                    | Migrationen anwenden (idempotent)                                                                          |
| `factory project add`                | Projekt anlegen (`--slug --name --repo [--branch --commands --policy --target]`)                           |
| `factory project init <dir>`         | Geführtes Setup: PRD wählen, git, Swift-Grundgerüst, Remote (`gh repo create`), Projekt, ein Item je Phase |
| `factory item add`                   | Ticket und Paket anlegen (`--project --title --body/--body-file [--scope --depends-on --kind task\|prd]`)  |
| `factory package list` / `show <id>` | Pakete und ihren Verlauf ansehen (ID-Präfix genügt)                                                        |
| `factory approve <id>`               | Freigabe aus `AWAITING_HUMAN_APPROVAL`                                                                     |
| `factory retry <id> [--note]`        | eskaliertes Paket neu anstoßen, optional mit Hinweis an den Coder                                          |
| `factory reset <id> --to <state>`    | `ready` (frischer Branch) oder `implementing` (Branch behalten), optional `--note`                         |
| `factory cancel <id>`                | Paket abbrechen                                                                                            |
| `factory source add` / `list`        | Ingest-Source anlegen (`--project --type [--config --ownership]`) und ansehen                              |
| `factory outbox list [--status]`     | Egress-Events (`OPEN_PR`, `MERGE_PR`, `CLOSE_PR`, `UPDATE_PR`) und ihren Zustand ansehen                   |
| `factory worker`                     | Worker-Loop (SIGTERM gibt die Lease sauber zurück)                                                         |

### Tickets aus GitHub und Jira

Der Worker pollt alle `INGEST_INTERVAL_SECONDS` (Standard 60) jede aktive Source. Credentials stehen nur
in der `.env` des Workers, nie in der Source-Konfiguration, und erreichen nie den Agenten:

| Variable                                        | Wofür                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| `GITHUB_TOKEN`                                  | Issues, PRs und Check-Runs lesen, PRs öffnen, kommentieren, schließen |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | Jira Cloud (`https://you.atlassian.net`), alle drei oder keine        |

Für GitHub entweder die [GitHub App](#github-app-empfohlen) (Vorrang, Token pro Repo, auch Login für
die UI) oder ein `GITHUB_TOKEN` (unten).

#### GitHub App (empfohlen)

1. `<owner>` ersetzen und die URL öffnen (für eine Organisation statt `settings/apps/new`
   `organizations/<owner>/settings/apps/new`). GitHub belegt das Formular vor; der Name muss auf
   GitHub eindeutig sein:
   `https://github.com/settings/apps/new?name=factory-<owner>&url=http://127.0.0.1:8080&callback_urls[]=http://127.0.0.1:8080/auth/callback&public=false&webhook_active=false&contents=write&pull_requests=write&issues=read&checks=read&actions=read`
2. **Create GitHub App**. Auf der App-Seite die **App ID** notieren, unter **Private keys** einen
   Schlüssel erzeugen (Download `.pem`) und unter **Client secrets** ein Secret erzeugen.
3. **Install App** und nur die Projekt-Repos wählen.
4. In die `.env` eintragen (nie in Git, Chat oder `--config`):

   | Variable                      | Wert                                                              |
   | ----------------------------- | ----------------------------------------------------------------- |
   | `GITHUB_APP_ID`               | App ID                                                            |
   | `GITHUB_APP_PRIVATE_KEY_PATH` | absoluter Pfad zur `.pem` auf dem Host, z. B. außerhalb des Repos |
   | `GITHUB_APP_CLIENT_ID`        | Client ID (nur für den UI-Login)                                  |
   | `GITHUB_APP_CLIENT_SECRET`    | Client Secret                                                     |
   | `FACTORY_SESSION_SECRET`      | zufällig, mindestens 32 Zeichen: `openssl rand -base64 32`        |
   | `FACTORY_UI_ALLOWED_USERS`    | GitHub-Logins, Komma-getrennt, z. B. `octocat,hubot`              |

5. `docker compose up -d factory-worker` und `docker compose --profile ui up -d factory-ui`. Compose
   bindet die `.pem` read-only nach `/run/secrets/github-app.pem` in den Worker.

Der Worker holt pro Repo ein Installation-Token (1 h, nur dieses Repo) und nutzt es für API und
`git push` über https. Ein gesetztes `GITHUB_TOKEN` wird dann ignoriert. Wer die UI unter einer anderen
Adresse betreibt, trägt die Callback-URL `<origin>/auth/callback` in den App-Einstellungen nach.
Entscheidungen und Grenzen: [Dokument 08](docs/architecture/08-github-app-decisions.md).

#### Persönliches Token

**GitHub-Token anlegen** (Fine-grained, GitHub belegt das Formular über URL-Parameter vor):

1. `<owner>` durch den User oder die Organisation des Repos ersetzen und die URL öffnen:
   `https://github.com/settings/personal-access-tokens/new?name=factory-worker&target_name=<owner>&expires_in=90&contents=write&pull_requests=write&issues=read&checks=read&actions=read`
2. Unter **Repository access** von Hand **Only select repositories** und das Projekt-Repo wählen
   (dafür gibt es keinen Parameter). Vorbelegt sind Contents und Pull requests _Read and write_,
   Issues, Checks und Actions _Read-only_; Metadata _Read-only_ setzt GitHub selbst. Checks braucht
   die Factory, um vor dem Zusammenführen auf die CI zu warten, und für `PR_REMEDIATION`. Actions ist
   optional und gibt dem Coder bei roter CI das Log des Jobs. Commit statuses liest die Factory nicht.
3. **Generate token**, den Token sofort kopieren (er wird nur einmal angezeigt) und als `GITHUB_TOKEN=`
   in die `.env` eintragen, nie in Git, Chat oder `--config`.
4. Worker neu starten: `docker compose up -d factory-worker`.

Bei Organisationen muss ein Admin Fine-grained Tokens erlauben oder den Token freigeben; bis dahin
antwortet GitHub mit 403/404.

```bash
# Issues des Projekt-Repos, nur die von octocat, ohne Label wontfix
factory source add --project demo --type github_issues \
  --ownership '{"allowed_assignees":["octocat"],"excluded_labels":["wontfix"]}'
# PRs: Dependabot-PRs (gebündelt nach Cool-Down und bundle_by) und PRs mit Label factory:fix
factory source add --project demo --type github_prs
# Jira-Projekt KEY, optional mit eigener JQL-Bedingung
factory source add --project demo --type jira --config '{"project_key":"KEY"}'
factory source list --project demo
```

Neue Tickets werden nach `bundling.debounce_seconds` ohne Änderung zu Paketen. Tickets mit dem Label
`prd` werden zu `PRD_FEATURE`-Paketen.

**PR reparieren lassen:** Am PR das Label `factory:fix` setzen. Die Factory nimmt nur PRs aus demselben
Repo (keine Forks), keine Drafts und keine eigenen `factory/`-Branches. Sie rebaset den Branch auf den
Ziel-Branch, behebt die roten Checks und pusht mit `--force-with-lease`. Danach kommentiert sie den PR.
Danach braucht der Autor `git pull --rebase`. Pusht der Autor, während die Factory arbeitet, eskaliert
das Paket mit `PR_HEAD_MOVED`, statt seine Commits zu überschreiben. Ein echter Lauf gegen
GitHub oder Jira ist in den Tests nicht abgedeckt: Erst einen Poll im Log (`ingest`) und
`factory package list` prüfen, bevor der Worker dauerhaft läuft.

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
