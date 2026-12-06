# Roadmap – Ausbaustufen Slice 4 bis Slice 6

## Slice 4: Spezialisierte Loop-Profile & PRD-Splitting
Ziel: Über den einfachen `SMALL_TASK`-Pfad hinaus sollen komplexe PRDs, bestehende kaputte PRs und gebündelte Dependabot-Updates mit eigenen Regeln und Budgets laufen.

- [x] **Planner & PRD-Splitting (`PLANNING` -> Teilpakete):**
  - Bei `loop_type = PRD_FEATURE` erzeugt der Planner einen strukturierten Umsetzungsplan (`execution_plan_markdown`) sowie `estimated_files` und `ux_relevant`.
  - Überschreitet der Umfang `policy.pr_and_integration.pr_size_guardrails` (`max_files` / `max_lines_changed`), zerlegt der Orchestrator das PRD in mehrere abhängige `execution_packages` (`parent_package_id`, `depends_on_package_id`, `relation_role = 'sub_slice'`).
- [x] **`PR_REMEDIATION`-Loop:**
  - Übernimmt bestehende externe PRs (`item_kind = 'pr'`), die Merge-Konflikte oder rote CI-Checks haben.
  - Checkt den bestehenden PR-Branch aus (`pr_number`), rebaset gegen `target_branch`, behebt gezielt Konflikte oder Testfehler, durchläuft `VERIFYING_LOCAL` -> `SECURITY_REVIEW` -> (`REVIEWING`) und aktualisiert den bestehenden PR über `egress_outbox` (`UPDATE_PR`).
- [x] **`DEPENDABOT_BATCH` mit Cool-Down-Policy:**
  - Filtert `dependabot_pr`-Items nach `policy.dependencies.cooldown_hours` (Vergleich gegen `external_created_at`), außer `security_advisory_bypass_cooldown = true` greift bei Security-Advisories.
  - Bündelt Updates gemäß `bundle_by` (z. B. `ecosystem_and_semver_minor`) zu einem Paket, aktualisiert Lockfiles konsolidiert im Worktree, prüft Tests + Security-Gate und schließt nach Integration die gebündelten Einzel-PRs über `egress_outbox`.
- [x] **Open-PR-Backpressure (`max_open_factory_prs`):**
  - Der Scheduler pausiert das Starten neuer Pakete für ein Projekt, sobald die Anzahl offener Factory-PRs (`AWAITING_HUMAN_APPROVAL` / offene PRs) das Limit `policy.pr_and_integration.max_open_factory_prs` erreicht.

---

## Slice 5: Interaktives UI-Cockpit (`ui-sdk.dev`) & Policy-Verwaltung
Ziel: Vollständige Bedienbarkeit für Human-on-the-Loop-Ausnahmen, Gruppierungsvorschläge, Projekt-Policies und Diff-Übergabe.

- [ ] **Frontend-Ausbau mit TypeScript + `ui-sdk.dev`:**
  - Multi-Projekt-Switcher mit Live-Status-Übersicht (aktive Pakete, offene PRs, Eskalationen, Outbox-Queue).
  - **Eskalations-Workbench (`ESCALATED`):** Zeigt `escalation_context_json`, letzte `state_transitions`, Test-/Review-Findings sowie konkrete Aktions-Buttons (*Mit Hinweis neu starten*, *Scope verkleinern / Split*, *Manuellen Fix übernehmen & fortsetzen*, *Abbrechen*).
  - **Freigabe-Ansicht (`AWAITING_HUMAN_APPROVAL`):** Zeigt `git diff --stat`, geänderte Dateien, Security- & UX-Review-Berichte (inkl. `axe-core`-Ergebnis / Screenshots), Kopier-Befehl für lokalen PhpStorm-Checkout (`git fetch && git switch ...`) und *Approve & Merge*-Button.
  - **Gruppierungsvorschläge (`grouping_suggestions`):** Liste der vom System erkannten Bündelungsmöglichkeiten im `preserve`-Modus (z. B. Jira) mit *Vorschlag annehmen (Paket schnüren)* oder *Verwerfen*.
- [ ] **Projekt- & Policy-Editor in der UI:**
  - Formular-/JSON-Editor für `commands_json`, `policy_json` (Budgets, Cool-Down, Auto-Merge-Pfade, UI-Trigger) und `project_ingest_sources` (`ownership_rules_json`).
- [ ] **Optional: GitHub App & „Login with GitHub“ (Ergänzung, standardmäßig aus):**
  - **GitHub App für den Worker** statt Fine-grained PAT: Einrichtung per Manifest-Flow, nur der Private Key liegt in der Worker-ENV. Der Worker holt kurzlebige Installation-Tokens (1 h) je Repo. PRs kommen von `factory[bot]`, der User kann sie also selbst approven. Rechte: `contents`, `pull_requests` (write), `issues`, `checks`, `statuses` (read). Webhooks können das Polling später ersetzen.
  - **UI-Login mit GitHub (OAuth der App):** dient nur der Identität (`approved_by` in `state_transitions`) und dem Projekt-Assistenten (Repo aus den Installationen wählen, Source anlegen). Der Worker arbeitet nie mit dem User-Token.
  - Leitplanken: Session-Cookie mit CSRF-Schutz, keine Tokens in der DB oder in `config_json`; der Credential-Helper für Installation-Tokens steht nie in `sandboxEnv`. Ohne konfigurierte App bleibt alles wie bisher (PAT, kein Login).

---

## Slice 6: Scope-Conflict-Scheduling, Observability & Hybrid/Cloud-Readiness
Ziel: Stabile Parallelisierung mehrerer Pakete pro Repo, Kosten-/Token-Kontrolle und Betrieb in `hybrid`- oder `cloud`-Topologien (z. B. AWS).

- [ ] **Intelligentes Scope-Scheduling (Konfliktvermeidung vor Start):**
  - Der Scheduler vergleicht `scope_hints_json` (und `estimated_files` aus `PLANNING`) eines `READY`-Pakets mit allen aktuell laufenden Paketen (`IMPLEMENTING` bis `INTEGRATING`) desselben Projekts.
  - Bei starker Pfad-/Modul-Überlappung wartet das Paket in `READY`, bis das laufende Paket integriert ist – minimiert Rebase-Konflikte schon vor Code-Generierung.
- [ ] **Token-, Kosten- & Laufzeit-Tracking:**
  - Erfassung von Dauer, Exit-Codes, Token-Verbrauch und geschätzten Kosten pro Step in `state_transitions` + harte Budget-Limits pro Paket (`max_tokens_per_package` in `policy_json`).
- [ ] **Hybrid- & Cloud-Worker-Härtung:**
  - Striktes Trennen von `execution_target` (`local`, `hybrid`, `cloud`), sodass lokale macOS-Worker nur `local`/`hybrid`-Projekte ziehen und AWS-Container-Worker nur `cloud`-Projekte.
  - Automatisches Cleanup verwaister Worktrees (`git worktree prune`) und abgelaufener `branch_locks` durch einen periodischen Housekeeping-Job.
