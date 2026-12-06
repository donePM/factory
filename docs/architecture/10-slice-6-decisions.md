# Slice 6: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–09. Bei Widerspruch gilt dieses Dokument.

Umfang von Slice 6 ([Roadmap](04-roadmap-slices-4-to-6.md)): Scope-Scheduling mit geschätzten
Dateien, Tokens und Kosten pro Step mit Token-Budget, `execution_target` beim Claim und Housekeeping.

## 1. Scope-Scheduling

1. **Scope = `scope_hints_json` + `estimated_files`** (`packageScope`). Verglichen wird wie bisher
   über Literal-Präfixe (`scopesOverlap`).
2. **Wer blockiert.** Alle Pakete des Projekts außer `READY`, `PLANNING` und den Endzuständen.
   `PLANNING` liest nur. `ESCALATED` und `AWAITING_HUMAN_APPROVAL` blockieren, weil ihr Branch noch
   landen muss.
3. **Zwei Prüfpunkte.** `READY` prüft vor dem Start. Ein PRD prüft zusätzlich nach dem Planen, weil
   erst dann `estimated_files` bekannt sind: Bei Überlappung geht es `PLANNING → READY` mit
   `SCOPE_WAIT` und behält den Plan. Das nächste `READY` startet dann ohne erneutes Planen.

## 2. Tokens und Kosten

4. **Erfasst pro Agent-Lauf.** Der Runner liest `usage` und `total_cost_usd` aus der Ausgabe von
   Claude Code. Tokens = Input + Output + Cache-Writes, ohne Cache-Reads; die Kosten enthalten alles.
5. **Verbucht sofort**, nicht erst beim Übergang: `execution_packages.tokens_used` und `cost_usd`
   steigen nach jedem Lauf. `transition()` schreibt das Delta seit dem letzten Übergang in
   `state_transitions.tokens_used` und `cost_usd` (Spalten nullable; leer bei Übergängen ohne Agent).
6. **Budget pro Paket über seine Lebenszeit.** `policy.budgets.max_tokens_per_package` (Standard: aus).
   Ist es erreicht, eskaliert das Paket vor dem nächsten Step mit `BUDGET_EXHAUSTED` und
   `budget: 'tokens'`. Retry und Reset setzen den Zähler nicht zurück; wer weitermachen will, hebt das
   Limit an.
7. **Dauer und Exit-Codes** brauchen keine eigenen Spalten: Die Dauer ergibt sich aus `created_at` der
   Übergänge, die Exit-Codes stehen in den Log-Artefakten.

## 3. `execution_target`

8. **Der Worker wählt per ENV.** `WORKER_EXECUTION_TARGETS` (Standard `local,hybrid`) begrenzt den
   Claim auf Projekte mit passendem `execution_target`. Ein AWS-Worker setzt `cloud`.
9. **Ingest und Egress bleiben global.** Jeder Worker darf pollen und dispatchen, der Advisory-Lock
   sorgt für einen zur Zeit. Beides braucht keinen Worktree.
10. **Gesetzt bei `factory project add --target local|hybrid|cloud`** (Standard `local`).

## 4. Housekeeping

11. **Jeder Worker räumt seine eigene Platte**, im Ingest-Intervall. Er entfernt Worktrees von Paketen
    in Endzuständen (auch gesplittete Eltern, 09 §10), von unbekannten Paketen und von gelöschten
    Projekten.
12. **Unter dem Worktree-Lock des Projekts** (`worktrees:<project>`): `git worktree remove`, danach die
    Dateien und `git worktree prune` pro Bare-Repo.
13. **Abgelaufene `branch_locks`** (`expires_at < now()`) werden gelöscht.
14. Artefakte bleiben liegen; sie sind das Audit-Log der Agent-Läufe.

## 5. Shortcuts

15. `execution_target` ist im Projekt-Editor der UI nicht änderbar, nur per CLI beim Anlegen.
16. Ingest und Egress laufen auch auf Cloud-Workern; eine Trennung nach Target gibt es dort nicht.
17. Keine Kostenanzeige in der UI; die Zahlen stehen in der DB.
18. Kein Aufräumen alter Artefakte und Bare-Repos gelöschter Projekte.
