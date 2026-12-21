# WooCombine + Woo Draft v2 runbook

Local operations only. This runbook does not deploy to Render and does not use production Firebase.

## Start

```bash
./scripts/proof_suite/start_stack.sh
```

This starts:

- Postgres database `woo_draft`
- Firebase Auth emulator on `127.0.0.1:9099`
- Firestore emulator on `127.0.0.1:8080`
- FastAPI on `0.0.0.0:8000` with `DRAFT_MODULE_ENABLED=true`
- Vite frontend on `127.0.0.1:5173`

Harness-only emulator start remains `./scripts/test_harness/start.sh`.

## Stop

```bash
./scripts/proof_suite/stop_stack.sh
```

## Recover

1. Stop the stack.
2. Confirm Postgres is accepting connections: `pg_isready -h 127.0.0.1 -p 5432`.
3. Start the stack again.
4. If Draft tables are missing, the backend recreates them on first Draft DB use.
5. If a live room looks stale in the browser, reload the room page. The client resyncs canonical state over HTTP and WebSocket.

## Postgres backup and restore

```bash
pg_dump postgresql://woo:woo@127.0.0.1:5432/woo_draft > /tmp/woo_draft.sql
psql postgresql://woo:woo@127.0.0.1:5432/woo_draft < /tmp/woo_draft.sql
```

Take backups before destructive local experiments. Render deploys are out of scope for this runbook.

## Kill switch

`DRAFT_MODULE_ENABLED=false` makes every `/api/draft-v2/...` route return 503.
Combine Core routes such as `/health` and `/api/health` stay available.

If Draft Postgres is down, Draft v2 returns 503 and Combine Core continues to answer.

## Proof suite

```bash
./scripts/proof_suite/start_stack.sh
cd e2e && npm test
```

Screenshots land in `docs/qa-evidence/`.

## Known gaps

- Proof runs use local emulators only. They do not measure production Render latency.
- Firestore read counts come from the optional `DRAFT_PROOF_METRICS` wrapper around the backend Firestore client. Browser Firestore SDK reads are outside that counter.
- Combined draft proof locks a seeded emulator event, then imports a snapshot through `/import-combine`.
- The frontend CSV export button downloads the server file when the room token is present. If that request fails, the page builds a client CSV from the current roster.
- Sibling separation and Safe Pick assignment are commissioner SETUP controls. They are not available after the draft starts.
- The frontend has no service worker. A full document reload cannot fetch the app shell while the browser is fully offline. The mobile proof keeps pending scores in IndexedDB across that reload by restoring the local preview network only long enough to reload, then going offline again before flush.
- Local proof uses Firebase emulators and a Vite preview build with `VITE_USE_FIREBASE_EMULATOR=true`.
