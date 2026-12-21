#!/usr/bin/env bash
# Run Combine Core + Draft v2 isolation smoke tests against the local harness.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck source=scripts/test_harness/env.sh
source "$ROOT/scripts/test_harness/env.sh"

cd "$ROOT/backend"
PYTHONPATH="$ROOT" python -m pytest -q \
  tests/test_combine_core_smoke.py \
  tests/test_draft_v2_isolation.py \
  tests/test_harness_emulators.py
