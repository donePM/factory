#!/bin/sh
# Worker for execution_target macos on the Mac itself (doc 11 §4): reads .env, claims only macos,
# runs the agent and the commands under Seatbelt. Usage: host-worker.sh up|down|status|logs|needed
set -eu
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export WORKER_EXECUTION_TARGETS=macos WORKER_SANDBOX=seatbelt WORKER_ID="$(hostname -s)-host"
pid="$FACTORY_DATA_DIR/host-worker.pid"
log="$FACTORY_DATA_DIR/host-worker.log"
running() { [ -f "$pid" ] && kill -0 "$(cat "$pid")" 2>/dev/null; }

case "${1:-}" in
needed) # exit 0 when an active project wants the Mac host
  [ "$(uname)" = Darwin ] || exit 1
  [ "$(docker exec factory-postgres psql -U factory software_factory -tAc \
    "SELECT 1 FROM projects WHERE is_active AND execution_target = 'macos' LIMIT 1" 2>/dev/null)" = 1 ] ;;
up)
  if running; then echo "host worker läuft schon (pid $(cat "$pid"))"; exit 0; fi
  [ -d node_modules ] || { echo "erst pnpm install ausführen" >&2; exit 1; }
  command -v claude >/dev/null || [ "${FACTORY_RUNNER:-}" = fake ] || { echo "claude CLI fehlt" >&2; exit 1; }
  mkdir -p "$FACTORY_DATA_DIR"
  nohup node apps/factory/src/cli/main.ts worker >>"$log" 2>&1 &
  echo $! >"$pid"
  echo "host worker gestartet (pid $!, log $log)" ;;
down)
  if running; then
    kill "$(cat "$pid")"
    # SIGTERM lets the current step finish its lease handling; wait up to 30 s
    for _ in $(seq 30); do running || break; sleep 1; done
    running && echo "host worker reagiert nicht, pid $(cat "$pid")" >&2 && exit 1
    echo "host worker gestoppt"
  fi
  rm -f "$pid" ;;
status) if running; then echo "host worker läuft (pid $(cat "$pid"))"; else echo "host worker läuft nicht"; fi ;;
logs) exec tail -f "$log" ;;
*) echo "usage: $0 up|down|status|logs|needed" >&2; exit 2 ;;
esac
