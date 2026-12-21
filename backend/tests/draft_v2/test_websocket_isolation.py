"""WebSocket sync, Firestore isolation, kill switch, and Postgres-down safety."""

from .conftest import add_team, auth, create_room

COMBINE_CORE_PATHS = ("/health", "/api/health", "/api", "/api/meta")


def _live_room(client):
    room = create_room(client)
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        content=b"player name,division\nA,U10\nB,U10\nC,U10\nD,U10\n",
        headers={
            **auth(room["commissioner_token"]),
            "Content-Type": "text/csv",
        },
    )
    started = client.post(
        f"/api/draft-v2/rooms/{room['id']}/start",
        headers=auth(room["commissioner_token"]),
    )
    return room, started.json()


def test_websocket_broadcast_and_reconnect_state(client):
    room, state = _live_room(client)
    token = room["commissioner_token"]
    athlete_id = [a for a in state["athletes"] if a["status"] == "AVAILABLE"][0]["id"]

    with client.websocket_connect(f"/api/draft-v2/ws/{room['id']}?token={token}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "state"
        assert hello["state"]["room"]["id"] == room["id"]
        ws.send_json({"type": "ping"})
        pong = ws.receive_json()
        assert pong["type"] == "pong"

    with client.websocket_connect(f"/api/draft-v2/ws/{room['id']}?token={token}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "state"
        pick = client.post(
            f"/api/draft-v2/rooms/{room['id']}/picks",
            json={"athlete_id": athlete_id},
            headers=auth(token),
        )
        assert pick.status_code == 200, pick.text
        event = None
        for _ in range(5):
            message = ws.receive_json()
            if message.get("type") == "pick":
                event = message
                break
        assert event is not None
        assert any(p["athlete_id"] == athlete_id for p in event["state"]["picks"])
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"

    with client.websocket_connect(f"/api/draft-v2/ws/{room['id']}?token={token}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "state"
        assert any(p["athlete_id"] == athlete_id for p in hello["state"]["picks"])
        assert hello["state"]["room"]["current_pick_index"] >= 1
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"


def test_live_draft_makes_zero_firestore_reads(client, monkeypatch):
    calls = {"count": 0}

    def boom(*_args, **_kwargs):
        calls["count"] += 1
        raise AssertionError("Firestore must not be used during live draft")

    monkeypatch.setattr(
        "backend.firestore_client.get_firestore_client", boom, raising=False
    )
    monkeypatch.setattr("backend.main.get_firestore_lazy", boom, raising=False)

    room, state = _live_room(client)
    token = room["commissioner_token"]
    athlete_id = [a for a in state["athletes"] if a["status"] == "AVAILABLE"][0]["id"]
    pick = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete_id},
        headers=auth(token),
    )
    assert pick.status_code == 200, pick.text
    client.get(f"/api/draft-v2/rooms/{room['id']}", headers=auth(token))
    client.post(f"/api/draft-v2/rooms/{room['id']}/tick")
    client.get(f"/api/draft-v2/rooms/{room['id']}/export.csv", headers=auth(token))
    assert calls["count"] == 0


def test_kill_switch_returns_503_for_new_routes(client, app_client, monkeypatch):
    monkeypatch.setenv("DRAFT_MODULE_ENABLED", "false")
    response = client.post("/api/draft-v2/rooms", json={"name": "Nope"})
    assert response.status_code == 503
    assert response.json()["detail"] == "Draft module is disabled"
    for path in COMBINE_CORE_PATHS:
        assert app_client.get(path).status_code == 200


def test_postgres_down_keeps_combine_core_up(client, app_client, monkeypatch):
    monkeypatch.setenv("DRAFT_MODULE_ENABLED", "true")
    monkeypatch.setenv(
        "DRAFT_DATABASE_URL", "postgresql://woo:woo@127.0.0.1:1/woo_draft"
    )
    draft = client.post("/api/draft-v2/rooms", json={"name": "Down"})
    assert draft.status_code == 503
    for path in COMBINE_CORE_PATHS:
        response = app_client.get(path)
        assert response.status_code == 200, path
