# Software Factory – Architektur, Betriebsmodi & Policies

## 1. Zielbild & Leitprinzipien

Die Software Factory ist eine **multi-projektfähige, zustandsbasierte Orchestrierungs-Plattform** für autonome und semi-autonome Softwareentwicklung.

1. **PostgreSQL als Single Source of Truth:** Alle Tickets, Arbeitspakete, Zustandübergänge, Leases, Locks, Reviews und Outbox-Events liegen in PostgreSQL. Externe Systeme (GitHub, Jira) sind **keine** Loop-Steuerung, sondern reine Ingest- und Egress-Adapter.
2. **Entkoppelter Ingest & Egress:** Webhooks/Poller speichern normalisierte `work_items` mit ETag/Cursor-Tracking. Rückmeldungen (PRs, Kommentare, Status-Updates) laufen asynchron über eine rate-limit-geschützte `egress_outbox`.
3. **Konfliktvermeidung vor und nach der Implementierung:**
   - Scope-Hints verhindern parallele kollidierende Änderungen im selben Modul.
   - Ein serialisierter **Integrator** (exklusiver Lock pro `(project_id, target_branch)`) rebaset Pakete auf den aktuellen Stand, führt Post-Rebase-Checks aus und führt Konflikte sauber zurück in den Implementierungs-Loop.
4. **Security-First & dynamische Domain-Gates:** Nach deterministischen lokalen Checks läuft zwingend ein `SECURITY_REVIEW`. Erst bei Erfolg werden weitere Reviewer (`CODE_ARCH`, sowie bei UI-Änderungen `UX_A11Y` inkl. WCAG-Checks) aktiviert.
5. **Exception-Only Human Involvement:** Keine ständigen Hänger im Loop. Ein Mensch greift nur bei expliziten Policy-Gates (`AWAITING_HUMAN_APPROVAL`), Mehrdeutigkeiten (`CLARIFICATION_REQUIRED`) oder ausgeschöpften Budgets (`ESCALATED`) mit kompaktem Diagnose-Kontext ein.
6. **IDE-nativer Diff-Workflow:** Jeder Lauf erzeugt einen isolierten Git-Branch (`factory/pkg-<id>-...`), der gepusht/exportiert wird und lokal direkt in **PhpStorm** (oder jeder anderen IDE) geprüft, getestet und bei Bedarf manuell angepasst werden kann.

---

## 2. Deployment-Topologien

Die Architektur unterstützt drei Betriebsarten ohne Änderung an der State Machine:

- **`local` (Default für Einzelentwickler / Enterprise-Umgebungen ohne Cloud-Exposition):**
  - PostgreSQL, Orchestrator/Worker, UI/API und Git-Worktrees laufen lokal (via Docker Compose). Ports sind strikt an `127.0.0.1` gebunden.
- **`hybrid`:**
  - PostgreSQL (z. B. AWS RDS / Neon) und optional UI/Control-Plane laufen zentral; Worker und Git-Worktrees laufen lokal auf Entwicklermaschinen (z. B. macOS).
- **`cloud`:**
  - PostgreSQL, Control Plane und Worker laufen vollständig containerisiert in der Cloud (z. B. AWS ECS) mit ephemeral Worktree-Volumes.

---

## 3. Spezialisierte Loop-Profile (`loop_type`)

1. **`SMALL_TASK`:** Kleine Bugs/Tasks. Überspringt `PLANNING`, enge Budgets.
2. **`PRD_FEATURE`:** Feature-Specs / PRDs. Startet mit `PLANNING` (optionales Splitting in abhängige Teilpakete), durchläuft alle relevanten Gates inkl. `UX_A11Y` bei UI-Änderungen.
3. **`DEPENDABOT_BATCH`:** Sammelt Dependency-Updates pro Repo/Ökosystem nach Ablauf einer konfigurierbaren Cool-Down-Phase, aktualisiert das Lockfile in einem Konsolidierungs-Lauf und prüft Tests + Security-Advisories.
4. **`PR_REMEDIATION`:** Übernimmt bestehende PRs mit Merge-Konflikten oder fehlgeschlagenen Checks, rebaset, behebt gezielt die Ursache und aktualisiert den PR.

---

## 4. Deklarative Projekt-Konfiguration (`commands_json` & `policy_json`)

### 4.1 `projects.commands_json` (Deterministische Ausführung im Worktree)

```json
{
  "setup": "composer install --no-interaction && npm ci",
  "test": "php artisan test",
  "lint": "npm run lint",
  "typecheck": "npm run typecheck",
  "a11y_runtime": "npx playwright test tests/a11y",
  "step_timeout_seconds": 600
}
```

### 4.2 `projects.policy_json` (Entwurf Standard-Policy)

```json
{
  "bundling": {
    "mode": "preserve",
    "debounce_seconds": 180,
    "suggest_groupings": true
  },
  "pr_and_integration": {
    "max_open_factory_prs": 4,
    "pr_size_guardrails": {
      "max_files": 8,
      "max_lines_changed": 400
    },
    "auto_merge": {
      "enabled": true,
      "allowed_loop_types": ["SMALL_TASK", "DEPENDABOT_BATCH"],
      "require_human_approval_on_paths": ["database/migrations/**", "app/Domain/Auth/**", "app/Domain/Billing/**"]
    }
  },
  "dependencies": {
    "mode": "batched_after_cooldown",
    "cooldown_hours": 48,
    "security_advisory_bypass_cooldown": true,
    "bundle_by": "ecosystem_and_semver_minor"
  },
  "gates": {
    "security_strictness": "strict",
    "ux_review": "auto",
    "ui_path_patterns": ["resources/js/**", "src/components/**", "*.vue", "*.tsx", "*.css"]
  },
  "budgets": {
    "max_implement_attempts": 3,
    "max_security_rejections": 2,
    "max_review_rejections": 2,
    "max_rebase_attempts": 2,
    "package_timeout_minutes": 45
  }
}
```

### 4.3 `project_ingest_sources.ownership_rules_json` (Schutz auf geteilten Team-Boards)

```json
{
  "allowed_assignees": ["r.k", "factory-bot"],
  "required_labels": [],
  "excluded_labels": ["wontfix", "human-only", "blocked"],
  "recheck_ownership_before_implement": true
}
```
