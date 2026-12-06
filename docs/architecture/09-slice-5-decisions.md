# Slice 5: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–08. Bei Widerspruch gilt dieses Dokument.

Umfang von Slice 5 ([Roadmap](04-roadmap-slices-4-to-6.md)): UI-Cockpit mit Projekt-Kacheln,
Eskalations-Workbench, Gruppierungsvorschläge und Editor für Projekt und Sources.

## 1. Cockpit

1. **Kacheln pro Projekt.** Die Startseite zeigt pro Projekt die Zahl der aktiven, wartenden
   (`AWAITING_HUMAN_APPROVAL`) und eskalierten Pakete, offene Vorschläge sowie die Outbox (offen und
   fehlgeschlagen). Jede Zahl verlinkt auf die gefilterte Liste. Zahlen über 0 sind hervorgehoben.
   Eine Abfrage (`projectStatus`), kein Cache; die Seite lädt wie bisher alle 5 s neu.
2. **Kein eigener Projekt-Switcher.** Die Kacheln und der Filter `?project=` ersetzen ihn.

## 2. Eskalations-Workbench (`ESCALATED`)

3. **Drei Aktionen zusätzlich zu Retry, Reset und Abort.** Alle laufen über `humanTransition()` mit
   dem Akteur der UI.
   - **Rescope** (`HUMAN_RESCOPED`): `ESCALATED → READY` mit neuem `execution_plan_markdown`. Die
     Zähler gehen auf 0, der Eskalationskontext wird geleert. `READY` startet vom Ziel-Branch neu.
   - **Split** (`SPLIT`): `ESCALATED → CANCELLED` und in derselben Transaktion ein Paket pro Slice,
     wie beim Planner (07 §1.4). Slices werden durch eine Zeile `---` getrennt. Die erste Zeile ist der
     Titel, eine Zeile `files: a, b` setzt `estimated_files`. Weniger als zwei Slices werden abgelehnt.
   - **Manueller Fix** (`HUMAN_FIX`): `ESCALATED → VERIFYING_LOCAL`, nur mit `branch_name`. Der Mensch
     pusht seinen Fix auf den Branch des Pakets. Der Verify-Step setzt den Worktree dann auf den Stand
     von `origin` und prüft ihn. Fehlt der Branch auf `origin`, eskaliert das Paket wieder mit
     `FIX_NOT_FOUND`.
4. **Fehler als Formularfehler.** Eine unzulässige Aktion, ungültiges JSON oder ein Zod-Fehler kommt
   als Meldung im Formular an (`act()` in der UI), nicht als 500.

## 3. Gruppierungsvorschläge

5. **Halten statt sofort bündeln.** Ein offener Vorschlag hält seine Items 24 h vom Bundler zurück
   (`SUGGESTION_HOLD_HOURS`). Danach verfällt er (`EXPIRED`), ebenso, sobald weniger als zwei seiner
   Items noch `INGESTED` sind. Die übrigen Items bündelt der Bundler dann einzeln.
6. **Annehmen** schnürt die noch offenen Items in einer Transaktion zu einem Paket des vorgeschlagenen
   Loop-Typs. **Verwerfen** setzt `DISMISSED`; die Items laufen einzeln weiter.

## 4. Editor für Projekt und Sources

7. **JSON-Felder, geprüft beim Speichern.** `commands_json` ist strikt: unbekannte Felder werden
   abgelehnt. `policy_json` wird gegen `PolicySchema` geprüft, aber roh gespeichert; unbekannte Felder
   bleiben stehen und werden ignoriert. Änderungen gelten ab dem nächsten Step.
8. **Credentials nie in der DB.** `config_json` der Sources hat strikte Schemas pro Typ und lehnt damit
   jedes Token-Feld ab. Die Seite weist darauf hin, dass Credentials in die Worker-ENV gehören.
9. **Sources anlegen und abschalten** in der UI. Die Source `manual` ist nicht editierbar.

## 5. Shortcuts

10. Der Worktree eines gesplitteten Elternpakets bleibt liegen, bis das Housekeeping aus Slice 6 ihn
    entfernt. Er wird nie wieder geclaimt.
11. Ohne gepushten Branch gibt es keinen manuellen Fix; der Mensch nimmt Rescope oder Reset.
12. Rescope, Split und manueller Fix gibt es nur in der UI, nicht in der CLI.
13. Kein Projekt-Assistent: Projekte entstehen weiter per CLI (08 §3).
