# macOS-Host-Worker: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–10. Bei Widerspruch gilt dieses Dokument.

Anlass: Projekte in Swift für macOS (zuerst Folio) bauen nicht im Linux-Container des Workers. Für sie
läuft ein zweiter Worker direkt auf dem Mac. Grundlage ist ein Spike vom 2026-12-11 auf macOS 27.2,
nur mit den Command Line Tools (CLT), ohne Xcode.

## 1. Target `macos`

1. **Neuer Wert `macos` für `projects.execution_target`** (Migration `0006`). Der Wert nennt die
   Fähigkeit, die der Worker braucht, nicht seinen Ort.
2. **Der Container-Worker zieht `macos` nie.** Sein Standard bleibt `local,hybrid` (10 §3). Der
   Host-Worker setzt `WORKER_EXECUTION_TARGETS=macos`.
3. **Die Entscheidung steht in der DB, nicht im Projekt-Repo.** Der Worker müsste das Repo sonst erst
   klonen, um zu wissen, ob er es ziehen darf. Wo gebaut wird, gehört zur Installation der Factory.
4. Gesetzt bei `factory project add --target macos`; in der UI weiter nicht änderbar (10 §15).

## 2. Isolation auf dem Host

5. **Im Container ist der Container die Sandbox** (Entscheidung 6). Auf dem Host übernimmt das
   Seatbelt (`sandbox-exec`), kein eigener macOS-Benutzer.
6. **Zwei Ebenen.** Der Coder läuft mit der eingebauten Sandbox von Claude Code (Bash und
   Netzwerk) und mit `permissions.deny` für Lese- und Schreibzugriffe außerhalb des Worktrees.
   Die Verify-Commands startet der Worker selbst; sie laufen unter `sandbox-exec` mit einem Profil
   aus der Factory, weil der Agent die Tests schreibt, die dort laufen.
7. **Das Profil** (`runner/seatbelt.ts`) erlaubt Schreiben nur im Worktree, im Temp-Verzeichnis
   und in den Caches der Toolchain (`~/Library/Caches`, `~/Library/org.swift.swiftpm`,
   `~/Library/Developer`, `~/.cache`, `~/.npm`). Lesen ist erlaubt außer für eine Sperrliste:
   `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config`, `~/.netrc`, `~/.docker`, `~/Library/Keychains`, den
   Checkout der Factory (`.env`) und den App-Key. Es sperrt `file-read-data`, nicht `file-read*`,
   sonst scheitert `getcwd` an den Elternordnern. Ein Profil, das ganz `$HOME` sperrt und nur den
   Worktree freigibt, bricht SwiftPM. Im Datenordner (`FACTORY_DATA_DIR`) lesen die Commands nur
   den eigenen Worktree, das Bare-Repo ihres Projekts und die Namen in den Elternordnern des
   Worktrees; fremde Worktrees, Repos und Logs bleiben zu. Für den Coder gilt das noch nicht. Ausgehendes Netz ist gesperrt; nur der Schritt `setup`
   (Abhängigkeiten auflösen) darf ins Netz. Der Coder bekommt dieselbe Sperrliste per `--settings`
   (`sandbox.filesystem.denyRead` und `permissions.deny`, die auch in `bypassPermissions` gelten).
8. **Keine Sandbox in der Sandbox.** macOS erlaubt keine zweite Seatbelt-Sandbox innerhalb einer
   ersten (`sandbox_apply: Operation not permitted`). SwiftPM wertet `Package.swift` sonst in einer
   eigenen Sandbox aus; Swift-Commands laufen deshalb mit `--disable-sandbox`. Die Sandbox der
   Factory ersetzt die von SwiftPM.

## 3. Toolchain

9. **Xcode ist keine Voraussetzung.** Swift-Projekte bauen und testen mit den CLT, wenn sie dem
   Muster eines bestehenden Projekts folgen: reine SwiftPM-App, `SDKROOT` auf das 26.5-SDK der CLT
   (dem 27er fehlt das SwiftUI-Makro-Plugin), nur Swift Testing (die CLT haben kein XCTest), ein
   Test-Target, das `.app`-Bundle per Skript.
10. **`swift test` wackelt mit den CLT.** Etwa jeder dritte Lauf mit leerem Build-Ordner findet das
    Makro-Plugin von Swift Testing nicht, mit und ohne Sandbox. Der Test-Command eines Swift-Projekts
    ist deshalb ein Skript, das bei genau diesem Fehler einmal `.build` löscht und neu läuft.
11. `xcodebuild` wird nicht unterstützt, bis ein Projekt es braucht.

## 4. Betrieb

12. **`make up` startet den Host-Worker mit**, wenn es auf Darwin läuft und die DB ein aktives
    Projekt mit `execution_target = 'macos'` hat. `make down` stoppt ihn. Der Host-Worker teilt
    `FACTORY_DATA_DIR` und Postgres (`127.0.0.1:5432`) mit dem Container (Entscheidung 1).
    `scripts/host-worker.sh` liest `.env` und setzt `WORKER_EXECUTION_TARGETS=macos` und
    `WORKER_SANDBOX=seatbelt`. Die Config lehnt `macos` ohne Seatbelt ab. PID und Log liegen in
    `FACTORY_DATA_DIR` (`make logs S=host`).
13. **`make setup-project`** richtet ein Projekt aus einem Ordner mit PRD und Mockups ein, mit
    Rückfragen und vorbelegter Empfehlung. Für Swift-Projekte prüft es die CLT und das 26.5-SDK,
    nicht Xcode. Die Schritte: PRD wählen (Markdown mit H2-Phasen `## Phase N…` oder `## vN…`),
    git, Grundgerüst nach dem Fundus-Muster samt `CLAUDE.md` mit den Build-Regeln, Commit, Remote
    per `gh repo create` oder Push, Projekt mit Commands und Policy, dann ein `prd`-Item je Phase.
    Eine Phase mit H3-Abschnitten gibt ein Item je Abschnitt, mit dem Intro der Phase. Die Items
    hängen nacheinander voneinander ab und verweisen auf das PRD und die Mockups im Repo. Schon
    erledigte Schritte überspringt es; ein schon eingetragenes Projekt bricht ab, statt Items doppelt
    anzulegen.

## 5. Shortcuts und offene Punkte

14. Das Profil sperrt die Dateien unter `~/Library/Keychains`, nicht den Weg über Mach-Dienste
    (`security`-Befehl) und nicht lokale Sockets. Vor dem produktiven Einsatz braucht es dafür einen
    Test.
15. Wie die Bash-Sandbox von Claude Code mit `swift build` zusammenspielt, ist ungeprüft. Erwartet
    wird dasselbe Verhalten wie in Nr. 8.
16. App-Extensions (`.appex`, z. B. Quick Look) baut SwiftPM nicht. Das klärt das jeweilige Projekt,
    nicht die Factory.
