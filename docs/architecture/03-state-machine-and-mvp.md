# State Machine, Agent-Verträge & MVP-Implementierungsplan

## 1. Execution State Machine (`execution_packages`)

```text
[READY]
  ├─ (loop_type = PRD_FEATURE) ──► [PLANNING] ──► [IMPLEMENTING]
  └─ (SMALL_TASK / Batch) ──────────────────────► [IMPLEMENTING] ◄────────────────────┐
                                                        │                             │
                                                        ▼                             │ (mit Fehler-/
                                                 [VERIFYING_LOCAL] ──(Exit != 0)──────┤  Konflikt-Kontext)
                                                        │ (Exit 0)                    │
                                                        ▼                             │
                                                 [SECURITY_REVIEW] ──(FAIL)───────────┤
                                                        │ (PASS)                      │
                                                        ▼                             │
                                                 [REVIEWING] ────────(CHANGES_REQ)────┤
                                                        │ (alle PASSED)               │
                                                        ▼                             │
                                              [AWAITING_INTEGRATION]                  │
                                                        │ (Branch-Lock erworben)      │
                                                        ▼                             │
                                                 [INTEGRATING] ──────(Rebase-Konflikt ┘
                                                        │             / Check-Fail)
                                                        ▼
                                                 [COMPLETED] (oder [AWAITING_HUMAN_APPROVAL])

(Bei Budget-Erschöpfung in jedem Zustand ──► [ESCALATED])
```

## 2. Worker-Protokoll (Leasing, Heartbeat, Re-Loops)

1. **Job-Akquise:** Worker zieht Pakete per `SELECT ... FOR UPDATE SKIP LOCKED`, prüft `depends_on_package_id = COMPLETED`, `(lease_owner IS NULL OR lease_expires_at < now())` sowie Scope-Überlappungen mit laufenden Paketen desselben Projekts.
2. **Lease & Heartbeat:** Lease-Dauer standardmäßig 600s; Hintergrund-Heartbeat verlängert alle 90s. Bei Worker-Crash fällt der Job nach Ablauf des Leases deterministisch zurück.
3. **Worktree-Isolation:** Jedes Projekt besitzt einen Bare-Clone unter `FACTORY_REPOS_DIR/<slug>.git`. Jedes Paket erhält einen eigenen Git-Worktree unter `FACTORY_WORKTREES_DIR/<slug>/pkg-<id>` auf Branch `factory/pkg-<id>-<slug>`.
4. **Re-Loop-Kontext:** Bei jedem Rücksprung nach `IMPLEMENTING` wird ein Eintrag in `state_transitions` geschrieben (`reason_code`, `summary`, `context_payload_json` mit Test-Logs, Security/UX-Findings oder Git-Konflikt-Diff). Der Coder-Agent liest beim Start immer die ursprünglichen `work_items`, den aktuellen Worktree-Diff und den letzten `state_transitions`-Eintrag.

## 3. Gate-Logik & Agent-Verträge (Strukturierte Outputs)

Alle LLM-gestützten Steps liefern strikt valides JSON nach festem Schema:

- **Planner (`PLANNING`):**
  - Input: `work_items`, Repo-Struktur.
  - Output: `{ "plan_markdown": "...", "estimated_files": [...], "ux_relevant": bool, "split_recommendations": [...] }`.
- **Coder (`IMPLEMENTING`):**
  - Input: `work_items`, optional `execution_plan_markdown`, aktueller Diff, letzter Re-Loop-Kontext.
  - Aktion: Änderungen im Worktree vornehmen und sauber committen.
  - Output: `{ "summary": "...", "changed_files": [...], "notes": "..." }`.
- **Security Gate (`SECURITY_REVIEW` – Phase 1):**
  - Input: `git diff`, Dependency-Änderungen.
  - Output: `{ "decision": "PASS" | "FAIL", "findings": [{ "severity": "HIGH|CRITICAL|MEDIUM", "file": "...", "line": 0, "category": "...", "fix_hint": "..." }] }`.
- **Domain Gates (`REVIEWING` – Phase 2, parallel):**
  - Trigger für `UX_A11Y`: `ux_review_required = true` (aus Ticket-Tag oder `git diff --name-only` gegen `policy.gates.ui_path_patterns`).
  - `UX_A11Y` führt zuerst `commands_json.a11y_runtime` (z. B. Playwright + `axe-core`) aus und bewertet anschließend Code + Report nach WCAG 2.1/2.2 AA.
  - Output je Reviewer: `{ "decision": "PASSED" | "CHANGES_REQUESTED", "findings": [{ "file": "...", "wcag_criterion": "...", "description": "...", "fix_hint": "..." }] }`.
- **Integrator (`AWAITING_INTEGRATION` -> `INTEGRATING`):**
  - Erwirbt exklusiven Eintrag in `branch_locks` für `(project_id, target_branch)`.
  - Führt `git fetch` und `git rebase origin/<target_branch>` aus.
  - Bei Konflikt: `git rebase --abort`, Lock freigeben, Konflikt-Diff in `state_transitions` loggen, `attempt_counters.rebase++`, zurück zu `IMPLEMENTING`.
  - Bei sauberem Rebase: Deterministische Tests erneut ausführen; bei Erfolg `git push --force-with-lease`, Lock freigeben, Egress-Outbox-Event erzeugen (`OPEN_PR` / `MERGE_PR`), Worktree bereinigen.

---

## 4. Docker-Compose-Basis (Lokal-Setup)

- **`postgres`:** PostgreSQL 17 (`127.0.0.1:5432`), persistentes Volume `factory_pg_data`.
- **`factory-worker`:** Führt State Machine, Bare-Repos & Worktrees auf schnellem Docker-Volume `factory_git_data:/var/factory` aus; optionaler Mount `/remotes` für lokale Bare-Remotes (für direktes `git fetch` & Diff-Inspektion in PhpStorm).
- **`factory-ui`:** Lokaler Webserver (`127.0.0.1:8080`), liest Zustand aus PostgreSQL und Artefakte/Diff-Stats read-only aus `/var/factory`.

---

## 5. Implementierungsplan in 3 MVP-Slices (für den Coding-Agenten)

### Slice 1: Lauffähiger Kern-Loop + Worktree- & Branch-Workflow
- [ ] `docker-compose.yml` + Migrations mit komplettem Schema (`02-schema.sql`).
- [ ] CLI/Seed-Möglichkeit zum Anlegen eines Projekts und eines manuellen `work_item` -> `execution_package`.
- [ ] Worker-Loop mit `FOR UPDATE SKIP LOCKED`, Lease-Heartbeat, Bare-Repo/Worktree-Verwaltung.
- [ ] States: `READY` -> `IMPLEMENTING` (austauschbarer Agent-Runner-Adapter) -> `VERIFYING_LOCAL` -> `AWAITING_INTEGRATION` -> `INTEGRATING` (inkl. `branch_locks`, Rebase, Konflikt-Rückführung, Branch-Push) -> `COMPLETED` / `ESCALATED`.

### Slice 2: Security-First-Gate & Lokale Web-UI
- [ ] `SECURITY_REVIEW` als Pflicht-Gate vor `REVIEWING` / Integration.
- [ ] Lokale Web-UI (`127.0.0.1:8080`): Dashboard mit Paketen, aktuellem State, Transition-Historie, `git diff --stat`, Eskalations-Details und Buttons (*Retry*, *Reset to State*, *Abort*, *Approve*).

### Slice 3: Dynamisches `UX_A11Y`-Gate, Ingest/Bundling & Outbox
- [ ] `REVIEWING` mit parallelem `CODE_ARCH` + `UX_A11Y` (Pfad-/Tag-Trigger + `axe-core`/Playwright-Artefakte).
- [ ] GitHub- und Jira-Ingest-Poller mit `sync_cursor`, `ownership_rules_json`, `preserve` vs. `grouping_suggestions` sowie `DEPENDABOT_BATCH` mit Cool-Down.
- [ ] Asynchroner `egress_outbox`-Dispatcher mit Rate-Limit-Backoff.
