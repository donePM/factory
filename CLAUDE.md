# CLAUDE.md

Software Factory (donePM). Verbindliche Doku: `docs/architecture/01–05`; bei Widerspruch gilt die höhere Nummer.

## Befehle

- `pnpm lint` (Biome), `pnpm format`, `pnpm typecheck` (tsc 7, dazu svelte-check mit TS 6 für `apps/ui`), `pnpm test` (Vitest)
- Tests brauchen Postgres: `docker compose up -d postgres`
- CLI: `pnpm factory <befehl>` mit `DATABASE_URL`

## Struktur

- `packages/core`: reine Logik ohne I/O (States, Übergangstabelle, Zod-Schemas, Budgets, Auto-Merge,
  Scope, Security-Verdict). Wird mit der UI geteilt.
- `apps/factory`: Worker und CLI. `db/` (Leases, gefencte Übergänge, Locks), `git/`, `runner/`
  (Claude Code, Fake), `worker/` (ein Step pro State), `cli/`.
- `apps/ui`: lokale Web-UI (SvelteKit), liest und handelt nur über `@factory/app/api`.
- `db/migrations`: SQL, aufsteigend nummeriert; bestehende Migrationen nie ändern.
- `apps/factory/test/e2e`: echte DB, echtes Git, Fake-Runner.

## Regeln

- Node führt `.ts` direkt aus: nur löschbare TypeScript-Syntax (`erasableSyntaxOnly`), keine Enums,
  keine Parameter-Properties, Imports mit `.ts`-Endung. Private Felder als `#feld`.
- Jede Statusänderung eines Pakets über `transition()` (Worker, gefenced) oder `humanTransition()`
  (CLI); nie direkt per `UPDATE ... SET state`.
- Steps müssen wiederholbar sein: Ein Worker kann jederzeit sterben, ein anderer macht weiter.
- Agent und Projekt-Kommandos laufen nur mit `sandboxEnv()`; keine Secrets an Subprozesse im Worktree.
- Eigene git-Aufrufe nur über `git()` aus `git/exec.ts` (Hooks aus, kein Credential-Prompt).
- Zod an jeder Grenze (Env, DB-JSON, Agent-Output, Dateien).
- Neues Verhalten zuerst als Test; Verhalten über den Worker-Loop als E2E-Szenario.
- Commits nach Conventional Commits.
