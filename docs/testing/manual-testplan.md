# Manueller Testplan: alle Features (Slice 1–6)

Stand: `main` nach Slice 6 (ac7bd5e). Jeder Test nennt **Voraussetzung** (was gesetzt bzw. gestartet sein
muss), **Schritte**, **Erwartung** und **Prüfung**. Teil A läuft komplett lokal mit dem Fake-Runner,
ohne Tokens und ohne GitHub. Teil B–E brauchen echte Zugänge.

| Teil | Braucht                                   | Dauer     |
| ---- | ----------------------------------------- | --------- |
| 0    | Docker, Repo auf `main`                   | ~10 min   |
| A    | nur Teil 0                                | ~60 min   |
| B    | `CLAUDE_CODE_OAUTH_TOKEN` in `.env`       | ~15 min   |
| C    | GitHub App oder `GITHUB_TOKEN`, Test-Repo | ~45 min   |
| D    | Jira Cloud + API-Token                    | ~10 min   |
| E    | GitHub App mit Client-Secret              | ~10 min   |

Alle Befehle laufen im Repo-Root: `cd ~/workspace/donepm/factory`.

---

## 0. Basis (einmal, Pflicht)

**Wichtig:** Die laufenden Container und die DB stehen auf Slice 1/2 (Migration 0002). Ohne diesen Teil
schlagen fast alle Tests fehl.

1. Backup der Dev-DB (sie enthält deine Projekte demo, smoke, fundus):
   ```bash
   docker exec factory-postgres pg_dump -U factory software_factory > ~/factory-backup-$(date +%F).sql
   ```
2. Images neu bauen:
   ```bash
   docker compose build factory-worker
   ```
   ```bash
   docker compose --profile ui build factory-ui
   ```
3. Migrationen 0003–0005 anwenden (nur additiv):
   ```bash
   docker compose run --rm factory-worker factory migrate
   ```
   Erwartung: `applied: 0003_…, 0004_…, 0005_…`. Ein zweiter Aufruf: `up to date`.
4. Kurzbefehl für die CLI (in **jeder** neuen Shell):
   ```bash
   alias f='docker compose run --rm factory-worker factory'
   ```
   ```bash
   export FACTORY_DATA_DIR=$(grep '^FACTORY_DATA_DIR=' .env | cut -d= -f2-)
   ```
5. Worker mit Fake-Runner und schnellem Poll starten. Die Shell-Variablen gehen vor die `.env`, die
   `.env` bleibt unverändert:
   ```bash
   FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d factory-worker
   ```
6. UI starten: Sie läuft auf http://127.0.0.1:8080. Ohne `GITHUB_APP_CLIENT_ID` braucht sie keinen Login.
   ```bash
   docker compose --profile ui up -d factory-ui
   ```
7. Logs in einem eigenen Terminal offen lassen:
   ```bash
   docker compose logs -f factory-worker
   ```

**Hinweis:** Deine echten Projekte haben nur `manual`-Sources und alle Pakete sind COMPLETED. Lege
während Teil A keine Tickets in demo, smoke oder fundus an, sonst bearbeitet sie der Fake-Worker.

### 0.1 Test-Fixtures anlegen (Host)

Lokale Bare-Repos unter `.local-remotes/` (ist in `.gitignore`), im Container als `/remotes/` gemountet:

```bash
R=.local-remotes; mkdir -p $R/tp
for r in tp-main tp-esc tp-limit tp-cloud tp-claude; do
  git init -q --bare -b main $R/$r.git
  tmp=$(mktemp -d); git clone -q $R/$r.git $tmp 2>/dev/null
  echo "# $r" > $tmp/README.md; git -C $tmp add README.md
  git -C $tmp -c user.name=tp -c user.email=tp@example.invalid commit -qm "chore: init" --no-verify
  git -C $tmp push -q origin HEAD:main; rm -rf $tmp
done
```

Commands und Policies:

```bash
echo '{"test":"test -f README.md","a11y_runtime":"echo a11y-ok"}' > $R/tp/main-commands.json
echo '{"test":"test ! -e FAIL"}'                                > $R/tp/esc-commands.json
echo '{"test":"true"}'                                          > $R/tp/ok-commands.json
echo '{"pr_and_integration":{"max_open_factory_prs":1}}'        > $R/tp/limit-policy.json
echo '{"budgets":{"max_tokens_per_package":1000}}'              > $R/tp/token-policy.json
```

Ticket-Bodies: Der Fake-Coder schreibt jede Datei aus einem ```` ```file:<pfad> ```` -Block des Bodies.

```bash
body() { out=$1; shift; : > $out; for p in "$@"; do printf '```file:%s\ntp %s\n```\n\n' "$p" "$p" >> $out; done; }
body $R/tp/happy.md     docs/hello.md
body $R/tp/protected.md database/migrations/001_tp.sql
body $R/tp/big.md       $(for i in 1 2 3 4 5 6 7 8 9; do echo app/f$i.txt; done)
body $R/tp/ux.md        src/components/Button.tsx
body $R/tp/scope-a.md   database/migrations/002_tp.sql
body $R/tp/scope-b.md   database/seeders/tp.sql
body $R/tp/dep-a.md     database/migrations/003_tp.sql
body $R/tp/dep-b.md     docs/after-dep.md
body $R/tp/prd.md       docs/prd.md
for e in e1 e2 e3; do body $R/tp/$e.md FAIL docs/$e.md; done
body $R/tp/l1.md        database/migrations/l1.sql
body $R/tp/l2.md        database/migrations/l2.sql
body $R/tp/cloud.md     docs/cloud.md
for m in m1 m2 m3; do body $R/tp/$m.md docs/$m.md; done
```

Projekte anlegen (Pfade sind Container-Pfade):

```bash
f project add --slug tp-main  --name "TP Main"  --repo file:///remotes/tp-main.git  --commands /remotes/tp/main-commands.json
f project add --slug tp-esc   --name "TP Esc"   --repo file:///remotes/tp-esc.git   --commands /remotes/tp/esc-commands.json
f project add --slug tp-limit --name "TP Limit" --repo file:///remotes/tp-limit.git --commands /remotes/tp/ok-commands.json --policy /remotes/tp/limit-policy.json
f project add --slug tp-cloud --name "TP Cloud" --repo file:///remotes/tp-cloud.git --commands /remotes/tp/ok-commands.json --target cloud
```

Erwartung: je eine Zeile `project tp-… <uuid> (local|cloud)`.

**Nützlich in jedem Test:**

- Liste: `f package list --project tp-main` (Spalten: ID-Präfix, State, Loop-Typ, Titel)
- Details und Historie: `f package show <id-präfix>`
- Merges im Ziel-Repo: `git -C .local-remotes/tp-main.git log --oneline main`

---

## A. Lokal mit Fake-Runner

Voraussetzung für alle A-Tests: Teil 0 erledigt, Worker läuft mit `FACTORY_RUNNER=fake`.

### A1 Happy Path (SMALL_TASK, Auto-Merge)

```bash
f item add --project tp-main --title "TP A1 Hello" --body-file /remotes/tp/happy.md
```

- **Erwartung:** Nach ~10–30 s COMPLETED.
- **Prüfung:**
  - `f package show <id>` enthält READY → IMPLEMENTING → VERIFYING_LOCAL → SECURITY_REVIEW → REVIEWING (`REVIEW_PASSED`) → AWAITING_INTEGRATION → INTEGRATING → COMPLETED.
  - `git -C .local-remotes/tp-main.git log --oneline main` zeigt den Commit, `git -C .local-remotes/tp-main.git show main:docs/hello.md` den Inhalt.
  - UI-Startseite: Kachel tp-main, Paket COMPLETED; Detailseite zeigt Historie und Review CODE_ARCH.

### A2 Geschützter Pfad → Approval

```bash
f item add --project tp-main --title "TP A2 Migration" --body-file /remotes/tp/protected.md
```

- **Erwartung:** AWAITING_HUMAN_APPROVAL (Grund protected_paths, `database/migrations/**`).
- **Schritt:** In der UI auf der Detailseite **Approve** (oder `f approve <id>`).
- **Prüfung:** COMPLETED, Datei in `main`. Der Approve-Übergang hat als actor `cli:<user>` bzw. den UI-Actor.

### A3 PR zu groß (9 Dateien > max_files 8)

```bash
f item add --project tp-main --title "TP A3 Big" --body-file /remotes/tp/big.md
```

- **Erwartung:** AWAITING_HUMAN_APPROVAL mit `pr_too_large`.
- **Aufräumen:** `f approve <id>` → COMPLETED.

### A4 UX/A11y-Review mit a11y_runtime

```bash
f item add --project tp-main --title "TP A4 Button" --body-file /remotes/tp/ux.md
```

- **Voraussetzung:** `a11y_runtime` steht in den tp-main-Commands (siehe 0.1).
- **Erwartung:** COMPLETED; auf der Detailseite zwei Reviews: CODE_ARCH und UX_A11Y.
- **Prüfung:** `ls $FACTORY_DATA_DIR/artifacts/pkg-<volle-id>/` enthält eine Datei `a11y-…` mit `a11y-ok`.

### A5 Scope-Wait

1. Paket A (bleibt in AWAITING und blockiert damit seinen Scope):
   ```bash
   f item add --project tp-main --title "TP A5a Scope" --scope 'database/migrations/**' --body-file /remotes/tp/scope-a.md
   ```
2. Warten bis A in AWAITING_HUMAN_APPROVAL, dann Paket B:
   ```bash
   f item add --project tp-main --title "TP A5b Scope" --scope 'database/**' --body-file /remotes/tp/scope-b.md
   ```

- **Erwartung:** B bleibt READY; im Log `scope overlap, waiting`.
- **Schritt:** `f approve <A>`.
- **Prüfung:** A COMPLETED, danach läuft B bis COMPLETED.

### A6 depends-on

```bash
f item add --project tp-main --title "TP A6a Basis" --body-file /remotes/tp/dep-a.md
f item add --project tp-main --title "TP A6b Folge" --depends-on <A6a-id> --body-file /remotes/tp/dep-b.md
```

- **Erwartung:** A6a geht nach AWAITING (geschützter Pfad), A6b bleibt READY.
- **Schritt:** `f approve <A6a>`.
- **Prüfung:** A6b startet erst danach und endet COMPLETED.

### A7 PRD mit Planung

```bash
f item add --project tp-main --kind prd --title "TP A7 PRD" --body-file /remotes/tp/prd.md
```

- **Erwartung:** READY → PLANNING → IMPLEMENTING → … → AWAITING_HUMAN_APPROVAL (PRD_FEATURE wird nie
  automatisch gemergt). `f package show` zeigt `estimated_files_json: ["docs/prd.md"]`.
- **Schritt:** `f approve <id>` → COMPLETED.
- **Grenze:** Ein automatischer Split ist mit dem Fake nicht testbar (Planner liefert keine
  Split-Empfehlungen). Siehe B3.

### A8 Eskalation und Workbench (Projekt tp-esc)

Voraussetzung: tp-esc-Commands `test ! -e FAIL`. Jedes Ticket schreibt `FAIL`, der Test schlägt also
immer fehl. Alle drei anlegen:

```bash
for e in e1 e2 e3; do f item add --project tp-esc --title "TP A8 $e" --body-file /remotes/tp/$e.md; done
```

**Erwartung:** Alle drei nach 3 Versuchen ESCALATED mit `BUDGET_EXHAUSTED`.

**E1: Retry, Reset, Abort**

1. `f retry <e1> --note "zweiter Versuch"` → IMPLEMENTING, endet wieder ESCALATED (`HUMAN_RETRY`,
   dann `NO_CHANGES`). Das ist beim Fake korrekt: Er schreibt dieselbe Datei noch einmal.
2. UI-Detailseite: **Reset** auf `ready` mit Notiz → frischer Branch, endet wieder ESCALATED.
3. UI: **Abort** und Dialog bestätigen → CANCELLED.
4. **Prüfung Housekeeping:** Innerhalb von ~10 s steht im Log `housekeeping` mit
   `removedWorktrees: ["tp-esc/pkg-<e1>"]`; `ls $FACTORY_DATA_DIR/worktrees/tp-esc` zeigt e1 nicht mehr.

**E2: Rescope und Split (UI-Workbench)**

1. UI → e2 → **Plan anpassen (Rescope)**, Plan eintragen, z. B. `Nur docs/e2.md anlegen.` → READY, danach wieder
   ESCALATED. Der Plan steht in `f package show <e2>`.
2. UI → e2 → **Aufteilen (Split)** mit diesem Text:
   ```
   Slice eins
   files: docs/e2a.md
   ---
   Slice zwei
   files: docs/e2b.md
   ```
   - **Erwartung:** e2 CANCELLED (`SPLIT`), zwei neue Pakete „Slice eins“ und „Slice zwei“.
   - Die Slices eskalieren beim Fake wieder (FAIL). Sie bleiben für E4 liegen.

**E3: Manuell fixen**

1. UI → e3 → **Manuell fixen** → **Fix übernehmen** ohne Push.
   **Erwartung:** ESCALATED mit `FIX_NOT_FOUND`.
2. Auf dem Host den Fix in den Worktree committen und in das Bare-Repo pushen. `ID` sind die ersten
   8 Zeichen der Paket-ID:
   ```bash
   ID=<e3-präfix>
   WT=$FACTORY_DATA_DIR/worktrees/tp-esc/pkg-$ID
   BR=$(f package show $ID | grep '"branch_name"' | cut -d'"' -f4)
   git -C $WT rm -q FAIL
   git -C $WT -c user.name=tp -c user.email=tp@example.invalid commit -qm "fix: remove FAIL" --no-verify
   git -C $WT push "$PWD/.local-remotes/tp-esc.git" HEAD:refs/heads/$BR
   ```
3. UI → e3 → **Fix übernehmen**.
   **Erwartung:** VERIFYING_LOCAL → … → COMPLETED.

**E4: Commands im Projekt-Editor korrigieren**

1. UI → Projekt tp-esc. In `commands_json` erst `{` speichern → Formularfehler (ungültiges JSON).
2. Dann `{"tset":"x"}` → Formularfehler (unbekannter Schlüssel).
3. Dann `{"test":"true"}` → gespeichert.
4. `f reset <slice-eins> --to ready` → COMPLETED.
5. Aufräumen: `f cancel <slice-zwei>`.

### A9 PR-Limit (Projekt tp-limit, max_open_factory_prs 1)

1. `f item add --project tp-limit --title "TP A9 L1" --body-file /remotes/tp/l1.md` → warten bis
   AWAITING_HUMAN_APPROVAL.
2. `f item add --project tp-limit --title "TP A9 L2" --body-file /remotes/tp/l2.md`

- **Erwartung:** L2 bleibt READY; Historie bzw. Log zeigt `PR_LIMIT_REACHED`.
- **Schritt:** `f approve <L1>`.
- **Prüfung:** L1 COMPLETED, innerhalb ~60 s startet L2 und geht nach AWAITING. Dann `f approve <L2>`.

### A10 execution_target (Projekt tp-cloud)

1. `f item add --project tp-cloud --title "TP A10 Cloud" --body-file /remotes/tp/cloud.md`
   **Erwartung:** Bleibt READY, der lokale Worker (`local,hybrid`) nimmt es nicht.
2. Einen zweiten Worker nur für `cloud` im Vordergrund starten:
   ```bash
   docker compose run --rm -e WORKER_EXECUTION_TARGETS=cloud -e FACTORY_RUNNER=fake factory-worker
   ```
   **Erwartung:** Das Paket läuft bis COMPLETED. Danach Ctrl+C.

### A11 Mehrere Worker

1. ```bash
   FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d --scale factory-worker=2
   ```
2. ```bash
   for m in m1 m2 m3; do f item add --project tp-main --title "TP A11 $m" --body-file /remotes/tp/$m.md; done
   ```

- **Erwartung:** Alle drei COMPLETED.
- **Prüfung:** In `f package show <id>` stehen als actor verschiedene Worker-IDs (`<hostname>-<pid>`).
- **Zurück:** `FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d --scale factory-worker=1`

### A12 UI-Rundgang

- **Startseite:** Kacheln pro Projekt, Zustände stimmen mit `f package list` überein.
- **Detailseite:** Historie, Reviews, Artefakt-Links öffnen ein Log.
- **Projekt-Editor:** `policy_json` auf tp-main mit `{"budgets":{"max_implement_attempts":0}}` →
  Formularfehler. Danach den alten Inhalt wiederherstellen.
- **Sources:** Auf tp-main eine Source `jira` mit `{"project_key":"TP"}` anlegen → erscheint in der
  Liste. Danach `aktiv` abhaken und speichern; ohne Jira-ENV pollt sie nicht.
- **/suggestions:** Ohne GitHub leer. Gefüllt wird sie in C4.

---

## B. Echter Agent (claude-code)

**Voraussetzung:**

- `.env`: `CLAUDE_CODE_OAUTH_TOKEN` gesetzt (aus `claude setup-token`) oder `ANTHROPIC_API_KEY`.
- Worker neu starten mit Claude Code:
  ```bash
  FACTORY_RUNNER=claude-code docker compose up -d factory-worker
  ```
- Kostet echte Tokens. Die Projekte tp-esc und tp-limit haben dann keine offenen Pakete mehr, nur so
  bearbeitet der echte Agent keine alten Tickets.

### B1+B2 Token-Budget, danach Smoke

```bash
f project add --slug tp-claude --name "TP Claude" --repo file:///remotes/tp-claude.git --commands /remotes/tp/ok-commands.json --policy /remotes/tp/token-policy.json
f item add --project tp-claude --title "TP B1 Hallo" --body "Lege docs/hallo.md mit dem Text Hallo Welt an."
```

1. **Erwartung (B2):** Nach dem ersten Coder-Lauf ESCALATED mit `BUDGET_EXHAUSTED` und Budget `tokens`.
2. **Prüfung:** `f package show <id>` zeigt `tokens_used` > 1000 und `cost_usd` > 0. Pro Übergang,
   nur lesend:
   ```bash
   docker exec factory-postgres psql -U factory -d software_factory -c "select to_state, reason_code, tokens_used, cost_usd from state_transitions where package_id::text like '<präfix>%' order by created_at"
   ```
3. **B1 Smoke:** UI → tp-claude → `policy_json` auf `{"budgets":{"max_tokens_per_package":2000000}}`,
   dann `f retry <id>`. **Erwartung:** COMPLETED, `docs/hallo.md` in
   `git -C .local-remotes/tp-claude.git show main:docs/hallo.md`. Retry setzt den Zähler nicht zurück.

### B3 PRD-Split (optional, teurer)

- **Voraussetzung:** tp-claude-Policy zusätzlich `"pr_and_integration":{"pr_size_guardrails":{"max_files":2}}`.
- `f item add --project tp-claude --kind prd --title "TP B3 PRD" --body "<Feature, das ≥5 Dateien braucht>"`
- **Erwartung:** Nach PLANNING wird das Paket gesplittet, nur wenn der Planner ≥2 Split-Empfehlungen
  liefert. Sonst läuft es normal weiter. Nicht deterministisch.

**Zurück zum Fake** für Teil C/D: `FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d factory-worker`

---

## C. GitHub (PRs, Issues, factory:fix, Dependabot)

**Voraussetzung:**

- Ein privates Test-Repo, z. B. `<owner>/factory-testbed`, mit `README.md` auf `main`. Auf GitHub
  die Labels `prd`, `tp-group` und `factory:fix` anlegen.
- Zugang laut README „GitHub App (empfohlen)“ oder „Persönliches Token“:
  - App: `.env` mit `GITHUB_APP_ID` und `GITHUB_APP_PRIVATE_KEY_PATH`. App nur auf dem Test-Repo installiert.
  - Oder: `.env` mit `GITHUB_TOKEN` (Contents/PRs RW, Issues/Checks R).
- Worker neu starten (Fake reicht für C1–C5):
  ```bash
  FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d factory-worker
  ```
- Projekt, mit Debounce 0 für schnelle Tests:
  ```bash
  echo '{"bundling":{"debounce_seconds":0}}' > .local-remotes/tp/gh-policy.json
  f project add --slug tp-gh --name "TP GitHub" --repo https://github.com/<owner>/factory-testbed.git --commands /remotes/tp/ok-commands.json --policy /remotes/tp/gh-policy.json
  ```

### C1 OPEN_PR und MERGE_PR

```bash
f item add --project tp-gh --title "TP C1 Migration" --body-file /remotes/tp/protected.md
```

1. **Erwartung:** AWAITING_HUMAN_APPROVAL. `f outbox list` zeigt `OPEN_PR` mit `SENT`.
   `f package show <id>` hat `pr_url`; der PR ist auf GitHub offen.
2. `f approve <id>` → COMPLETED.
3. **Prüfung:** `f outbox list` zeigt `MERGE_PR` mit `SENT`; der PR ist auf GitHub „Merged“ und hat einen
   Kommentar der Factory. Bei `FAILED`: `last_error` in derselben Zeile lesen.

### C2 Issue-Ingest mit Ownership

```bash
f source add --project tp-gh --type github_issues --ownership '{"allowed_assignees":["<dein-login>"]}'
```

1. Issue A: dir zugewiesen, Body:
   ````
   ```file:docs/c2.md
   tp c2
   ```
   ````
2. Issue B: ohne Assignee, beliebiger Body.

- **Erwartung:** Nach ≤ 20 s ein SMALL_TASK-Paket für A, das bis COMPLETED läuft (Auto-Merge, Push auf
  `main`). Für B kein Paket.
- **Prüfung:** `f source list --project tp-gh` zeigt `last_synced_at`. Nur lesend:
  ```bash
  docker exec factory-postgres psql -U factory -d software_factory -c "select external_id, title, status from work_items order by created_at desc limit 5"
  ```
  A ist `PACKAGED`, B ist `IGNORED_OWNERSHIP`.

### C3 Label `prd`

- Issue dir zugewiesen, Label `prd`, Body mit file-Block `docs/c3.md`.
- **Erwartung:** Paket vom Typ PRD_FEATURE → PLANNING → … → AWAITING_HUMAN_APPROVAL mit offenem PR.
- **Schritt:** `f approve <id>` → COMPLETED, PR merged.

### C4 Grouping-Suggestions

1. UI → tp-gh → Source `github_issues`: `aktiv` abhaken, speichern.
2. Auf GitHub zwei Issues anlegen, beide dir zugewiesen, beide mit Label `tp-group`, je ein
   file-Block (`docs/c4a.md`, `docs/c4b.md`).
3. Source wieder aktiv setzen. Beide Issues landen so im selben Poll.

- **Erwartung:** http://127.0.0.1:8080/suggestions zeigt eine Gruppe mit beiden Issues, noch kein Paket.
- **Schritt:** **Accept** → ein Paket mit beiden Work-Items, läuft bis COMPLETED.
- **Variante Dismiss:** Schritte 1–3 mit zwei neuen Issues wiederholen, dann **Dismiss**.
  Die Gruppe verschwindet. Ungeprüft: ob danach je ein Einzelpaket entsteht; `f package list` prüfen.

### C5 Issue schließen vor dem Bündeln

1. UI → tp-gh → `policy_json` auf `{"bundling":{"debounce_seconds":300}}`.
2. Issue dir zugewiesen anlegen, ~20 s warten (ein Poll), dann auf GitHub schließen.

- **Erwartung:** Nach dem nächsten Poll steht das Work-Item auf `CANCELLED` (psql-Abfrage aus C2),
  es entsteht kein Paket.
- **Zurück:** `debounce_seconds` wieder auf `0`.

### C6 PR reparieren (`factory:fix`)

```bash
f source add --project tp-gh --type github_prs
```

1. Auf GitHub im Test-Repo einen Branch `tp-fix` (nicht `factory/…`, kein Fork) mit einer kleinen
   Änderung anlegen und einen PR öffnen, kein Draft. Body mit file-Block `docs/c6.md`. Label `factory:fix`.

- **Erwartung:** Paket PR_REMEDIATION. Die Factory rebaset `tp-fix` auf `main`, committet
  `docs/c6.md`, pusht mit `--force-with-lease` und kommentiert den PR.
- **Optional:** Während das Paket läuft selbst auf `tp-fix` pushen → ESCALATED mit `PR_HEAD_MOVED`.
- Ungeprüft mit Fake: Mit echten roten Checks und `FACTORY_RUNNER=claude-code` ist es der eigentliche
  Anwendungsfall.

### C7 Dependabot-Batch (optional)

- **Voraussetzung:** Mindestens zwei offene Dependabot-PRs im Test-Repo (z. B. alte npm-Abhängigkeiten
  plus `.github/dependabot.yml`). Policy `{"dependencies":{"mode":"immediate"}}`, Source
  `github_prs` (aus C6), Worker mit `FACTORY_RUNNER=claude-code`.
- **Erwartung:** Ein Paket DEPENDABOT_BATCH mit allen PRs des Ökosystems als Work-Items.
- **Variante Cool-Down:** Mode `batched_after_cooldown`: PRs jünger als 48 h bleiben
  `QUEUED_FOR_BUNDLING`. Mit Label `security` gehen sie sofort.

**Aufräumen C:** UI → tp-gh → beide Sources `aktiv` aus. Offene Test-Issues und PRs auf GitHub schließen.

---

## D. Jira

**Voraussetzung:**

- `.env`: `JIRA_BASE_URL` (`https://<site>.atlassian.net`), `JIRA_EMAIL`, `JIRA_API_TOKEN`. Alle drei,
  sonst keine.
- Worker neu starten: `FACTORY_RUNNER=fake INGEST_INTERVAL_SECONDS=10 docker compose up -d factory-worker`
- Ein Jira-Projekt mit Key, z. B. `TP`.

Schritte:

```bash
f source add --project tp-main --type jira --config '{"project_key":"TP"}'
```

1. In Jira ein Issue mit Beschreibung anlegen.

- **Erwartung:** Nach ≤ 20 s ein Paket in tp-main mit dem Jira-Titel; im Log `ingest`.
- **Prüfung:** `f source list --project tp-main` zeigt `last_synced_at`. Ein zweiter Poll legt kein
  Duplikat an.
- **Ownership:** Source in der UI auf `{"allowed_assignees":["<deine E-Mail>"]}` setzen; ein Issue
  ohne Assignee wird `IGNORED_OWNERSHIP`.
- **Aufräumen:** `f cancel <id>` (ohne file-Block eskaliert der Fake mit NO_CHANGES), Source `aktiv` aus.

---

## E. UI-Login mit GitHub

**Voraussetzung:**

- GitHub App aus README „GitHub App (empfohlen)“, Callback `http://127.0.0.1:8080/auth/callback`.
- `.env`, alle vier:
  - `GITHUB_APP_CLIENT_ID`
  - `GITHUB_APP_CLIENT_SECRET`
  - `FACTORY_SESSION_SECRET` (`openssl rand -base64 32`, ≥ 32 Zeichen)
  - `FACTORY_UI_ALLOWED_USERS=<dein-login>`
- UI neu erstellen: `docker compose --profile ui up -d factory-ui`

Schritte:

1. http://127.0.0.1:8080 öffnen → Weiterleitung zu GitHub → zurück, eingeloggt.
2. Ein Paket in AWAITING (z. B. neues A2) per UI approven.
   **Prüfung:** `f package show <id>` zeigt actor `github:<dein-login>`.
3. **Logout** → nächste Seite verlangt wieder Login.
4. **Abweisung:** `FACTORY_UI_ALLOWED_USERS=someone-else` setzen, UI neu erstellen, einloggen →
   abgewiesen. Danach den Wert zurücksetzen und die UI neu erstellen.

---

## Abschluss

1. Worker auf deine `.env`-Werte zurückstellen (ohne Shell-Overrides):
   ```bash
   docker compose up -d factory-worker
   ```
2. Offene tp-Pakete abbrechen: `f package list | grep -v -E 'COMPLETED|CANCELLED'` → je `f cancel <id>`.
3. Die tp-*-Projekte bleiben in der DB; einen Löschbefehl gibt es nicht. Ihre Bare-Repos unter
   `.local-remotes/tp-*.git` kannst du löschen, die Projekte dann aber nicht mehr nutzen.
4. Fehlerbericht pro Test: Test-ID, `f package show <id>`, die letzten 50 Zeilen Worker-Log.
