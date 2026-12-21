#!/usr/bin/env bash
# Start local Postgres (if needed) and Firebase Auth/Firestore emulators.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"
# shellcheck source=scripts/test_harness/env.sh
source "$ROOT/scripts/test_harness/env.sh"

if command -v pg_isready >/dev/null 2>&1; then
  if ! pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
    if command -v service >/dev/null 2>&1; then
      sudo service postgresql start || true
    fi
  fi
fi

if command -v psql >/dev/null 2>&1; then
  sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='woo'" | grep -q 1 \
    || sudo -u postgres psql -c "CREATE USER woo WITH PASSWORD 'woo' SUPERUSER;"
  sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='woo_draft'" | grep -q 1 \
    || sudo -u postgres psql -c "CREATE DATABASE woo_draft OWNER woo;"
fi

if ! command -v firebase >/dev/null 2>&1; then
  echo "firebase CLI is required. Install with: npm install -g firebase-tools" >&2
  exit 1
fi

mkdir -p "$ROOT/.harness"
if [[ -f "$ROOT/.harness/firebase-emulators.pid" ]] && kill -0 "$(cat "$ROOT/.harness/firebase-emulators.pid")" 2>/dev/null; then
  echo "Firebase emulators already running"
else
  firebase emulators:start --only auth,firestore --project demo-woo-combine \
    >"$ROOT/.harness/firebase-emulators.log" 2>&1 &
  echo $! > "$ROOT/.harness/firebase-emulators.pid"
fi

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:8080/" >/dev/null 2>&1 || curl -sf "http://127.0.0.1:9099/" >/dev/null 2>&1; then
    echo "Harness is ready"
    echo "FIRESTORE_EMULATOR_HOST=$FIRESTORE_EMULATOR_HOST"
    echo "FIREBASE_AUTH_EMULATOR_HOST=$FIREBASE_AUTH_EMULATOR_HOST"
    echo "DRAFT_DATABASE_URL=$DRAFT_DATABASE_URL"
    exit 0
  fi
  sleep 1
done

echo "Timed out waiting for Firebase emulators. See .harness/firebase-emulators.log" >&2
exit 1
