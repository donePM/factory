#!/bin/sh
# Worker for execution_target macos on the Mac itself (doc 11 §4): reads .env, claims only macos,
# runs the agent and the commands under Seatbelt. Usage: host-worker.sh up|add|stop|down|status|logs|needed
# Instance 1 is the main one; `add` starts the next free instance 2, 3, … (N=<n> picks one for logs and stop).
set -eu
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export WORKER_EXECUTION_TARGETS=macos WORKER_SANDBOX=seatbelt
at() { # select instance $1: pid, log and worker id
  sfx=$([ "$1" = 1 ] || echo "-$1")
  pid="$FACTORY_DATA_DIR/host-worker$sfx.pid"
  log="$FACTORY_DATA_DIR/host-worker$sfx.log"
  WORKER_ID="$(hostname -s)-host$sfx"; export WORKER_ID
}
running() { [ -f "$pid" ] && kill -0 "$(cat "$pid")" 2>/dev/null; }
start() {
  [ -d node_modules ] || { echo "erst pnpm install ausführen" >&2; exit 1; }
  command -v claude >/dev/null || [ "${FACTORY_RUNNER:-}" = fake ] || { echo "claude CLI fehlt" >&2; exit 1; }
  mkdir -p "$FACTORY_DATA_DIR"
  nohup node apps/factory/src/cli/main.ts worker >>"$log" 2>&1 &
  echo $! >"$pid"
  echo "host worker $WORKER_ID gestartet (pid $!, log $log)"
}
stop() {
  if running; then
    kill "$(cat "$pid")"
    # SIGTERM lets the current step finish its lease handling; wait up to 30 s
    for _ in $(seq 30); do running || break; sleep 1; done
    running && echo "host worker $WORKER_ID reagiert nicht, pid $(cat "$pid")" >&2 && exit 1
    echo "host worker $WORKER_ID gestoppt"
  fi
  rm -f "$pid"
}
# Instances with a pid file, main one first.
each() { echo 1; ls "$FACTORY_DATA_DIR" 2>/dev/null | sed -n 's/^host-worker-\([0-9]*\)\.pid$/\1/p' | sort -n; }
at "${N:-1}"

case "${1:-}" in
needed) # exit 0 when an active project wants the Mac host
  [ "$(uname)" = Darwin ] || exit 1
  [ "$(docker exec factory-postgres psql -U factory software_factory -tAc \
    "SELECT 1 FROM projects WHERE is_active AND execution_target = 'macos' LIMIT 1" 2>/dev/null)" = 1 ] ;;
up)
  if running; then echo "host worker läuft schon (pid $(cat "$pid"))"; exit 0; fi
  start ;;
add)
  n=2; while at "$n"; running; do n=$((n + 1)); done
  start ;;
stop) # N=<n> or the newest extra instance; the main one stays
  n=${N:-1}; [ -n "${N:-}" ] || for i in $(each); do at "$i"; running && n=$i; done
  [ "$n" != 1 ] || { echo "kein zusätzlicher Host-Worker läuft (Haupt-Worker: make down)" >&2; exit 1; }
  at "$n"; stop ;;
down) for n in $(each); do at "$n"; stop; done ;;
status)
  for n in $(each); do
    at "$n"
    if running; then echo "host worker $WORKER_ID läuft (pid $(cat "$pid"))"; elif [ "$n" = 1 ]; then echo "host worker läuft nicht"; fi
  done ;;
logs) exec tail -f "$log" ;;
*) echo "usage: $0 up|add|stop|down|status|logs|needed" >&2; exit 2 ;;
esac
