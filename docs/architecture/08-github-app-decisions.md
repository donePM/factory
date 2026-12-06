# GitHub App und Login: verbindliche Entscheidungen

Dieses Dokument ergänzt 01–07. Bei Widerspruch gilt dieses Dokument.

Umfang: Der Worker authentifiziert sich als GitHub App statt mit einem persönlichen Token. Die Web-UI
bekommt einen Login über dieselbe App.

## 1. Worker als GitHub App

1. **Vorrang.** Sind `GITHUB_APP_ID` und `GITHUB_APP_PRIVATE_KEY_PATH` gesetzt, nutzt der Worker die
   App, sonst wie bisher `GITHUB_TOKEN`. Beide App-Variablen oder keine; der Pfad ist absolut. Ein
   kaputter Schlüssel lässt den Worker beim Start scheitern, nicht erst beim ersten Poll.
2. **Token pro Repo.** Aus dem Schlüssel entsteht ein App-JWT (RS256, `node:crypto`, 9 min gültig,
   `iat` 60 s zurück gegen Uhrabweichung). Damit holt der Worker pro Repo ein Installation-Token, das
   nur auf dieses Repo beschränkt ist. Es wird im Speicher gecacht und 5 min vor Ablauf erneuert.
   Gleichzeitige Aufrufe teilen sich eine Anfrage; ein Fehler wird nicht gecacht.
3. **API-Client.** `GithubDeps.token` ist ein String (PAT) oder eine Funktion `repo → Token`. Der
   Client liest das Repo aus dem Pfad `/repos/<owner>/<name>/…`. Ingest, Egress-Outbox und
   Remediation laufen ohne weitere Änderung über die App.
4. **git.** Für eigene git-Aufrufe des Workers (Clone, Fetch, Push) auf `https://github.com/…`
   setzt `gitAuthEnv` das Token als `http.extraheader` über `GIT_CONFIG_COUNT/KEY/VALUE`. Es steht
   damit weder in der Remote-URL noch in `.git/config` noch in einem Log. SSH-Remotes nutzen weiter
   die SSH-Keys des Systems, ein PAT-Setup weiter den Credential-Helper.
5. **Nie an den Agenten.** App-ID, Schlüsselpfad, `GIT_CONFIG_*` und die UI-Secrets stehen nicht in
   der Allowlist von `sandboxEnv`; ein Test prüft das. Sie stehen nie in `config_json` oder der DB.

## 2. Login der Web-UI

6. **OAuth der App.** `/auth/login` leitet mit einem zufälligen `state` (Cookie, 10 min, Pfad
   `/auth`) zu GitHub. `/auth/callback` prüft den `state`, tauscht den Code, liest `GET /user` und
   verwirft das User-Token sofort. Die UI handelt nie mit Rechten des Users bei GitHub.
7. **Session.** Ein Cookie mit Login und Ablauf, HMAC-SHA256-signiert mit `FACTORY_SESSION_SECRET`
   (mindestens 32 Zeichen), 12 h, `HttpOnly`, `SameSite=Lax`, `Secure` bei https. Kein Server-State,
   keine Tabelle. CSRF deckt die Origin-Prüfung von SvelteKit ab.
8. **Allowlist Pflicht.** `FACTORY_UI_ALLOWED_USERS` (GitHub-Logins, Komma-getrennt) muss gesetzt
   sein, sonst startet die UI nicht. Die Allowlist wird bei jedem Request geprüft: Wer entfernt wird,
   verliert den Zugang ohne neues Secret.
9. **Akteur.** Aktionen eines angemeldeten Users laufen als `github:<login>` in die Historie. Ohne
   `GITHUB_APP_CLIENT_ID` bleibt die UI ohne Login und `ui:local` wie bisher.

## 3. Bewusst weggelassen

10. **Kein Manifest-Flow.** Er bräuchte einen öffentlich erreichbaren Redirect und einen Code-Tausch
    in der Factory, nur um einmal eine App anzulegen. Stattdessen öffnet eine vorausgefüllte URL
    `settings/apps/new?…` das Formular (README). Shortcut: von Hand einrichten; erst bei vielen
    Installationen automatisieren.
11. **Kein Projekt-Assistent.** Projekte und Sources entstehen weiter per CLI.
12. **Keine Webhooks.** Ingest bleibt Polling (06). Webhooks bräuchten einen öffentlichen Endpunkt.

## 4. Bekannte Grenzen

13. Der Agent läuft im selben Container wie der Worker. Ein Agent mit Shell-Zugriff kann die
    Schlüsseldatei oder die Umgebung des Worker-Prozesses lesen, wie bisher `GITHUB_TOKEN`. Das
    Installation-Token begrenzt den Schaden auf die Repos der Installation; die Trennung in eigene
    Container folgt mit der Sandbox aus der Roadmap.
14. Ein echter Lauf gegen GitHub ist in den Tests nicht abgedeckt; die Tests stubben `fetch`.
