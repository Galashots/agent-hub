#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${AGENT_HUB_HOST:-127.0.0.1}"
PORT="${AGENT_HUB_PORT:-18790}"
DATA_DIR="${AGENT_HUB_DATA_DIR:-$ROOT/data}"
BASE_URL="http://${HOST}:${PORT}"
OPEN_BROWSER=0

for arg in "$@"; do
  case "$arg" in
    --open|-o) OPEN_BROWSER=1 ;;
  esac
done

mkdir -p "$DATA_DIR"
export AGENT_HUB_HOST="$HOST"
export AGENT_HUB_PORT="$PORT"
export AGENT_HUB_DATA_DIR="$DATA_DIR"

check_health() {
  node -e "fetch('${BASE_URL}/health',{signal:AbortSignal.timeout(1500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
}

if ! check_health; then
  nohup node --no-warnings "$ROOT/src/server.mjs" >> "$DATA_DIR/hub.log" 2>&1 </dev/null &
  for _ in $(seq 1 50); do
    if check_health; then break; fi
    sleep 0.15
  done
fi

if ! check_health; then
  echo "Agent Hub failed to start on ${BASE_URL}" >&2
  exit 1
fi

node --no-warnings "$ROOT/cli.mjs" status --port "$PORT" --host "$HOST" --data-dir "$DATA_DIR"
URL="$(node --no-warnings "$ROOT/cli.mjs" url --port "$PORT" --host "$HOST" --data-dir "$DATA_DIR")"
echo "Open UI: $URL"

if [ "$OPEN_BROWSER" -eq 1 ]; then
  if command -v open >/dev/null 2>&1; then open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 &
  fi
fi
