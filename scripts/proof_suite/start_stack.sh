#!/usr/bin/env bash
# Start the real local proof stack: Postgres, Firebase emulators, FastAPI, Vite.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"
cd "$ROOT"

# shellcheck source=scripts/test_harness/env.sh
source "$ROOT/scripts/test_harness/env.sh"
export DRAFT_MODULE_ENABLED=true
export DRAFT_PROOF_METRICS=true
export ALLOWED_ORIGINS="http://localhost:5173,http://127.0.0.1:5173"
export PYTHONPATH="$ROOT"
export VITE_USE_FIREBASE_EMULATOR=true
export VITE_FIREBASE_PROJECT_ID=demo-woo-combine
export VITE_FIREBASE_API_KEY=demo-api-key
export VITE_FIREBASE_AUTH_DOMAIN=demo-woo-combine.firebaseapp.com
export VITE_FIREBASE_APP_ID=1:123:web:demo

mkdir -p "$ROOT/.harness" "$ROOT/docs/qa-evidence"

"$ROOT/scripts/test_harness/start.sh"

if [[ -f "$ROOT/.harness/backend.pid" ]] && kill -0 "$(cat "$ROOT/.harness/backend.pid")" 2>/dev/null; then
  echo "Backend already running"
else
  "$ROOT/.venv/bin/uvicorn" backend.main:app --host 0.0.0.0 --port 8000 \
    >"$ROOT/.harness/backend.log" 2>&1 &
  echo $! > "$ROOT/.harness/backend.pid"
fi

if [[ -f "$ROOT/.harness/frontend.pid" ]] && kill -0 "$(cat "$ROOT/.harness/frontend.pid")" 2>/dev/null; then
  echo "Frontend already running"
else
  (
    cd "$ROOT/frontend"
    VITE_USE_FIREBASE_EMULATOR=true \
    VITE_FIREBASE_PROJECT_ID=demo-woo-combine \
    VITE_FIREBASE_API_KEY=demo-api-key \
    VITE_FIREBASE_AUTH_DOMAIN=demo-woo-combine.firebaseapp.com \
    VITE_FIREBASE_APP_ID=1:123:web:demo \
    npm run build
    npm run preview -- --host 127.0.0.1 --port 5173
  ) >"$ROOT/.harness/frontend.log" 2>&1 &
  echo $! > "$ROOT/.harness/frontend.pid"
fi

for _ in $(seq 1 90); do
  if curl -sf -A "Mozilla/5.0 ProofStack" "http://127.0.0.1:8000/health" >/dev/null 2>&1 \
    && curl -sf -A "Mozilla/5.0 ProofStack" "http://127.0.0.1:8000/api/draft-v2/health" >/dev/null 2>&1 \
    && curl -sf "http://127.0.0.1:5173/" >/dev/null 2>&1; then
    "$ROOT/.venv/bin/python" "$ROOT/scripts/proof_suite/seed_emulator.py" >"$ROOT/.harness/seed.json"
    echo "Proof stack is ready"
    exit 0
  fi
  sleep 1
done

echo "Timed out waiting for the proof stack" >&2
echo "---- backend ----" >&2
tail -n 80 "$ROOT/.harness/backend.log" >&2 || true
echo "---- frontend ----" >&2
tail -n 80 "$ROOT/.harness/frontend.log" >&2 || true
exit 1
