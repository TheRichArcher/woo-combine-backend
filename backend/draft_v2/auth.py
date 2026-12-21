"""Token and role resolution for Draft v2 rooms."""

from __future__ import annotations

from typing import Optional

from .errors import DraftError


def extract_token(
    authorization: Optional[str] = None,
    x_draft_token: Optional[str] = None,
    query_token: Optional[str] = None,
) -> Optional[str]:
    if x_draft_token:
        return x_draft_token.strip()
    if query_token:
        return query_token.strip()
    if authorization:
        value = authorization.strip()
        if value.lower().startswith("bearer "):
            return value[7:].strip()
        return value
    return None


def resolve_actor(conn, room_id: str, token: Optional[str]) -> dict:
    """Return actor dict or raise 403."""
    if not token:
        raise DraftError(403, "Draft token required")

    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, commissioner_token, join_code FROM draft_room WHERE id = %s",
            (room_id,),
        )
        room = cur.fetchone()
        if not room:
            raise DraftError(404, "Draft room not found")
        if token == room["commissioner_token"]:
            return {
                "role": "commissioner",
                "team_id": None,
                "token": token,
                "created_by": "commissioner",
            }

        cur.execute(
            """
            SELECT id, name, join_token, join_code
            FROM draft_team
            WHERE room_id = %s AND (join_token = %s OR join_code = %s)
            """,
            (room_id, token, token),
        )
        team = cur.fetchone()
        if team:
            return {
                "role": "coach",
                "team_id": team["id"],
                "token": token,
                "created_by": f"coach:{team['id']}",
            }

    raise DraftError(403, "Invalid draft token")
