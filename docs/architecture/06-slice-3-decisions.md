# Slice 3: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–05. Bei Widerspruch gilt dieses Dokument.

Umfang von Slice 3 (03 §5): Pflicht-Gate `REVIEWING` mit `CODE_ARCH` und `UX_A11Y`, Ingest-Poller für
GitHub (Issues, Dependabot-PRs) und Jira mit Bundling, asynchroner `egress_outbox`-Dispatcher mit der
GitHub-PR-API.

## 1. Domain-Review (`REVIEWING`)

1. **Pflicht über die Übergangstabelle.** Die Kante `SECURITY_REVIEW → AWAITING_INTEGRATION` gibt es
   nicht mehr. Ein bestandener Security-Review führt nach `REVIEWING`.
2. **Reviewer.** `CODE_ARCH` läuft immer. `UX_A11Y` läuft parallel, wenn `uxReviewRequired`
   (`packages/core/src/gates.ts`) gilt: `gates.ux_review` = `always`, oder `auto` mit einem Label
   `ux`, `a11y` oder `ui` an einem Work-Item oder einer geänderten Datei, die `ui_path_patterns` matcht
   (picomatch mit `dot` und `basename`). `never` schaltet nur UX ab, nie `CODE_ARCH`. Das Ergebnis
   steht in `execution_packages.ux_review_required`.
3. **Laufzeit-Artefakt.** Ist `commands_json.a11y_runtime` gesetzt und UX gefordert, läuft das Kommando
   mit `sandboxEnv({ agentAuth: false })` und dem Step-Timeout. Ausgabe und Exit-Code gehen als
   Artefakt `a11y` an den UX-Reviewer. Ein Exit ungleich 0 ist eine Quelle für Findings, kein
   Infrastrukturfehler.
4. **Read-only wie Security** (05 §1.2). Ein veränderter Worktree gilt als Infrastrukturfehler. Ein
   fehlgeschlagener Lauf setzt alle offenen Review-Zeilen der Runde auf `CANCELLED` und läuft in den
   Infrastruktur-Retry.
5. **Verdikt.** `reviewVerdict`: Bestanden nur, wenn jeder Reviewer `PASSED` liefert. Sonst geht es
   mit `REVIEW_CHANGES_REQUESTED` und den Findings aller Reviewer (je mit `reviewer`) zurück nach
   `IMPLEMENTING`. Das Budget `review` zählt Ablehnungen, die `max_review_rejections`-te eskaliert mit
   `budget: 'review'`.
6. **Review-Zeilen.** `gate_phase` 2, eine Zeile je Reviewer. `startReview` bricht nur verwaiste
   `RUNNING`-Zeilen derselben Phase und desselben Typs ab.
7. **Kein Re-Review nach Rebase** (wie 05 §1.6).

## 2. Egress-Outbox und GitHub-PRs

8. **Im Worker, nicht als eigener Dienst.** `backgroundTick` dispatcht in jedem Tick unter
   `pg_try_advisory_lock`, also immer nur ein Worker zugleich. Ohne `GITHUB_TOKEN` schläft der
   Dispatcher.
9. **Erzeugung in `INTEGRATING`.**
   - Kein Auto-Merge (geschützter Pfad, PR zu groß, Loop-Typ): Branch pushen, `OPEN_PR` mit dem Key
     `open_pr:<pkg>:<headSha>` erzeugen, dann `AWAITING_HUMAN_APPROVAL` wie bisher.
   - Merge: lokaler Fast-Forward-Push wie bisher, danach `MERGE_PR`, nur wenn das Paket eine
     `pr_number` hat. Das Event entsteht **vor** `COMPLETED`, damit ein Retry nach einem Absturz
     dazwischen es (gleicher Key, `ON CONFLICT DO NOTHING`) noch einmal erzeugt.
   - Kein `GITHUB_TOKEN` oder Remote nicht auf `github.com`: kein Event, Ablauf wie in Slice 2.
10. **Handler.** `OPEN_PR` legt den PR an; meldet GitHub 422 „already exists“, wird der vorhandene PR
    zum Branch übernommen. `pr_number` und `pr_url` kommen per Patch ins Paket, ohne Transition.
    `MERGE_PR` prüft per GET, ob GitHub den PR nach dem Fast-Forward-Push als merged markiert hat, und
    kommentiert. Nicht merged heißt Retry, am Ende `FAILED`.
11. **Retry.** `retryDelay`: bei 429 oder 403 mit `x-ratelimit-remaining: 0` `retry-after` bzw.
    `x-ratelimit-reset`, sonst 30 s · 2^Versuch, höchstens 1 h. Nach 8 Versuchen bleibt ein Event
    `FAILED` (`factory outbox list --status failed`). Hängende `PROCESSING`-Zeilen werden nach 5 min
    neu geclaimt.
12. **PR-Limit.** `max_open_factory_prs` zählt unfertige Pakete mit einem `OPEN_PR`-Event, das nicht
    `FAILED` ist. Ist es erreicht, wird das Paket mit `PR_LIMIT_REACHED` zurückgestellt.
    Shortcut: ohne Branch-Lock; zwei Worker können das Limit kurz um eins überschreiten.

## 3. Ingest und Bundling

13. **Im Worker.** Alle `INGEST_INTERVAL_SECONDS` (Standard 60) läuft unter dem Advisory-Lock
    `factory:ingest` erst `ingestOnce`, dann `bundleOnce`, über alle Projekte und Sources.
14. **Credentials nur aus der Worker-ENV** (`GITHUB_TOKEN`, `JIRA_BASE_URL`, `JIRA_EMAIL`,
    `JIRA_API_TOKEN`). `config_json` einer Source ist strikt validiert und kennt keine Credentials. Die
    `sandboxEnv`-Allowlist sperrt alle vier, ein Test prüft das. Fehlt das Credential einer Source,
    wird sie mit einer Warnung übersprungen.
15. **Upsert.** Schlüssel `(project_id, ingest_source_id, external_id)`. `content_hash` = sha256 über
    Titel, Body, Labels, Assignees und Status. Ein offener Status (`INGESTED`, `QUEUED_FOR_BUNDLING`,
    `IGNORED_OWNERSHIP`, `CANCELLED`) folgt Ownership und Open/Closed. Ein gepacktes Item bleibt.
    Geschlossene Items, die neu sind, werden nicht angelegt.
16. **Ownership.** `isOwned`: Assignee in `allowed_assignees` (leer heißt alle), alle `required_labels`
    vorhanden, kein `excluded_label`. Sonst `IGNORED_OWNERSHIP`.
17. **Debounce.** Ein `INGESTED`-Item wird gepackt, wenn sein `updated_at` (letzte Änderung durch den
    Ingest) älter als `bundling.debounce_seconds` ist. Ein Item ergibt ein `SMALL_TASK`-Paket.
18. **Dependabot.** Offene PRs von `dependabot[bot]` werden `QUEUED_FOR_BUNDLING`. Gruppiert wird nach
    Ökosystem aus dem Branch `dependabot/<eco>/…`. Eine Gruppe ist fällig, wenn ihr **ältester** PR
    älter als `cooldown_hours` ist, im Modus `immediate`, oder bei einem Label `security` mit
    `security_advisory_bypass_cooldown`. Fällig heißt: ein `DEPENDABOT_BATCH`-Paket mit allen PRs der
    Gruppe.
19. **Grouping-Suggestions.** Bei `suggest_groupings` legt der Poll für neue `INGESTED`-Items einer
    Runde, die ein Label teilen, eine `grouping_suggestions`-Zeile mit `PENDING` an.
20. **Jira.** `POST /rest/api/3/search/jql`, Basic-Auth, höchstens 10 Seiten je Poll. ADF wird per
    Text-Extract zu Markdown. Geschlossen heißt `statusCategory = done`.

## 4. Shortcuts (bewusst, mit Upgrade-Pfad)

- **JQL-Zeitzone:** JQL kennt nur Minuten in der Zeitzone des Users. Der Cursor wird 12 h zurückgesetzt
  und in UTC formatiert; der idempotente Upsert fängt die Überlappung ab.
- **Eine Seite pro GitHub-Poll** (100 Items); der Rest folgt im nächsten Poll über den Cursor.
- **Nur Dependabot-PRs.** Andere PRs werden ignoriert; `item_kind = pr` kommt mit einem eigenen Loop.
- **`bundle_by`** nur nach Ökosystem, nicht nach Semver-Minor.
- **`bundling.mode: auto`** verhält sich wie `preserve`.
- **`external_assignee`** speichert nur den ersten Assignee; Ownership prüft alle.
- **`recheck_ownership_before_implement`** folgt in Slice 4.
- **Suggestions annehmen** geht noch nicht per UI oder CLI.
- **`repoOf`** in `GithubDeps` ist eine Testnaht für `file://`-Remotes.
- **Kein echter Lauf gegen GitHub oder Jira in CI**; die E2E-Szenarien 16–19 laufen mit einem
  `fetch`-Stub.
