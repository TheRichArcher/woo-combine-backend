"""Draft v2 HTTP and WebSocket routes, mounted at /api/draft-v2."""

from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import (
    APIRouter,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import Response

from .auth import extract_token, resolve_actor
from .config import is_draft_module_enabled
from .csv_import import athletes_from_combine_snapshot, parse_athlete_csv
from .db import check_draft_database, transaction
from .engine import engine
from .errors import DraftDbUnavailable, DraftError
from .hub import hub
from backend.firestore_reads import (
    firestore_read_count,
    proof_metrics_enabled,
    reset_firestore_reads,
)

router = APIRouter(prefix="/draft-v2", tags=["Draft v2"])


def _ensure_enabled() -> None:
    if not is_draft_module_enabled():
        raise HTTPException(
            status_code=503,
            detail="Draft module is disabled",
        )


def _ensure_db() -> None:
    status = check_draft_database()
    if not status.get("reachable"):
        raise HTTPException(
            status_code=503,
            detail={
                "status": "unavailable",
                "module": "draft_v2",
                "database": status,
            },
        )


def _handle(exc: Exception):
    if isinstance(exc, DraftError):
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    if isinstance(exc, DraftDbUnavailable):
        raise HTTPException(status_code=503, detail=exc.detail) from exc
    raise exc


def _token_from_request(
    authorization: Optional[str],
    x_draft_token: Optional[str],
    token: Optional[str] = None,
) -> Optional[str]:
    return extract_token(authorization, x_draft_token, token)


async def _broadcast_state(room_id: str, event_type: str, state: dict) -> None:
    await hub.broadcast(
        room_id,
        {"type": event_type, "room_id": room_id, "state": state},
    )
    if state.get("room", {}).get("status") == "COMPLETED" and event_type != "COMPLETED":
        await hub.broadcast(
            room_id,
            {"type": "COMPLETED", "room_id": room_id, "state": state},
        )


def _run(fn):
    _ensure_enabled()
    _ensure_db()
    try:
        with transaction() as conn:
            return fn(conn)
    except Exception as exc:
        _handle(exc)


@router.get("/health")
def draft_v2_health():
    """Draft module health. Does not affect Combine Core /health."""
    _ensure_enabled()
    db_status = check_draft_database()
    if not db_status.get("reachable"):
        raise HTTPException(
            status_code=503,
            detail={
                "status": "unavailable",
                "module": "draft_v2",
                "database": db_status,
            },
        )
    return {
        "status": "ok",
        "module": "draft_v2",
        "database": db_status,
    }


@router.get("/proof/metrics")
def draft_v2_proof_metrics():
    """Local proof metrics. Disabled unless DRAFT_PROOF_METRICS is true."""
    if not proof_metrics_enabled():
        raise HTTPException(status_code=404, detail="Proof metrics are disabled")
    return {"firestore_reads": firestore_read_count()}


@router.post("/proof/metrics/reset")
def draft_v2_proof_metrics_reset():
    if not proof_metrics_enabled():
        raise HTTPException(status_code=404, detail="Proof metrics are disabled")
    reset_firestore_reads()
    return {"firestore_reads": 0}


@router.get("/status")
def draft_v2_status():
    """Lightweight module status for isolation checks."""
    _ensure_enabled()
    return {
        "module": "draft_v2",
        "enabled": True,
        "api_prefix": "/api/draft-v2",
    }


@router.post("/rooms")
def create_room(payload: dict):
    def work(conn):
        return engine.create_room(conn, payload)

    return _run(work)


@router.post("/join")
def join_room(payload: dict):
    def work(conn):
        return engine.join(conn, payload)

    return _run(work)


@router.get("/rooms/{room_id}")
def get_room_state(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
    token: Optional[str] = Query(default=None),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token, token)
        )
        state = engine.canonical_state(conn, room_id)
        state["actor"] = {"role": actor["role"], "team_id": actor["team_id"]}
        return state

    return _run(work)


@router.post("/rooms/{room_id}/teams")
def add_team(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        if actor["role"] != "commissioner":
            raise DraftError(403, "Commissioner token required")
        return engine.add_team(conn, room_id, payload)

    return _run(work)


@router.post("/rooms/{room_id}/order")
def set_order(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        if actor["role"] != "commissioner":
            raise DraftError(403, "Commissioner token required")
        return engine.set_order(conn, room_id, payload)

    return _run(work)


@router.post("/rooms/{room_id}/import-csv")
async def import_csv(
    room_id: str,
    request: Request,
    file: Optional[UploadFile] = File(default=None),
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    _ensure_enabled()
    _ensure_db()
    raw = b""
    single_division = None
    content_type = (request.headers.get("content-type") or "").lower()
    if file is not None:
        raw = await file.read()
    elif "application/json" in content_type:
        payload = await request.json()
        raw = (
            payload.get("csv") or payload.get("csv_text") or payload.get("text") or ""
        ).encode("utf-8")
        single_division = payload.get("single_division")
    else:
        raw = await request.body()
    try:
        with transaction() as conn:
            actor = resolve_actor(
                conn, room_id, _token_from_request(authorization, x_draft_token)
            )
            if actor["role"] != "commissioner":
                raise DraftError(403, "Commissioner token required")
            room = engine.get_room(conn, room_id)
            athletes = parse_athlete_csv(
                raw, default_division=single_division or room.get("division")
            )
            result = engine.import_athletes(conn, room_id, athletes, "csv")
        await _broadcast_state(room_id, "import", result["state"])
        return result
    except Exception as exc:
        _handle(exc)


@router.post("/rooms/{room_id}/import-combine")
def import_combine(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        if actor["role"] != "commissioner":
            raise DraftError(403, "Commissioner token required")
        athletes = athletes_from_combine_snapshot(payload)
        return engine.import_athletes(
            conn,
            room_id,
            athletes,
            "combine",
            combine_event_id=payload.get("event_id"),
        )

    return _run(work)


@router.post("/rooms/{room_id}/safe-picks")
def set_safe_picks(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        if actor["role"] != "commissioner":
            raise DraftError(403, "Commissioner token required")
        return engine.set_safe_picks(conn, room_id, payload)

    return _run(work)


@router.post("/rooms/{room_id}/siblings/review")
def review_siblings(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        if actor["role"] != "commissioner":
            raise DraftError(403, "Commissioner token required")
        return engine.review_siblings(conn, room_id, payload)

    return _run(work)


@router.get("/rooms/{room_id}/setup-flags")
def setup_flags(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        resolve_actor(conn, room_id, _token_from_request(authorization, x_draft_token))
        return engine.setup_flags(conn, room_id)

    return _run(work)


@router.api_route("/rooms/{room_id}/queue", methods=["POST", "PUT"])
def set_queue(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        if payload.get("team_id") and actor["role"] == "commissioner":
            actor = {**actor, "team_id": payload["team_id"], "role": "coach"}
        athlete_ids = payload.get("athlete_ids") or payload.get("player_ids") or []
        return engine.set_queue(conn, room_id, actor, athlete_ids)

    return _run(work)


async def _mutate_and_broadcast(room_id: str, event_type: str, work):
    state = _run(work)
    await _broadcast_state(room_id, event_type, state)
    return state


@router.post("/rooms/{room_id}/start")
async def start_draft(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        return engine.start(conn, room_id, actor)

    return await _mutate_and_broadcast(room_id, "start", work)


@router.post("/rooms/{room_id}/picks")
async def make_pick(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        athlete_id = payload.get("athlete_id") or payload.get("player_id")
        if not athlete_id:
            raise DraftError(400, "athlete_id is required")
        return engine.pick(
            conn,
            room_id,
            actor,
            athlete_id,
            idempotency_key=payload.get("idempotency_key"),
        )

    return await _mutate_and_broadcast(room_id, "pick", work)


@router.post("/rooms/{room_id}/pause")
async def pause_draft(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        return engine.pause(conn, room_id, actor)

    return await _mutate_and_broadcast(room_id, "pause", work)


@router.post("/rooms/{room_id}/resume")
async def resume_draft(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        return engine.resume(conn, room_id, actor)

    return await _mutate_and_broadcast(room_id, "resume", work)


@router.post("/rooms/{room_id}/undo")
async def undo_pick(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        return engine.undo(conn, room_id, actor)

    return await _mutate_and_broadcast(room_id, "undo", work)


@router.post("/rooms/{room_id}/override")
async def override_pick(
    room_id: str,
    payload: dict,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        athlete_id = payload.get("athlete_id") or payload.get("player_id")
        overall_pick = payload.get("overall_pick")
        if not athlete_id:
            raise DraftError(400, "athlete_id is required")
        if not overall_pick:
            room = engine.get_room(conn, room_id)
            state = engine.canonical_state(conn, room_id)
            overall_pick = int(state["room"]["current_pick_index"]) + 1
            if room["status"] not in {"LIVE", "PAUSED"}:
                raise DraftError(409, "Draft is not LIVE")
        return engine.override(conn, room_id, actor, int(overall_pick), athlete_id)

    return await _mutate_and_broadcast(room_id, "override", work)


@router.post("/rooms/{room_id}/complete")
async def complete_draft(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
):
    def work(conn):
        actor = resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token)
        )
        return engine.complete(conn, room_id, actor)

    return await _mutate_and_broadcast(room_id, "COMPLETED", work)


@router.post("/rooms/{room_id}/tick")
async def tick_timer(room_id: str):
    """Evaluate the server pick timer. Safe to call from clients or tests."""

    def work(conn):
        engine._lock_room(conn, room_id)
        state = engine.maybe_auto_pick(conn, room_id)
        return state or engine.canonical_state(conn, room_id)

    state = _run(work)
    event = "pick" if state.get("picks") else "timer"
    await hub.broadcast(
        room_id,
        {
            "type": "timer",
            "room_id": room_id,
            "state": state,
        },
    )
    if event == "pick":
        await _broadcast_state(room_id, "pick", state)
    return state


@router.get("/rooms/{room_id}/export.csv")
def export_csv(
    room_id: str,
    authorization: Optional[str] = Header(default=None),
    x_draft_token: Optional[str] = Header(default=None, alias="X-Draft-Token"),
    token: Optional[str] = Query(default=None),
):
    def work(conn):
        resolve_actor(
            conn, room_id, _token_from_request(authorization, x_draft_token, token)
        )
        return engine.export_rows(conn, room_id)

    csv_text = _run(work)
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="draft-{room_id}.csv"'},
    )


@router.websocket("/ws/{room_id}")
async def draft_ws(websocket: WebSocket, room_id: str, token: Optional[str] = None):
    if not is_draft_module_enabled():
        await websocket.close(code=1013)
        return
    db_status = check_draft_database()
    if not db_status.get("reachable"):
        await websocket.close(code=1013)
        return

    query_token = token or websocket.query_params.get("token")
    header_token = extract_token(
        websocket.headers.get("authorization"),
        websocket.headers.get("x-draft-token"),
        query_token,
    )
    try:
        with transaction() as conn:
            resolve_actor(conn, room_id, header_token)
            engine._lock_room(conn, room_id)
            engine.maybe_auto_pick(conn, room_id)
            state = engine.canonical_state(conn, room_id)
    except DraftError as exc:
        await websocket.close(code=4403 if exc.status_code == 403 else 4404)
        return
    except Exception:
        await websocket.close(code=1013)
        return

    await hub.connect(room_id, websocket)
    try:
        await websocket.send_json({"type": "state", "room_id": room_id, "state": state})
        while True:
            try:
                message = await asyncio.wait_for(websocket.receive_json(), timeout=1)
            except asyncio.TimeoutError:
                with transaction() as conn:
                    engine._lock_room(conn, room_id)
                    expired = engine.maybe_auto_pick(conn, room_id)
                    current = expired or engine.canonical_state(conn, room_id)
                await websocket.send_json(
                    {"type": "timer", "room_id": room_id, "state": current}
                )
                if expired:
                    await hub.broadcast(
                        room_id,
                        {"type": "pick", "room_id": room_id, "state": current},
                    )
                continue
            if isinstance(message, dict) and message.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
            elif isinstance(message, dict) and message.get("type") in {
                "resync",
                "state",
            }:
                with transaction() as conn:
                    engine._lock_room(conn, room_id)
                    engine.maybe_auto_pick(conn, room_id)
                    current = engine.canonical_state(conn, room_id)
                await websocket.send_json(
                    {"type": "state", "room_id": room_id, "state": current}
                )
    except WebSocketDisconnect:
        pass
    finally:
        await hub.disconnect(room_id, websocket)
