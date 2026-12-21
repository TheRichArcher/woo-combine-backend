#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"
cd "$ROOT"
./scripts/proof_suite/start_stack.sh
cd "$ROOT/e2e"
npm test
