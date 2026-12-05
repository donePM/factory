# Slice 2: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–04. Bei Widerspruch gilt dieses Dokument.

Umfang von Slice 2: Pflicht-Gate `SECURITY_REVIEW` zwischen `VERIFYING_LOCAL` und
`AWAITING_INTEGRATION`, PR-Size-Guardrails, `factory reset` und eine lokale Web-UI
(`apps/ui`, SvelteKit) auf `127.0.0.1:8080`.

## 1. Security-Gate

1. **Pflicht über die Übergangstabelle.** Die Kante `VERIFYING_LOCAL → AWAITING_INTEGRATION` gibt es
   nicht mehr. Ein Paket erreicht die Integration nur über `SECURITY_REVIEW`.
2. **Read-only-Lauf.** Der Reviewer ist ein eigener Claude-Code-Lauf mit
   `--tools Read,Grep,Glob --allowedTools Read,Grep,Glob --permission-mode dontAsk`, ohne
   `bypassPermissions`. Er bekommt den Branch-Diff (gekürzt auf 30 000 Zeichen) und die geänderten
   Manifest- und Lock-Dateien. Ist der Worktree danach verändert, gilt der Lauf als Infrastrukturfehler.
3. **Strictness im Code, nicht im Prompt.** Das Modell liefert `decision` und `findings` nach dem
   Vertrag aus 03 §3. `securityVerdict` (`packages/core/src/security.ts`) entscheidet:
   - `strict` (Standard): FAIL bei `decision = FAIL` oder bei irgendeinem Finding.
   - `standard`: FAIL nur bei einem Finding mit `HIGH` oder `CRITICAL`; `decision` wird ignoriert.
   Der Coder sieht im Re-Loop nur die blockierenden Findings.
4. **Budget.** `security` zählt Ablehnungen. Die `max_security_rejections`-te Ablehnung (Standard 2)
   eskaliert mit `budget: 'security'`. Jeder Re-Loop zählt zusätzlich auf `implement` (04 §8).
5. **Review-Zeilen.** Jeder Lauf legt eine Zeile in `package_reviews` an (`gate_phase` 1,
   `reviewer_type` SECURITY, `review_round` = Ablehnungen + 1). Verwaiste `RUNNING`-Zeilen eines
   abgestürzten Workers werden beim nächsten Lauf auf `CANCELLED` gesetzt. Ein fehlgeschlagener
   Agent-Lauf setzt die Zeile auf `CANCELLED` und läuft in den Infrastruktur-Retry (04 §4).
6. **Kein Re-Review nach Rebase.** Ändert ein Rebase in `INTEGRATING` den HEAD, läuft nur der
   Post-Rebase-Check, kein zweiter Security-Review. Ein Konflikt geht über `IMPLEMENTING` und damit
   wieder durch das Gate.

## 2. PR-Size-Guardrails

7. `decideMerge` prüft nach `protected_paths` die Größe des Diffs gegen `origin/<target>`
   (`git diff --numstat`): mehr als `max_files` (8) Dateien oder mehr als `max_lines_changed` (400)
   Zeilen ergeben `pr_too_large` und `AWAITING_HUMAN_APPROVAL`. Eine Freigabe hat Vorrang.

## 3. Reset

8. **`factory reset <id> --to ready|implementing [--note]`** und der Reset-Button der UI gehen aus
   jedem nicht-terminalen State über einen eigenen Pfad (`canReset`, `humanTransition` mit
   `reset: true`) statt über die normalen Kanten.
   - `READY`: Zähler geleert, der Step `READY` setzt den Worktree auf `origin/<target>` zurück; alte
     Commits sind verworfen, der nächste Push überschreibt den Remote-Branch per `--force-with-lease`.
   - `IMPLEMENTING`: Branch bleibt, Zähler auf `{implement: 1}`, `started_at` neu. Die Notiz erreicht
     den Coder als Re-Loop-Kontext `HUMAN_RESET`. Ohne Branch ist nur `READY` erlaubt.
   - Beide leeren `approved_*` und `escalation_context_json`.

## 4. Web-UI

9. **Stack.** SvelteKit 3 mit `adapter-node` und `@ui-sdk/svelte`. Die UI importiert DB-Zugriff und
   Aktionen aus `@factory/app/api`; die `.ts`-Quellen werden per `ssr.noExternal` gebündelt. Die DB
   wird nur in `+page.server.ts` gelesen. Konfiguration zur Laufzeit über `process.env`, wie im Worker.
10. **Sicherheit.** Kein Login; der Port hängt nur an `127.0.0.1`. CSRF verhindert SvelteKits
    Origin-Prüfung für Form-POSTs. Sie greift nur im Prod-Build und nur mit korrektem `ORIGIN`
    (Compose: `http://127.0.0.1:8080`); `vite dev` prüft nicht. `/artifacts/...` liefert nur Dateien
    unter `$FACTORY_DATA_DIR/artifacts` (Präfix-Prüfung nach `resolve`). Actor in der Historie:
    `ui:${FACTORY_UI_ACTOR}` (Standard `ui:local`).
11. **Container.** `docker/Dockerfile.ui` mountet `FACTORY_DATA_DIR` read-only. `git diff --numstat`
    vergleicht Commits und schreibt nicht in den Index; `safe.directory=*` erlaubt den Zugriff auf
    Worktrees einer anderen UID.
12. **Typecheck.** Kit 3.5 erwartet TypeScript `^6 || ^7.1` als Peer, das Repo nutzt 7.0, und
    `svelte-check` unterstützt TypeScript 7 noch nicht. `apps/ui` hat deshalb TypeScript 6 als eigene
    Dev-Abhängigkeit; `pnpm typecheck` ruft nach `tsc` (7) `svelte-check` (6) für die UI auf. Mit
    `svelte-check` für TS 7 entfällt die zweite Version.
13. **Worktree-Bereinigung.** Nach `COMPLETED` entfernt der Worker den Worktree und ruft
    `git worktree prune` auf, damit verwaiste Einträge (Absturz, manuell gelöschtes Verzeichnis) das
    gemeinsame Bare-Repo nicht füllen. `prune` kann einen Eintrag mitten im `worktree add` eines anderen
    Workers löschen, und `--expire` schützt davor nicht. Deshalb laufen `ensureWorktree` und
    `removeWorktree` unter dem Advisory-Lock `worktrees:<projectId>` (`withWorktreeLock`), der über
    alle Worker-Prozesse gilt. Abgebrochene, eskalierte und fehlgeschlagene Pakete behalten ihren
    Worktree.
