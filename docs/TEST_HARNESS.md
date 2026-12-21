# Local and CI test harness

This harness runs Combine Core and Draft v2 checks with local Postgres and
Firebase Auth/Firestore emulators. It uses no production credentials and no
paid cloud services.

## What it provides

- Local Postgres database `woo_draft` for the Draft v2 module
- Firebase Auth emulator on `127.0.0.1:9099`
- Firestore emulator on `127.0.0.1:8080`
- Demo project id `demo-woo-combine`
- Smoke tests for Combine Core health routes
- Isolation tests proving Combine Core stays up when Draft v2 is disabled or
  the Draft database is down

## Limits

- The harness does not deploy to Render
- The harness does not talk to production Firebase
- Existing unit tests still use the in-memory FakeFirestore from `conftest.py`
- Emulator tests skip when `FIRESTORE_EMULATOR_HOST` or
  `FIREBASE_AUTH_EMULATOR_HOST` is unset
- Draft v2 is disabled unless `DRAFT_MODULE_ENABLED` is true
- Postgres probing uses a TCP connect and an optional `SELECT 1` when
  `psycopg` is installed

## Local commands

```bash
# Start Postgres and Firebase emulators
./scripts/test_harness/start.sh

# Load harness env in the current shell
source ./scripts/test_harness/env.sh

# Run harness smoke tests
./scripts/test_harness/run_smoke.sh

# Stop emulators
./scripts/test_harness/stop.sh
```

## Kill switch

`DRAFT_MODULE_ENABLED=false` makes every `/api/draft-v2/...` route return 503.
Combine Core routes such as `/health` and `/api/health` continue to return 200.
