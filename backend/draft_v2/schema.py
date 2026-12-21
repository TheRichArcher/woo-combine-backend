"""Postgres schema for Draft v2. Applied lazily on first Draft DB use."""

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS draft_room (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    division TEXT,
    mode TEXT NOT NULL CHECK (mode IN ('standalone_csv', 'combine_linked')),
    order_type TEXT NOT NULL CHECK (order_type IN ('snake', 'linear')),
    pick_timer_seconds INTEGER NOT NULL DEFAULT 60,
    status TEXT NOT NULL CHECK (status IN ('SETUP', 'LIVE', 'PAUSED', 'COMPLETED')),
    current_pick_index INTEGER NOT NULL DEFAULT 0,
    commissioner_token TEXT NOT NULL,
    join_code TEXT NOT NULL UNIQUE,
    buddy_mode TEXT NOT NULL DEFAULT 'preference'
        CHECK (buddy_mode IN ('preference', 'hard')),
    order_locked BOOLEAN NOT NULL DEFAULT FALSE,
    pick_deadline TIMESTAMPTZ,
    combine_event_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS draft_team (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES draft_room(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    draft_slot INTEGER NOT NULL,
    coach_name TEXT,
    join_code TEXT NOT NULL,
    join_token TEXT NOT NULL,
    safe_pick_count INTEGER NOT NULL DEFAULT 0,
    coach_queue JSONB NOT NULL DEFAULT '[]'::jsonb,
    UNIQUE (room_id, draft_slot),
    UNIQUE (room_id, join_code),
    UNIQUE (room_id, join_token)
);

CREATE TABLE IF NOT EXISTS draft_athlete (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES draft_room(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    division TEXT,
    rank_score DOUBLE PRECISION,
    sibling_group TEXT,
    sibling_separated BOOLEAN NOT NULL DEFAULT FALSE,
    coach_kid_team_id TEXT,
    buddy_request TEXT,
    notes TEXT,
    source_id TEXT,
    is_safe_pick BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL CHECK (status IN ('AVAILABLE', 'DRAFTED', 'LOCKED')),
    drafted_team_id TEXT,
    drafted_pick_number INTEGER,
    UNIQUE (room_id, source_id)
);

CREATE TABLE IF NOT EXISTS draft_pick (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES draft_room(id) ON DELETE CASCADE,
    overall_pick INTEGER NOT NULL,
    round INTEGER NOT NULL,
    team_id TEXT NOT NULL REFERENCES draft_team(id),
    athlete_id TEXT NOT NULL REFERENCES draft_athlete(id),
    kind TEXT NOT NULL CHECK (kind IN ('live', 'auto', 'safe', 'linked', 'commissioner')),
    action_id TEXT NOT NULL,
    idempotency_key TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (room_id, overall_pick),
    UNIQUE (room_id, athlete_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS draft_pick_idempotency_uidx
    ON draft_pick (room_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS draft_action_log (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES draft_room(id) ON DELETE CASCADE,
    action_type TEXT NOT NULL CHECK (
        action_type IN ('pick', 'undo', 'pause', 'resume', 'override', 'complete')
    ),
    action_id TEXT,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS draft_athlete_room_idx ON draft_athlete (room_id);
CREATE INDEX IF NOT EXISTS draft_pick_room_idx ON draft_pick (room_id, overall_pick);
CREATE INDEX IF NOT EXISTS draft_action_log_room_idx ON draft_action_log (room_id, created_at);
"""
