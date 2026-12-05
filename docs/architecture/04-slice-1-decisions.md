# Slice 1: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–03. Es schließt die Lücken, die vor dem Start von Slice 1 offen waren, und
beschreibt, wo die Umsetzung bewusst vom Plan abweicht. Bei Widerspruch gilt dieses Dokument.

Umfang von Slice 1: `READY → IMPLEMENTING → VERIFYING_LOCAL → AWAITING_INTEGRATION → INTEGRATING →
COMPLETED | AWAITING_HUMAN_APPROVAL | ESCALATED | FAILED | CANCELLED`, nur `SMALL_TASK`, Coder per
Claude Code CLI oder Fake-Runner, Worker im Container.

## 1. Infrastruktur und Sicherheit

1. **Datenverzeichnis auf identischem Pfad.** `repos/`, `worktrees/` und `artifacts/` liegen unter
   `FACTORY_DATA_DIR`, das per Bind-Mount mit **gleichem Pfad** in Host und Container hängt. So stimmen
   die absoluten Pfade in den `.git`-Dateien der Worktrees, und die IDE auf dem Host kann sie öffnen.
   Das Verzeichnis muss für UID 1000 (`node` im Image) schreibbar sein.
2. **Toolchain im Worker-Image.** `docker/Dockerfile.worker` auf Basis `node:26-bookworm-slim` mit git,
   Claude Code CLI, pnpm und (Build-Arg `WITH_PHP=1`, Standard) php-cli und composer. Projekt-eigene
   Images folgen später.
3. **Secrets.** Agent und Verify-Kommandos laufen mit einer Env-Allowlist (`runner/env.ts`). Der Agent
   bekommt zusätzlich nur sein Auth-Token, nie `DATABASE_URL` oder `GITHUB_TOKEN`. Push-Zugang für
   `https://github.com` liefert ein systemweiter git-Credential-Helper aus `GITHUB_TOKEN`; ohne die
   Variable gibt er nichts zurück. Die eigenen git-Aufrufe des Workers laufen mit
   `core.hooksPath=/dev/null` und `GIT_TERMINAL_PROMPT=0`.
4. **Claude-Anmeldung.** `CLAUDE_CODE_OAUTH_TOKEN` (aus `claude setup-token`) oder `ANTHROPIC_API_KEY`.
   Ohne eines von beiden startet der Worker nicht, außer mit `FACTORY_RUNNER=fake`.
5. **Compose.** UI hinter `profiles: [ui]` (Slice 2). Ohne `WORKER_ID` bildet der Worker die ID aus
   `hostname-pid`; der Worker-Service hat keinen `container_name`, damit `--scale` funktioniert.
   Leere Env-Werte gelten als nicht gesetzt.

## 2. Ablauf

6. **Der Worker committet**, nicht der Agent: nach jedem Agent-Lauf `git add -A` und ein Commit mit
   fester Factory-Identität. Ein Lauf ohne Änderung ist ein Fehlversuch (`NO_CHANGES`).
7. **Ein State = ein wiederholbarer Step.** Jeder Step setzt den Worktree auf den letzten Commit zurück,
   bevor er arbeitet. Alle Schreibzugriffe sind gefenced (`lease_owner` und erwarteter `state`); wer die
   Lease verliert, bricht seine Subprozesse per `AbortSignal` ab. Der Heartbeat verlängert auch den
   Branch-Lock (auf `leaseSeconds × 4`).
8. **Budgets.**
   - `implement` wird bei jedem Eintritt in `IMPLEMENTING` erhöht; ab `max_implement_attempts` (3)
     geht das Paket nach `ESCALATED`. Verify-Fehler eskalieren über dieses Budget.
   - `rebase` gilt gegen `max_rebase_attempts` (2); bei Überschreitung `ESCALATED`.
   - `package_timeout_minutes` zählt ab `started_at` und wird vor jedem Step geprüft
     (`PACKAGE_TIMEOUT`).
   - `escalation_context_json` enthält Grund, letzte Befunde und Log-Pfade.
9. **`ESCALATED` vs. `FAILED`.** `ESCALATED`: Budget erschöpft, ein Mensch soll draufschauen
   (`factory retry`). `FAILED`: nicht behebbar ohne Konfigurationsänderung, z. B. ungültige
   `commands_json`/`policy_json` (`CONFIG_INVALID`) oder dreimal in Folge `INFRA_ERROR`. Der Worktree
   bleibt in beiden Fällen erhalten.
10. **Logs** gehen vollständig nach `artifacts/pkg-<id>/<step>-<n>.log`. `context_payload_json` enthält
    nur die letzten 200 Zeilen und den Pfad.
11. **Scope-Hints** sind Globs. Zwei Pakete überlappen, wenn sich die Literal-Präfixe (bis zum ersten
    Platzhalter) überschneiden. Leere Hints blockieren nichts. Die Prüfung läuft beim Verlassen von
    `READY` unter einem Advisory-Lock pro Projekt; bei Überlappung wartet das Paket (`available_at`).
12. **Freigabe.** Auto-Merge nur, wenn `auto_merge.enabled`, `loop_type ∈ allowed_loop_types` und keine
    geänderte Datei in `require_human_approval_on_paths` liegt. Sonst `AWAITING_HUMAN_APPROVAL`;
    `factory approve` setzt `approved_at`/`approved_by` und führt nach `AWAITING_INTEGRATION` zurück,
    der Integrator merged dann trotz Policy. `pr_size_guardrails` werten erst Slice 2 aus.
13. **Nur `SMALL_TASK`.** Planungs- und Review-States existieren in der Übergangstabelle, werden aber
    nicht ausgelöst.

## 3. Integration (Variante 1)

Der Paket-Branch `factory/pkg-<short>-<slug>` wird immer gepusht (`--force-with-lease` gegen den
eigenen letzten Push). Bei erlaubtem Auto-Merge folgt ein echter Fast-Forward-Push nach
`<target_branch>` und `COMPLETED`; sonst `AWAITING_HUMAN_APPROVAL`. Die GitHub-PR-API kommt in Slice 3.

### Abweichung: abgelehnter Fast-Forward-Push (`TARGET_MOVED`)

Geplant war: einmal neu holen und `INTEGRATING` wiederholen, danach Konfliktpfad. Umgesetzt:

- Die **erste** Ablehnung ist frei: Selbst-Übergang `INTEGRATING → INTEGRATING` mit `TARGET_MOVED`,
  danach sofort neuer Fetch, Rebase und Push.
- Jede **weitere** Ablehnung erhöht `rebase`. Ist das Budget erschöpft → `ESCALATED`, sonst wieder
  `TARGET_MOVED` mit 30 s Wartezeit.

Grund: Ein bewegtes Ziel ist kein Konflikt. Solange der Rebase sauber durchläuft, braucht der Agent
nichts zu tun; ein echter Konflikt landet ohnehin über `REBASE_CONFLICT` im Konfliktpfad.

### Konfliktpfad: Squash-Neustart auf dem Ziel

Bei `REBASE_CONFLICT` bricht der Integrator den Rebase ab und gibt `branch_head`, die Konfliktdateien
und den Konflikt-Diff in den Kontext. `IMPLEMENTING` setzt den Worktree dann auf
`origin/<target_branch>` zurück und wendet die alte Arbeit mit `git merge --squash <branch_head>` an.
Die Konfliktmarker bleiben in den Dateien, der Agent löst sie auf. Bleiben Marker übrig, ist der Lauf
ein Fehlversuch (`AGENT_FAILED`) mit demselben Konflikt-Kontext.

Ergebnis: Nach einem Konflikt besteht der Paket-Branch aus **einem** Commit auf dem aktuellen Ziel.
Die Historie der früheren Versuche geht im Branch verloren, bleibt aber in `state_transitions` und den
Artefakten nachvollziehbar.

**Bekannte Grenze:** Der alte `branch_head` ist danach nur noch über das Reflog des Worktrees und den
zuletzt gepushten Remote-Branch erreichbar. Ein `git gc` könnte ihn nach Ablauf der Reflog-Frist (Standard
2 Wochen für unerreichbare Einträge) entfernen. Für Slice 1 akzeptiert; bei Bedarf später als
`refs/factory/attempts/<pkg>/<n>` sichern.

## 4. Fehler der Infrastruktur (`INFRA_ERROR`)

Unerwartete Fehler in einem Step (git nicht erreichbar, Datenbank-Hänger, Dateisystem) führen zu einem
Selbst-Übergang mit `INFRA_ERROR` und Backoff 30 s × 2ⁿ (30 s, 60 s). Der dritte `INFRA_ERROR` in Folge
setzt `FAILED`. `INFRA_ERROR`-Zeilen zählen nicht als Re-Loop-Kontext: Der Coder sieht weiterhin den
letzten echten Grund.

## 5. Menschliche Aktionen (CLI)

| Befehl | Von | Nach |
|---|---|---|
| `factory approve <id>` | `AWAITING_HUMAN_APPROVAL` | `AWAITING_INTEGRATION` |
| `factory retry <id> [--note]` | `ESCALATED` | `IMPLEMENTING` (Worktree vorhanden, `implement` = 1) oder `READY` (Zähler zurückgesetzt) |
| `factory cancel <id>` | jeder nicht-terminale State | `CANCELLED` |

Menschliche Übergänge sind nicht lease-gefenced. Sie setzen den State unter einem laufenden Worker um;
dessen nächster Schreibzugriff schlägt dann mit `LeaseLostError` fehl, und der Worker hört auf.

## 6. Schema (`0002_slice1_hardening.sql`)

`0001` ist `02-schema.sql` unverändert. `0002` ergänzt:

- `work_items`: `UNIQUE NULLS NOT DISTINCT (project_id, ingest_source_id, external_id)`.
- CHECK-Constraints für `state`, `loop_type` und alle Status-Spalten.
- Trigger für `updated_at`.
- `execution_packages`: `approved_at`, `approved_by`, `available_at`, `started_at`.
- `target_branch` setzt die CLI immer aus `projects.default_branch`, nie aus dem Spalten-Default.
