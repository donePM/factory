# Slice 4: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–06. Bei Widerspruch gilt dieses Dokument.

Umfang von Slice 4 ([Roadmap](04-roadmap-slices-4-to-6.md)): Planner mit PRD-Splitting,
`PR_REMEDIATION`, `DEPENDABOT_BATCH` mit Cool-Down pro Item und `bundle_by`, Open-PR-Backpressure.

## 1. PRD-Planung und Split (`PLANNING`)

1. **Einstieg.** Ein `PRD_FEATURE`-Paket ohne `execution_plan_markdown` geht aus `READY` nach
   `PLANNING`. PRD-Pakete entstehen manuell per `factory item add --kind prd` oder beim Ingest aus
   jedem Ticket mit dem Label `prd`, egal aus welcher Source (GitHub oder Jira).
2. **Planner read-only** wie die Reviewer. Er liefert `plan_markdown`, `estimated_files`,
   `ux_relevant` und bis zu sechs `split_recommendations`.
3. **Split nur über `max_files`.** `subSlices` teilt erst, wenn `estimated_files` mehr Dateien hat als
   `pr_size_guardrails.max_files` und der Planner mindestens zwei Slices nennt. Sonst geht der Plan mit
   `PLANNED` direkt nach `IMPLEMENTING`. `max_lines_changed` lässt sich vor der Umsetzung nicht
   schätzen und greift wie bisher erst in `INTEGRATING`.
4. **Split-Ergebnis.** Das Elternpaket geht mit `SPLIT` nach `CANCELLED`. In derselben Transaktion
   entstehen die Kinder als `PRD_FEATURE`-Pakete mit `parent_package_id`, eigenem Plan, `relation_role =
   'sub_slice'` und einer Kette über `depends_on_package_id`. Das erste Kind erbt die Abhängigkeit des
   Elternpakets. Pakete, die auf das Elternpaket warteten, warten jetzt auf das letzte Kind.
5. **`ux_relevant`** gilt beim UX-Gate wie ein Label `ux` (06 §1.2).
6. **Shortcut:** `PLANNING → IMPLEMENTING` überspringt den Scope-Check von `READY`. Mit dem Scheduler
   aus Slice 6 kommt er dazu.

## 2. `PR_REMEDIATION`

7. **Nur explizit freigegebene PRs.** Die Source `github_prs` übernimmt einen PR als `item_kind = 'pr'`
   nur, wenn alles gilt:
   - Er hat das Label `factory:fix`.
   - Er ist kein Draft.
   - Er kommt aus demselben Repo, nicht aus einem Fork.
   - Sein Branch beginnt nicht mit `factory/`.
   Fremde PRs ohne Label fasst die Factory nie an.
8. **Fehlerbild im Ticket.** Die fehlgeschlagenen Check-Runs des Head-Commits (`failure`, `timed_out`,
   `cancelled`, `action_required`) hängen als Abschnitt `## Failing checks` am Ticket-Text.
   Shortcut: Die Check-Runs werden bei jedem Poll pro gelabeltem PR abgefragt. Ein Webhook kommt mit
   Slice 6.
9. **Paket auf dem PR-Branch.** Der Bundler legt ein Paket pro PR an, mit `branch_name` = Head-Branch,
   `pr_number` und `pr_url`. `READY` setzt den Worktree auf `origin/<branch>` statt auf den Target.
   Der Coder bekommt den Hinweis, dass es ein fremder PR ist und die Änderungen des Autors bleiben.
   Danach folgen die normalen Gates (Verify, Security, Review).
10. **Integration ohne Merge.** In `INTEGRATING` wird der Branch auf den Target rebaset und mit
    `--force-with-lease` gepusht. Die Lease ist der zuletzt gefetchte SHA (`refs/remotes/origin/<branch>`).
    Danach entsteht `UPDATE_PR` (Kommentar am PR), und das Paket geht mit `PR_UPDATED` nach `COMPLETED`.
    Gemergt wird der PR vom Menschen auf GitHub, nicht von der Factory.
11. **Autor-Schutz.** Vor dem Push prüft `INTEGRATING` zustandslos mit `git merge-base --is-ancestor`,
    ob der frisch gefetchte Remote-Head noch unter dem Stand liegt, auf dem die Factory begonnen hat.
    Hat der Autor in der Zwischenzeit gepusht, geht das Paket mit `PR_HEAD_MOVED` nach `ESCALATED`,
    ohne Push. Die Lease allein reicht nicht, weil `INTEGRATING` direkt davor frisch fetcht.
12. **Kein Backpressure.** `PR_REMEDIATION` öffnet keinen neuen PR und zählt deshalb nicht für
    `max_open_factory_prs`.

## 3. `DEPENDABOT_BATCH`

13. **Cool-Down pro Item** gegen den Erstellungszeitpunkt des PRs, nicht mehr pro Gruppe. Fällig ist ein
    Item nach `cooldown_hours`, sofort bei `mode: immediate` oder sofort mit Label `security`, wenn
    `security_advisory_bypass_cooldown` gilt. Folge: Ein Ökosystem kann sich auf mehrere Batches
    verteilen, wenn seine PRs zu verschiedenen Zeiten fällig werden.
14. **`bundle_by`.** Mit `ecosystem` gibt es eine Gruppe pro Ökosystem. Mit `ecosystem_and_semver_minor`
    teilen sich Patch- und Minor-Bumps eines Ökosystems eine Gruppe. Jeder Major-Bump und jeder Titel
    ohne erkennbare Versionen (`from X to Y`) bekommt ein eigenes Paket.
15. **Einzel-PRs schließen.** Nach dem Merge des Batches entsteht pro gebündeltem PR ein `CLOSE_PR`
    (Kommentar, dann schließen). Ein schon geschlossener PR wird übersprungen.

## 4. Open-PR-Backpressure

16. **In `READY`.** Erreicht die Zahl offener Factory-PRs (Pakete mit `pr_number` oder in
    `AWAITING_HUMAN_APPROVAL`) `max_open_factory_prs`, startet `READY` kein neues Paket. Es wartet
    `PR_LIMIT_WAIT_FACTOR` Wait-Intervalle. Pro Wartephase entsteht eine Audit-Zeile `PR_LIMIT_REACHED`,
    nicht eine pro Versuch.
17. **In `INTEGRATING`** bleibt die Prüfung vor `OPEN_PR` als Schutz gegen ein Rennen zwischen zwei
    Workern.

## 5. Ownership-Recheck

18. **`recheck_ownership_before_implement`.** Sind alle ingesteten Tickets eines Pakets geschlossen
    oder passen nicht mehr zu den Ownership-Regeln, geht das Paket in `READY` mit `OWNERSHIP_CHANGED`
    nach `CANCELLED`. Shortcut: Ein Paket mit nur einigen verlorenen Tickets läuft für alle weiter.

## Risiken

- Der Rebase auf den Target schreibt die Commits des Autors um. Lease und Ancestor-Check verhindern,
  dass dabei fremde neue Commits verloren gehen. Der Autor muss danach aber `git pull --rebase` machen.
- Eskaliert ein Sub-Slice, warten alle nachfolgenden Slices, bis ein Mensch eingreift.
- `CLOSE_PR` und `UPDATE_PR` können nach einem Retry doppelt kommentieren.
