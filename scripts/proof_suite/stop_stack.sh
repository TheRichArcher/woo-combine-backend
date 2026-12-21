#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

stop_pidfile() {
  local file="$1"
  if [[ -f "$file" ]]; then
    local pid
    pid="$(cat "$file")"
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" || true
    fi
    rm -f "$file"
  fi
}

stop_pidfile "$ROOT/.harness/frontend.pid"
stop_pidfile "$ROOT/.harness/backend.pid"
"$ROOT/scripts/test_harness/stop.sh"
echo "Proof stack stopped"
