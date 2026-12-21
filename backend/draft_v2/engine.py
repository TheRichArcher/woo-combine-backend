"""Youth-league draft rules engine backed by Postgres transactions."""

from __future__ import annotations

import json
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from .errors import DraftError
from .export_csv import render_roster_csv

MAX_SAFE_PICKS = 3


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _id(prefix: str) -> str:
    return f"{prefix}{uuid.uuid4().hex[:16]}"


def _token() -> str:
    return secrets.token_urlsafe(18)


def _join_code() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(6))


def _as_json(value: Any) -> str:
    return json.dumps(value, default=str)


def _row_dt(value):
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value)


class DraftEngine:
    """All live draft mutations go through this class and Postgres only."""

    def create_room(self, conn, payload: dict) -> dict:
        name = (payload.get("name") or "").strip()
        if not name:
            raise DraftError(400, "Room name is required")
        mode = payload.get("mode")
        if not mode:
            source = str(payload.get("source") or "").strip().lower()
            if source in {"combine", "combine_linked", "combined"}:
                mode = "combine_linked"
            else:
                mode = "standalone_csv"
        order_type = payload.get("order_type") or payload.get("draft_type") or "snake"
        if mode not in {"standalone_csv", "combine_linked"}:
            raise DraftError(400, "mode must be standalone_csv or combine_linked")
        if order_type not in {"snake", "linear"}:
            raise DraftError(400, "order_type must be snake or linear")
        buddy_mode = payload.get("buddy_mode") or "preference"
        if buddy_mode not in {"preference", "hard"}:
            raise DraftError(400, "buddy_mode must be preference or hard")
        if (
            "pick_timer_seconds" in payload
            and payload.get("pick_timer_seconds") is not None
        ):
            timer = int(payload.get("pick_timer_seconds"))
        else:
            timer = 60
        if timer < 0:
            raise DraftError(400, "pick_timer_seconds must be >= 0")

        room_id = _id("room_")
        commissioner_token = _token()
        join_code = _join_code()
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO draft_room (
                    id, name, division, mode, order_type, pick_timer_seconds,
                    status, current_pick_index, commissioner_token, join_code,
                    buddy_mode
                ) VALUES (%s, %s, %s, %s, %s, %s, 'SETUP', 0, %s, %s, %s)
                """,
                (
                    room_id,
                    name,
                    (payload.get("division") or None),
                    mode,
                    order_type,
                    timer,
                    commissioner_token,
                    join_code,
                    buddy_mode,
                ),
            )
        created_teams = []
        for index, team_entry in enumerate(payload.get("teams") or []):
            if isinstance(team_entry, dict):
                team_name = (team_entry.get("name") or "").strip()
                coach_name = team_entry.get("coach_name")
            else:
                team_name = str(team_entry or "").strip()
                coach_name = None
            if not team_name:
                raise DraftError(400, f"Team {index + 1} is missing a name")
            created_teams.append(
                self.add_team(
                    conn,
                    room_id,
                    {
                        "name": team_name,
                        "coach_name": coach_name,
                        "draft_slot": index + 1,
                    },
                )
            )
        room = self.get_room(conn, room_id)
        room["commissioner_token"] = commissioner_token
        room["room_id"] = room_id
        if created_teams:
            room["teams"] = created_teams
        return room

    def add_team(self, conn, room_id: str, payload: dict) -> dict:
        room = self._lock_room(conn, room_id)
        self._require_setup(room)
        name = (payload.get("name") or "").strip()
        if not name:
            raise DraftError(400, "Team name is required")
        with conn.cursor() as cur:
            cur.execute(
                "SELECT COALESCE(MAX(draft_slot), 0) AS max_slot FROM draft_team WHERE room_id = %s",
                (room_id,),
            )
            next_slot = int(
                payload.get("draft_slot") or (cur.fetchone()["max_slot"] + 1)
            )
            team_id = _id("team_")
            join_code = _join_code()
            join_token = _token()
            try:
                cur.execute(
                    """
                    INSERT INTO draft_team (
                        id, room_id, name, draft_slot, coach_name, join_code, join_token
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        team_id,
                        room_id,
                        name,
                        next_slot,
                        payload.get("coach_name"),
                        join_code,
                        join_token,
                    ),
                )
            except Exception as exc:
                raise DraftError(409, f"Could not add team: {exc}") from exc
        return self.get_team(conn, team_id)

    def set_order(self, conn, room_id: str, payload: dict) -> dict:
        room = self._lock_room(conn, room_id)
        self._require_setup(room)
        teams = self._teams(conn, room_id)
        if len(teams) < 2:
            raise DraftError(400, "At least two teams are required")

        randomize = bool(payload.get("randomize"))
        order_type = payload.get("order_type") or room["order_type"]
        if order_type not in {"snake", "linear"}:
            raise DraftError(400, "order_type must be snake or linear")

        if randomize:
            slots = list(range(1, len(teams) + 1))
            secrets.SystemRandom().shuffle(slots)
            assignment = {team["id"]: slots[i] for i, team in enumerate(teams)}
        else:
            team_ids = payload.get("team_ids") or []
            if sorted(team_ids) != sorted(t["id"] for t in teams):
                raise DraftError(400, "team_ids must include every team exactly once")
            assignment = {team_id: index + 1 for index, team_id in enumerate(team_ids)}

        with conn.cursor() as cur:
            # Two-phase slot rewrite avoids unique collisions.
            for team in teams:
                cur.execute(
                    "UPDATE draft_team SET draft_slot = %s WHERE id = %s",
                    (-team["draft_slot"], team["id"]),
                )
            for team_id, slot in assignment.items():
                cur.execute(
                    "UPDATE draft_team SET draft_slot = %s WHERE id = %s",
                    (slot, team_id),
                )
            cur.execute(
                """
                UPDATE draft_room
                SET order_type = %s, order_locked = TRUE
                WHERE id = %s
                """,
                (order_type, room_id),
            )
        return self.canonical_state(conn, room_id)

    def import_athletes(
        self,
        conn,
        room_id: str,
        athletes: list[dict],
        source: str,
        combine_event_id: Optional[str] = None,
    ) -> dict:
        room = self._lock_room(conn, room_id)
        self._require_setup(room)
        if source == "csv" and room["mode"] != "standalone_csv":
            raise DraftError(400, "CSV import is only valid for standalone_csv rooms")
        if source == "combine" and room["mode"] != "combine_linked":
            raise DraftError(
                400, "Combine import is only valid for combine_linked rooms"
            )

        teams = self._teams(conn, room_id)
        team_by_name = {t["name"].casefold(): t for t in teams}
        team_by_id = {t["id"]: t for t in teams}

        with conn.cursor() as cur:
            cur.execute("DELETE FROM draft_athlete WHERE room_id = %s", (room_id,))
            for athlete in athletes:
                coach_ref = athlete.get("coach_kid_team")
                coach_team_id = None
                if coach_ref:
                    coach_team_id = self._resolve_team_ref(
                        coach_ref, team_by_id, team_by_name
                    )
                    if not coach_team_id:
                        raise DraftError(
                            400,
                            f"Unknown coach_kid_team '{coach_ref}' for {athlete['name']}",
                        )
                athlete_id = _id("ath_")
                source_id = athlete.get("source_id") or athlete_id
                cur.execute(
                    """
                    INSERT INTO draft_athlete (
                        id, room_id, name, division, rank_score, sibling_group,
                        coach_kid_team_id, buddy_request, notes, source_id,
                        is_safe_pick, status
                    ) VALUES (
                        %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'AVAILABLE'
                    )
                    """,
                    (
                        athlete_id,
                        room_id,
                        athlete["name"],
                        athlete.get("division") or room.get("division"),
                        athlete.get("rank_score"),
                        athlete.get("sibling_group"),
                        coach_team_id,
                        athlete.get("buddy_request"),
                        athlete.get("notes"),
                        source_id,
                        bool(athlete.get("is_safe_pick") or coach_team_id),
                    ),
                )
            if source == "combine":
                cur.execute(
                    "UPDATE draft_room SET combine_event_id = COALESCE(%s, combine_event_id) WHERE id = %s",
                    (combine_event_id, room_id),
                )
        self._refresh_safe_pick_counts(conn, room_id)
        self._validate_safe_pick_limits(conn, room_id)
        return {
            "imported": len(athletes),
            "setup_flags": self.setup_flags(conn, room_id),
            "state": self.canonical_state(conn, room_id),
        }

    def review_siblings(self, conn, room_id: str, payload: dict) -> dict:
        room = self._lock_room(conn, room_id)
        self._require_setup(room)
        group = (payload.get("sibling_group") or "").strip()
        if not group:
            raise DraftError(400, "sibling_group is required")
        separated = bool(payload.get("separated", True))
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_athlete
                SET sibling_separated = %s
                WHERE room_id = %s AND sibling_group = %s
                """,
                (separated, room_id, group),
            )
            if cur.rowcount == 0:
                raise DraftError(404, "Sibling group not found")
        return self.canonical_state(conn, room_id)

    def set_safe_picks(self, conn, room_id: str, payload: dict) -> dict:
        room = self._lock_room(conn, room_id)
        self._require_setup(room)
        team_id = payload.get("team_id")
        athlete_ids = payload.get("athlete_ids") or payload.get("player_ids") or []
        team = self._team(conn, team_id)
        if not team or team["room_id"] != room_id:
            raise DraftError(404, "Team not found")
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_athlete
                SET is_safe_pick = FALSE, coach_kid_team_id = NULL
                WHERE room_id = %s
                  AND coach_kid_team_id = %s
                  AND COALESCE(notes, '') <> '__coach_kid__'
                """,
                (room_id, team_id),
            )
            # Keep original coach-kid assignments from ingest; replace extra Safe Picks.
            cur.execute(
                """
                UPDATE draft_athlete
                SET is_safe_pick = TRUE
                WHERE room_id = %s AND coach_kid_team_id = %s
                """,
                (room_id, team_id),
            )
            for athlete_id in athlete_ids:
                cur.execute(
                    """
                    UPDATE draft_athlete
                    SET is_safe_pick = TRUE,
                        coach_kid_team_id = COALESCE(coach_kid_team_id, %s)
                    WHERE id = %s AND room_id = %s AND status = 'AVAILABLE'
                    """,
                    (team_id, athlete_id, room_id),
                )
                if cur.rowcount != 1:
                    raise DraftError(400, f"Cannot assign Safe Pick {athlete_id}")
        self._refresh_safe_pick_counts(conn, room_id)
        self._validate_safe_pick_limits(conn, room_id)
        return self.canonical_state(conn, room_id)

    def set_queue(
        self, conn, room_id: str, actor: dict, athlete_ids: list[str]
    ) -> dict:
        self._lock_room(conn, room_id)
        team_id = actor.get("team_id")
        if actor["role"] == "commissioner":
            raise DraftError(400, "Commissioner queue updates require team_id")
        if not team_id:
            raise DraftError(403, "Coach token required")
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE draft_team SET coach_queue = %s::jsonb WHERE id = %s AND room_id = %s",
                (_as_json(list(athlete_ids)), team_id, room_id),
            )
        return self.canonical_state(conn, room_id)

    def start(self, conn, room_id: str, actor: dict) -> dict:
        self._require_commissioner(actor)
        room = self._lock_room(conn, room_id)
        self._require_setup(room)
        teams = self._teams(conn, room_id)
        athletes = self._athletes(conn, room_id)
        if len(teams) < 2:
            raise DraftError(400, "At least two teams are required")
        if not athletes:
            raise DraftError(400, "Import athletes before starting the draft")
        if not room["order_locked"]:
            # Default to current slot order.
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE draft_room SET order_locked = TRUE WHERE id = %s",
                    (room_id,),
                )
        self._refresh_safe_pick_counts(conn, room_id)
        self._validate_safe_pick_limits(conn, room_id)
        self._apply_safe_pick_locks(conn, room_id)
        self._advance_to_actionable_pick(conn, room_id)
        room = self._room(conn, room_id)
        deadline = self._deadline_for(room)
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_room
                SET status = 'LIVE', pick_deadline = %s
                WHERE id = %s
                """,
                (deadline, room_id),
            )
        self._maybe_complete(conn, room_id)
        return self.canonical_state(conn, room_id)

    def pause(self, conn, room_id: str, actor: dict) -> dict:
        self._require_commissioner(actor)
        room = self._lock_room(conn, room_id)
        if room["status"] != "LIVE":
            raise DraftError(409, "Only a LIVE draft can be paused")
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE draft_room SET status = 'PAUSED', pick_deadline = NULL WHERE id = %s",
                (room_id,),
            )
        self._log(conn, room_id, "pause", actor, {})
        return self.canonical_state(conn, room_id)

    def resume(self, conn, room_id: str, actor: dict) -> dict:
        self._require_commissioner(actor)
        room = self._lock_room(conn, room_id)
        if room["status"] != "PAUSED":
            raise DraftError(409, "Only a PAUSED draft can be resumed")
        deadline = self._deadline_for(room)
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE draft_room SET status = 'LIVE', pick_deadline = %s WHERE id = %s",
                (deadline, room_id),
            )
        self._log(conn, room_id, "resume", actor, {})
        return self.canonical_state(conn, room_id)

    def complete(self, conn, room_id: str, actor: dict) -> dict:
        self._require_commissioner(actor)
        room = self._lock_room(conn, room_id)
        if room["status"] == "COMPLETED":
            return self.canonical_state(conn, room_id)
        if room["status"] == "SETUP":
            raise DraftError(409, "Cannot complete a draft that has not started")
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_room
                SET status = 'COMPLETED', completed_at = NOW(), pick_deadline = NULL
                WHERE id = %s
                """,
                (room_id,),
            )
        self._log(conn, room_id, "complete", actor, {"reason": "commissioner"})
        return self.canonical_state(conn, room_id)

    def pick(
        self,
        conn,
        room_id: str,
        actor: dict,
        athlete_id: str,
        idempotency_key: Optional[str] = None,
        kind: Optional[str] = None,
    ) -> dict:
        room = self._lock_room(conn, room_id)
        self.maybe_auto_pick(conn, room_id)
        room = self._room(conn, room_id)
        if idempotency_key:
            existing = self._pick_by_idempotency(conn, room_id, idempotency_key)
            if existing:
                return self.canonical_state(conn, room_id)
        if room["status"] != "LIVE":
            raise DraftError(409, "Draft is not LIVE")

        on_clock = self._on_clock_team(conn, room)
        if not on_clock:
            self._maybe_complete(conn, room_id)
            raise DraftError(409, "No team is on the clock")

        if actor["role"] == "coach":
            if actor.get("team_id") != on_clock["id"]:
                raise DraftError(
                    403, "Coach can only pick for their own team on the clock"
                )
            pick_kind = kind or "live"
        elif actor["role"] == "commissioner":
            pick_kind = kind or "commissioner"
        else:
            raise DraftError(403, "Not allowed to pick")

        return self._commit_pick_unit(
            conn,
            room,
            on_clock,
            athlete_id,
            pick_kind,
            actor,
            idempotency_key,
        )

    def undo(self, conn, room_id: str, actor: dict) -> dict:
        self._require_commissioner(actor)
        room = self._lock_room(conn, room_id)
        if room["status"] not in {"LIVE", "PAUSED", "COMPLETED"}:
            raise DraftError(409, "Nothing to undo")
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT action_id, MIN(overall_pick) AS first_pick
                FROM draft_pick
                WHERE room_id = %s AND kind <> 'safe'
                GROUP BY action_id
                ORDER BY MIN(overall_pick) DESC
                LIMIT 1
                """,
                (room_id,),
            )
            last = cur.fetchone()
            if not last:
                raise DraftError(409, "No live picks to undo")
            action_id = last["action_id"]
            cur.execute(
                "SELECT * FROM draft_pick WHERE room_id = %s AND action_id = %s",
                (room_id, action_id),
            )
            picks = cur.fetchall()
            athlete_ids = [p["athlete_id"] for p in picks]
            cur.execute(
                "DELETE FROM draft_pick WHERE room_id = %s AND action_id = %s",
                (room_id, action_id),
            )
            cur.execute(
                """
                UPDATE draft_athlete
                SET status = 'AVAILABLE', drafted_team_id = NULL, drafted_pick_number = NULL
                WHERE id = ANY(%s)
                """,
                (athlete_ids,),
            )
            first_index = int(last["first_pick"]) - 1
            new_status = "PAUSED" if room["status"] == "PAUSED" else "LIVE"
            deadline = None if new_status == "PAUSED" else self._deadline_for(room)
            cur.execute(
                """
                UPDATE draft_room
                SET current_pick_index = %s, status = %s, completed_at = NULL,
                    pick_deadline = %s
                WHERE id = %s
                """,
                (first_index, new_status, deadline, room_id),
            )
        self._log(conn, room_id, "undo", actor, {"action_id": action_id})
        return self.canonical_state(conn, room_id)

    def override(
        self,
        conn,
        room_id: str,
        actor: dict,
        overall_pick: int,
        athlete_id: str,
    ) -> dict:
        self._require_commissioner(actor)
        room = self._lock_room(conn, room_id)
        if room["status"] not in {"LIVE", "PAUSED"}:
            raise DraftError(
                409, "Override is only allowed during a live or paused draft"
            )
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT * FROM draft_pick
                WHERE room_id = %s AND overall_pick = %s
                """,
                (room_id, overall_pick),
            )
            target = cur.fetchone()
        if not target:
            raise DraftError(404, "Pick not found")

        # Undo this action and every later non-safe action, then re-apply.
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT DISTINCT action_id
                FROM draft_pick
                WHERE room_id = %s AND overall_pick >= %s AND kind <> 'safe'
                """,
                (room_id, overall_pick),
            )
            action_ids = [row["action_id"] for row in cur.fetchall()]
            if action_ids:
                cur.execute(
                    "SELECT athlete_id FROM draft_pick WHERE room_id = %s AND action_id = ANY(%s)",
                    (room_id, action_ids),
                )
                athlete_ids = [row["athlete_id"] for row in cur.fetchall()]
                cur.execute(
                    "DELETE FROM draft_pick WHERE room_id = %s AND action_id = ANY(%s)",
                    (room_id, action_ids),
                )
                if athlete_ids:
                    cur.execute(
                        """
                        UPDATE draft_athlete
                        SET status = 'AVAILABLE', drafted_team_id = NULL,
                            drafted_pick_number = NULL
                        WHERE id = ANY(%s)
                        """,
                        (athlete_ids,),
                    )
            cur.execute(
                """
                UPDATE draft_room
                SET current_pick_index = %s, status = 'LIVE', completed_at = NULL
                WHERE id = %s
                """,
                (overall_pick - 1, room_id),
            )
        self._advance_to_actionable_pick(conn, room_id)
        room = self._room(conn, room_id)
        team = self._on_clock_team(conn, room)
        if not team:
            raise DraftError(409, "No team on the clock for override")
        state = self._commit_pick_unit(
            conn, room, team, athlete_id, "commissioner", actor, None
        )
        self._log(
            conn,
            room_id,
            "override",
            actor,
            {"overall_pick": overall_pick, "athlete_id": athlete_id},
        )
        return state

    def maybe_auto_pick(self, conn, room_id: str) -> Optional[dict]:
        room = self._room(conn, room_id)
        if not room or room["status"] != "LIVE":
            return None
        deadline = room.get("pick_deadline")
        if not deadline or room["pick_timer_seconds"] <= 0:
            return None
        if deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=timezone.utc)
        if deadline > _now():
            return None
        # Re-lock and confirm still expired.
        room = self._lock_room(conn, room_id)
        if room["status"] != "LIVE" or not room.get("pick_deadline"):
            return None
        deadline = room["pick_deadline"]
        if deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=timezone.utc)
        if deadline > _now():
            return None
        team = self._on_clock_team(conn, room)
        if not team:
            self._maybe_complete(conn, room_id)
            return self.canonical_state(conn, room_id)
        athlete_id = self._choose_auto_athlete(conn, room, team)
        if not athlete_id:
            self._maybe_complete(conn, room_id)
            return self.canonical_state(conn, room_id)
        actor = {"role": "commissioner", "created_by": "timer", "team_id": None}
        auto_key = f"auto:{room_id}:{room['current_pick_index']}:{deadline.isoformat()}"
        return self._commit_pick_unit(
            conn, room, team, athlete_id, "auto", actor, auto_key
        )

    def join(self, conn, payload: dict) -> dict:
        code = (
            payload.get("code")
            or payload.get("token")
            or payload.get("join_code")
            or ""
        ).strip()
        room_id = (payload.get("room_id") or "").strip() or None
        requested_team_id = (payload.get("team_id") or "").strip() or None
        display_name = (
            payload.get("display_name") or payload.get("coach_name") or ""
        ).strip() or None
        if not code:
            raise DraftError(400, "Join code or token is required")
        with conn.cursor() as cur:
            if room_id:
                cur.execute("SELECT * FROM draft_room WHERE id = %s", (room_id,))
            else:
                cur.execute(
                    """
                    SELECT * FROM draft_room
                    WHERE join_code = %s OR commissioner_token = %s
                    """,
                    (code, code),
                )
            room = cur.fetchone()
            if not room:
                cur.execute(
                    """
                    SELECT r.* FROM draft_room r
                    JOIN draft_team t ON t.room_id = r.id
                    WHERE t.join_code = %s OR t.join_token = %s
                    """,
                    (code, code),
                )
                room = cur.fetchone()
            if not room:
                raise DraftError(403, "Unknown room code or token")

            if code == room["commissioner_token"] or (
                payload.get("as_commissioner") and code == room["join_code"]
            ):
                return {
                    "role": "commissioner",
                    "room_id": room["id"],
                    "id": room["id"],
                    "token": room["commissioner_token"],
                    "team_id": None,
                    "join_code": room["join_code"],
                }

            cur.execute(
                """
                SELECT * FROM draft_team
                WHERE room_id = %s AND (join_code = %s OR join_token = %s)
                """,
                (room["id"], code, code),
            )
            team = cur.fetchone()
            if team:
                if display_name:
                    cur.execute(
                        "UPDATE draft_team SET coach_name = %s WHERE id = %s",
                        (display_name, team["id"]),
                    )
                return {
                    "role": "coach",
                    "room_id": room["id"],
                    "id": room["id"],
                    "token": team["join_token"],
                    "coach_token": team["join_token"],
                    "team_id": team["id"],
                    "team_name": team["name"],
                    "join_code": room["join_code"],
                }

            if code == room["join_code"]:
                teams = self._teams(conn, room["id"])
                if not requested_team_id:
                    return {
                        "needs_team": True,
                        "room_id": room["id"],
                        "id": room["id"],
                        "join_code": room["join_code"],
                        "teams": [
                            {"id": item["id"], "name": item["name"]} for item in teams
                        ],
                    }
                selected = next(
                    (item for item in teams if item["id"] == requested_team_id), None
                )
                if not selected:
                    raise DraftError(404, "Team not found")
                if display_name:
                    cur.execute(
                        "UPDATE draft_team SET coach_name = %s WHERE id = %s",
                        (display_name, selected["id"]),
                    )
                return {
                    "role": "coach",
                    "room_id": room["id"],
                    "id": room["id"],
                    "token": selected["join_token"],
                    "coach_token": selected["join_token"],
                    "team_id": selected["id"],
                    "team_name": selected["name"],
                    "join_code": room["join_code"],
                }
        raise DraftError(403, "Join code does not grant a draft role")

    def canonical_state(self, conn, room_id: str) -> dict:
        self.maybe_auto_pick(conn, room_id)
        room = self._room(conn, room_id)
        if not room:
            raise DraftError(404, "Draft room not found")
        teams = self._teams(conn, room_id)
        athletes = self._athletes(conn, room_id)
        picks = self._picks(conn, room_id)
        on_clock = None
        if room["status"] in {"LIVE", "PAUSED"}:
            on_clock = self._on_clock_team(conn, room)
        return {
            "room": {
                "id": room["id"],
                "name": room["name"],
                "division": room["division"],
                "mode": room["mode"],
                "order_type": room["order_type"],
                "pick_timer_seconds": room["pick_timer_seconds"],
                "status": room["status"],
                "current_pick_index": room["current_pick_index"],
                "join_code": room["join_code"],
                "buddy_mode": room["buddy_mode"],
                "pick_deadline": _row_dt(room.get("pick_deadline")),
                "created_at": _row_dt(room.get("created_at")),
                "completed_at": _row_dt(room.get("completed_at")),
            },
            "teams": [
                {
                    "id": t["id"],
                    "name": t["name"],
                    "draft_slot": t["draft_slot"],
                    "coach_name": t["coach_name"],
                    "join_code": t["join_code"],
                    "safe_pick_count": t["safe_pick_count"],
                    "coach_queue": t["coach_queue"] or [],
                }
                for t in teams
            ],
            "athletes": [
                {
                    "id": a["id"],
                    "name": a["name"],
                    "division": a["division"],
                    "rank_score": a["rank_score"],
                    "sibling_group": a["sibling_group"],
                    "sibling_separated": a["sibling_separated"],
                    "coach_kid_team_id": a["coach_kid_team_id"],
                    "buddy_request": a["buddy_request"],
                    "notes": a["notes"],
                    "source_id": a["source_id"],
                    "status": a["status"],
                    "drafted_team_id": a["drafted_team_id"],
                    "drafted_pick_number": a["drafted_pick_number"],
                    "is_safe_pick": a["is_safe_pick"],
                }
                for a in athletes
            ],
            "picks": [
                {
                    "id": p["id"],
                    "overall_pick": p["overall_pick"],
                    "round": p["round"],
                    "team_id": p["team_id"],
                    "athlete_id": p["athlete_id"],
                    "kind": p["kind"],
                    "action_id": p["action_id"],
                    "created_by": p["created_by"],
                    "created_at": _row_dt(p.get("created_at")),
                }
                for p in picks
            ],
            "on_clock_team_id": on_clock["id"] if on_clock else None,
            "buddy_warnings": self._buddy_warnings(conn, room, athletes, picks),
            "setup_flags": self.setup_flags(conn, room_id),
        }

    def setup_flags(self, conn, room_id: str) -> dict:
        athletes = self._athletes(conn, room_id)
        teams = {t["id"]: t for t in self._teams(conn, room_id)}
        conflicts = []
        by_name = {}
        for athlete in athletes:
            by_name.setdefault(athlete["name"].casefold(), []).append(athlete)
        for athlete in athletes:
            target = (athlete.get("buddy_request") or "").strip()
            if not target:
                continue
            matches = by_name.get(target.casefold()) or []
            if len(matches) != 1:
                conflicts.append(
                    {
                        "athlete_id": athlete["id"],
                        "reason": "unresolved_or_ambiguous_buddy",
                        "buddy_request": target,
                    }
                )
                continue
            buddy = matches[0]
            if (
                athlete.get("coach_kid_team_id")
                and buddy.get("coach_kid_team_id")
                and athlete["coach_kid_team_id"] != buddy["coach_kid_team_id"]
            ):
                conflicts.append(
                    {
                        "athlete_id": athlete["id"],
                        "reason": "buddy_locked_to_other_team",
                        "buddy_request": target,
                    }
                )
        safe_violations = [
            {
                "team_id": team_id,
                "team_name": team["name"],
                "safe_pick_count": team["safe_pick_count"],
            }
            for team_id, team in teams.items()
            if team["safe_pick_count"] > MAX_SAFE_PICKS
        ]
        return {
            "buddy_conflicts": conflicts,
            "safe_pick_violations": safe_violations,
        }

    def export_rows(self, conn, room_id: str) -> str:
        room = self._room(conn, room_id)
        if not room:
            raise DraftError(404, "Draft room not found")
        teams = {t["id"]: t for t in self._teams(conn, room_id)}
        picks = {p["athlete_id"]: p for p in self._picks(conn, room_id)}
        rows = []
        for athlete in self._athletes(conn, room_id):
            pick = picks.get(athlete["id"])
            team = (
                teams.get(athlete["drafted_team_id"])
                if athlete["drafted_team_id"]
                else None
            )
            rows.append(
                {
                    "team_name": team["name"] if team else "",
                    "draft_slot": team["draft_slot"] if team else None,
                    "coach_name": team["coach_name"] if team else "",
                    "athlete_name": athlete["name"],
                    "division": athlete["division"],
                    "overall_pick": pick["overall_pick"] if pick else None,
                    "round": pick["round"] if pick else None,
                    "pick_kind": pick["kind"] if pick else "",
                    "rank_score": athlete["rank_score"],
                    "sibling_group": athlete["sibling_group"],
                    "notes": athlete["notes"],
                    "status": athlete["status"],
                    "source_id": athlete["source_id"],
                }
            )
        rows.sort(
            key=lambda r: (
                r["draft_slot"] is None,
                r["draft_slot"] or 0,
                r["overall_pick"] or 10**9,
                r["athlete_name"],
            )
        )
        return render_roster_csv(rows)

    def get_room(self, conn, room_id: str) -> dict:
        room = self._room(conn, room_id)
        if not room:
            raise DraftError(404, "Draft room not found")
        return {
            "id": room["id"],
            "name": room["name"],
            "division": room["division"],
            "mode": room["mode"],
            "order_type": room["order_type"],
            "status": room["status"],
            "join_code": room["join_code"],
            "pick_timer_seconds": room["pick_timer_seconds"],
        }

    def get_team(self, conn, team_id: str) -> dict:
        team = self._team(conn, team_id)
        if not team:
            raise DraftError(404, "Team not found")
        return {
            "id": team["id"],
            "room_id": team["room_id"],
            "name": team["name"],
            "draft_slot": team["draft_slot"],
            "coach_name": team["coach_name"],
            "join_code": team["join_code"],
            "join_token": team["join_token"],
            "safe_pick_count": team["safe_pick_count"],
        }

    # --- internals ---

    def _commit_pick_unit(
        self,
        conn,
        room: dict,
        team: dict,
        athlete_id: str,
        kind: str,
        actor: dict,
        idempotency_key: Optional[str],
    ) -> dict:
        athlete = self._athlete(conn, athlete_id)
        if not athlete or athlete["room_id"] != room["id"]:
            raise DraftError(404, "Athlete not found")
        if athlete["status"] != "AVAILABLE":
            raise DraftError(409, "Athlete is not available")
        if athlete["status"] == "LOCKED" or (
            athlete.get("coach_kid_team_id")
            and athlete["coach_kid_team_id"] != team["id"]
            and athlete["is_safe_pick"]
        ):
            raise DraftError(409, "Athlete is locked to another team")

        unit = self._sibling_unit(conn, room["id"], athlete)
        future_slots = self._future_open_slots_for_team(
            conn, room, team["id"], include_current=True
        )
        if len(unit) > len(future_slots):
            raise DraftError(
                409,
                "Sibling group cannot be assigned: not enough remaining turns for this team",
            )

        self._enforce_buddy_hard_mode(conn, room, team, athlete)

        action_id = _id("act_")
        assigned = []
        try:
            for index, member in enumerate(unit):
                slot = future_slots[index]
                pick_kind = kind if index == 0 else "linked"
                pick_id = _id("pick_")
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO draft_pick (
                            id, room_id, overall_pick, round, team_id, athlete_id,
                            kind, action_id, idempotency_key, created_by
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            pick_id,
                            room["id"],
                            slot["overall_pick"],
                            slot["round"],
                            team["id"],
                            member["id"],
                            pick_kind,
                            action_id,
                            idempotency_key if index == 0 else None,
                            actor.get("created_by"),
                        ),
                    )
                    cur.execute(
                        """
                        UPDATE draft_athlete
                        SET status = 'DRAFTED', drafted_team_id = %s,
                            drafted_pick_number = %s
                        WHERE id = %s AND status = 'AVAILABLE'
                        """,
                        (team["id"], slot["overall_pick"], member["id"]),
                    )
                    if cur.rowcount != 1:
                        raise DraftError(409, "Athlete is not available")
                assigned.append(member["id"])
        except DraftError:
            raise
        except Exception as exc:
            message = str(exc).lower()
            if "unique" in message or "duplicate" in message:
                raise DraftError(
                    409, "Pick conflict: athlete or slot already taken"
                ) from exc
            raise

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_room
                SET current_pick_index = %s
                WHERE id = %s
                """,
                (room["current_pick_index"] + 1, room["id"]),
            )
        self._advance_to_actionable_pick(conn, room["id"])
        self._reset_deadline_if_live(conn, room["id"])
        self._log(
            conn,
            room["id"],
            "pick",
            actor,
            {
                "action_id": action_id,
                "athlete_ids": assigned,
                "kind": kind,
                "team_id": team["id"],
            },
            action_id=action_id,
        )
        self._maybe_complete(conn, room["id"])
        return self.canonical_state(conn, room["id"])

    def _apply_safe_pick_locks(self, conn, room_id: str) -> None:
        room = self._room(conn, room_id)
        teams = self._teams(conn, room_id)
        athletes = self._athletes(conn, room_id)
        action_id = _id("safe_")
        for team in teams:
            reserved = [
                a
                for a in athletes
                if a["is_safe_pick"] and a["coach_kid_team_id"] == team["id"]
            ]
            if len(reserved) > MAX_SAFE_PICKS:
                raise DraftError(
                    400,
                    f"Team {team['name']} has {len(reserved)} Safe Picks; maximum is {MAX_SAFE_PICKS}",
                )
            slots = self._future_open_slots_for_team(
                conn,
                {**room, "current_pick_index": 0},
                team["id"],
                include_current=True,
            )
            # Sibling units attached to a coach kid consume extra future turns.
            expanded: list[dict] = []
            seen = set()
            for athlete in reserved:
                for member in self._sibling_unit(conn, room_id, athlete):
                    if member["id"] not in seen:
                        expanded.append(member)
                        seen.add(member["id"])
            if len(expanded) > len(slots):
                raise DraftError(
                    400,
                    f"Team {team['name']} does not have enough turns for Safe Picks and siblings",
                )
            for index, athlete in enumerate(expanded):
                slot = slots[index]
                kind = "safe" if athlete["is_safe_pick"] else "linked"
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO draft_pick (
                            id, room_id, overall_pick, round, team_id, athlete_id,
                            kind, action_id, created_by
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'system')
                        """,
                        (
                            _id("pick_"),
                            room_id,
                            slot["overall_pick"],
                            slot["round"],
                            team["id"],
                            athlete["id"],
                            kind,
                            action_id,
                        ),
                    )
                    cur.execute(
                        """
                        UPDATE draft_athlete
                        SET status = 'DRAFTED', drafted_team_id = %s,
                            drafted_pick_number = %s
                        WHERE id = %s
                        """,
                        (team["id"], slot["overall_pick"], athlete["id"]),
                    )
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_athlete
                SET status = 'LOCKED'
                WHERE room_id = %s AND status = 'AVAILABLE' AND is_safe_pick = TRUE
                """,
                (room_id,),
            )

    def _advance_to_actionable_pick(self, conn, room_id: str) -> None:
        room = self._room(conn, room_id)
        teams = self._teams(conn, room_id)
        if not teams:
            return
        occupied = {p["overall_pick"] for p in self._picks(conn, room_id)}
        index = int(room["current_pick_index"])
        max_picks = self._max_pick_count(conn, room_id)
        while index < max_picks and (index + 1) in occupied:
            index += 1
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE draft_room SET current_pick_index = %s WHERE id = %s",
                (index, room_id),
            )

    def _maybe_complete(self, conn, room_id: str) -> None:
        room = self._room(conn, room_id)
        if room["status"] not in {"LIVE", "PAUSED"}:
            return
        available = [
            a for a in self._athletes(conn, room_id) if a["status"] == "AVAILABLE"
        ]
        on_clock = self._on_clock_team(conn, room)
        if available and on_clock:
            return
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_room
                SET status = 'COMPLETED', completed_at = NOW(), pick_deadline = NULL
                WHERE id = %s
                """,
                (room_id,),
            )
        self._log(
            conn,
            room_id,
            "complete",
            {"created_by": "system"},
            {"reason": "pool_exhausted"},
        )

    def _choose_auto_athlete(self, conn, room: dict, team: dict) -> Optional[str]:
        athletes = {
            a["id"]: a
            for a in self._athletes(conn, room["id"])
            if a["status"] == "AVAILABLE"
        }
        queue = team.get("coach_queue") or []
        if isinstance(queue, str):
            queue = json.loads(queue)
        for athlete_id in queue:
            athlete = athletes.get(athlete_id)
            if athlete and self._athlete_legal_for_team(conn, room, team, athlete):
                return athlete_id
        ranked = sorted(
            athletes.values(),
            key=lambda a: (-(a["rank_score"] or 0), a["name"]),
        )
        for athlete in ranked:
            if self._athlete_legal_for_team(conn, room, team, athlete):
                return athlete["id"]
        return None

    def _athlete_legal_for_team(self, conn, room, team, athlete) -> bool:
        if athlete["status"] != "AVAILABLE":
            return False
        if (
            athlete.get("coach_kid_team_id")
            and athlete["coach_kid_team_id"] != team["id"]
        ):
            return False
        unit = self._sibling_unit(conn, room["id"], athlete)
        slots = self._future_open_slots_for_team(
            conn, room, team["id"], include_current=True
        )
        if len(unit) > len(slots):
            return False
        try:
            self._enforce_buddy_hard_mode(conn, room, team, athlete)
        except DraftError:
            return False
        return True

    def _enforce_buddy_hard_mode(self, conn, room, team, athlete) -> None:
        if room.get("buddy_mode") != "hard":
            return
        request = (athlete.get("buddy_request") or "").strip()
        if not request:
            return
        athletes = self._athletes(conn, room["id"])
        matches = [a for a in athletes if a["name"].casefold() == request.casefold()]
        if len(matches) != 1:
            return
        buddy = matches[0]
        if buddy["status"] == "DRAFTED" and buddy["drafted_team_id"] != team["id"]:
            raise DraftError(409, "Hard buddy mode: requested buddy is on another team")

    def _buddy_warnings(self, conn, room, athletes, picks) -> list[dict]:
        warnings = []
        by_name = {}
        drafted_team = {
            a["id"]: a["drafted_team_id"] for a in athletes if a["drafted_team_id"]
        }
        for athlete in athletes:
            by_name.setdefault(athlete["name"].casefold(), []).append(athlete)
        on_clock = None
        if room["status"] in {"LIVE", "PAUSED"}:
            team = self._on_clock_team(conn, room)
            on_clock = team["id"] if team else None
        for athlete in athletes:
            request = (athlete.get("buddy_request") or "").strip()
            if not request or athlete["status"] != "AVAILABLE":
                continue
            matches = by_name.get(request.casefold()) or []
            if len(matches) != 1:
                continue
            buddy = matches[0]
            buddy_team = drafted_team.get(buddy["id"])
            if buddy_team and on_clock and buddy_team != on_clock:
                warnings.append(
                    {
                        "athlete_id": athlete["id"],
                        "athlete_name": athlete["name"],
                        "buddy_name": buddy["name"],
                        "buddy_team_id": buddy_team,
                        "mode": room.get("buddy_mode") or "preference",
                    }
                )
            elif buddy_team and on_clock and buddy_team == on_clock:
                warnings.append(
                    {
                        "athlete_id": athlete["id"],
                        "athlete_name": athlete["name"],
                        "buddy_name": buddy["name"],
                        "buddy_team_id": buddy_team,
                        "highlight": True,
                        "mode": room.get("buddy_mode") or "preference",
                    }
                )
        return warnings

    def _sibling_unit(self, conn, room_id: str, athlete: dict) -> list[dict]:
        group = athlete.get("sibling_group")
        if not group or athlete.get("sibling_separated"):
            return [athlete]
        members = [
            a
            for a in self._athletes(conn, room_id)
            if a.get("sibling_group") == group
            and not a.get("sibling_separated")
            and a["status"] == "AVAILABLE"
        ]
        members.sort(key=lambda a: (a["name"], a["id"]))
        # Keep the selected athlete first so the live pick is the requested player.
        members.sort(key=lambda a: 0 if a["id"] == athlete["id"] else 1)
        return members or [athlete]

    def _future_open_slots_for_team(
        self, conn, room: dict, team_id: str, include_current: bool
    ) -> list[dict]:
        teams = self._teams(conn, room["id"])
        occupied = {p["overall_pick"] for p in self._picks(conn, room["id"])}
        start = int(room["current_pick_index"])
        if not include_current:
            start += 1
        max_picks = self._max_pick_count(conn, room["id"])
        slots = []
        for index in range(start, max_picks):
            overall = index + 1
            if overall in occupied:
                continue
            slot_team = self._team_for_index(teams, room["order_type"], index)
            if slot_team and slot_team["id"] == team_id:
                slots.append(
                    {
                        "index": index,
                        "overall_pick": overall,
                        "round": (index // len(teams)) + 1,
                    }
                )
        return slots

    def _on_clock_team(self, conn, room: dict) -> Optional[dict]:
        teams = self._teams(conn, room["id"])
        if not teams:
            return None
        index = int(room["current_pick_index"])
        if index >= self._max_pick_count(conn, room["id"]):
            return None
        occupied = {p["overall_pick"] for p in self._picks(conn, room["id"])}
        if (index + 1) in occupied:
            return None
        return self._team_for_index(teams, room["order_type"], index)

    def _team_for_index(
        self, teams: list[dict], order_type: str, index: int
    ) -> Optional[dict]:
        if not teams:
            return None
        n = len(teams)
        round_num = index // n
        pos = index % n
        ordered = sorted(teams, key=lambda t: t["draft_slot"])
        if order_type == "snake" and round_num % 2 == 1:
            ordered = list(reversed(ordered))
        return ordered[pos]

    def _max_pick_count(self, conn, room_id: str) -> int:
        athletes = self._athletes(conn, room_id)
        teams = self._teams(conn, room_id)
        if not teams:
            return 0
        # Enough rounds to place every athlete, plus a cushion for reserved skips.
        rounds = max(1, (len(athletes) + len(teams) - 1) // len(teams) + MAX_SAFE_PICKS)
        return rounds * len(teams)

    def _refresh_safe_pick_counts(self, conn, room_id: str) -> None:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE draft_team t
                SET safe_pick_count = (
                    SELECT COUNT(*) FROM draft_athlete a
                    WHERE a.room_id = t.room_id
                      AND a.is_safe_pick = TRUE
                      AND a.coach_kid_team_id = t.id
                )
                WHERE t.room_id = %s
                """,
                (room_id,),
            )

    def _validate_safe_pick_limits(self, conn, room_id: str) -> None:
        for team in self._teams(conn, room_id):
            if team["safe_pick_count"] > MAX_SAFE_PICKS:
                raise DraftError(
                    400,
                    f"Team {team['name']} has {team['safe_pick_count']} Safe Picks; maximum is {MAX_SAFE_PICKS}",
                )

    def _reset_deadline_if_live(self, conn, room_id: str) -> None:
        room = self._room(conn, room_id)
        if room["status"] != "LIVE":
            return
        deadline = self._deadline_for(room)
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE draft_room SET pick_deadline = %s WHERE id = %s",
                (deadline, room_id),
            )

    def _deadline_for(self, room: dict):
        seconds = int(room.get("pick_timer_seconds") or 0)
        if seconds <= 0:
            return None
        return _now() + timedelta(seconds=seconds)

    def _resolve_team_ref(
        self, ref: str, team_by_id: dict, team_by_name: dict
    ) -> Optional[str]:
        if ref in team_by_id:
            return ref
        team = team_by_name.get(str(ref).casefold())
        return team["id"] if team else None

    def _require_setup(self, room: dict) -> None:
        if room["status"] != "SETUP":
            raise DraftError(409, "Room is no longer in SETUP")

    def _require_commissioner(self, actor: dict) -> None:
        if actor.get("role") != "commissioner":
            raise DraftError(403, "Commissioner token required")

    def _lock_room(self, conn, room_id: str) -> dict:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM draft_room WHERE id = %s FOR UPDATE",
                (room_id,),
            )
            room = cur.fetchone()
        if not room:
            raise DraftError(404, "Draft room not found")
        return room

    def _room(self, conn, room_id: str) -> Optional[dict]:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM draft_room WHERE id = %s", (room_id,))
            return cur.fetchone()

    def _teams(self, conn, room_id: str) -> list[dict]:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM draft_team WHERE room_id = %s ORDER BY draft_slot, name",
                (room_id,),
            )
            return list(cur.fetchall())

    def _team(self, conn, team_id: Optional[str]) -> Optional[dict]:
        if not team_id:
            return None
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM draft_team WHERE id = %s", (team_id,))
            return cur.fetchone()

    def _athletes(self, conn, room_id: str) -> list[dict]:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM draft_athlete WHERE room_id = %s ORDER BY name, id",
                (room_id,),
            )
            return list(cur.fetchall())

    def _athlete(self, conn, athlete_id: str) -> Optional[dict]:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM draft_athlete WHERE id = %s", (athlete_id,))
            return cur.fetchone()

    def _picks(self, conn, room_id: str) -> list[dict]:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM draft_pick WHERE room_id = %s ORDER BY overall_pick",
                (room_id,),
            )
            return list(cur.fetchall())

    def _pick_by_idempotency(self, conn, room_id: str, key: str) -> Optional[dict]:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT * FROM draft_pick
                WHERE room_id = %s AND idempotency_key = %s
                """,
                (room_id, key),
            )
            return cur.fetchone()

    def _log(
        self,
        conn,
        room_id: str,
        action_type: str,
        actor: dict,
        payload: dict,
        action_id: Optional[str] = None,
    ) -> None:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO draft_action_log (
                    id, room_id, action_type, action_id, payload, created_by
                ) VALUES (%s, %s, %s, %s, %s::jsonb, %s)
                """,
                (
                    _id("log_"),
                    room_id,
                    action_type,
                    action_id,
                    _as_json(payload),
                    actor.get("created_by"),
                ),
            )


engine = DraftEngine()
