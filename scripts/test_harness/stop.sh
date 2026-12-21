#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if [[ -f "$ROOT/.harness/firebase-emulators.pid" ]]; then
  pid="$(cat "$ROOT/.harness/firebase-emulators.pid")"
  if kill -0 "$pid" 2>/dev/null; then
    kill "$pid" || true
  fi
  rm -f "$ROOT/.harness/firebase-emulators.pid"
fi
echo "Harness emulators stopped"
