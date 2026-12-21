from types import SimpleNamespace


def _seed_event_and_player(
    fake_db, event_id="event-1", league_id="league-1", player_id="p1"
):
    fake_db.collection("leagues").document(league_id).set({"name": "L"})
    fake_db.collection("events").document(event_id).set(
        {"name": "E", "league_id": league_id}
    )
    fake_db.collection("events").document(event_id).collection("players").document(
        player_id
    ).set({"name": "Player", "scores": {}})


def _patch_schema(monkeypatch):
    import backend.routes.drills as drills_routes

    monkeypatch.setattr(
        drills_routes,
        "get_event_schema",
        lambda event_id: SimpleNamespace(
            id=event_id,
            name="E",
            sport="football",
            drills=[SimpleNamespace(key="40yd", unit="s", min_value=0, max_value=20)],
            presets=[],
        ),
    )


def _list_results(fake_db):
    return list(
        fake_db.collection("events")
        .document("event-1")
        .collection("players")
        .document("p1")
        .collection("drill_results")
        .stream()
    )


def test_retry_with_same_idempotency_key_does_not_duplicate(
    app_client, fake_db, monkeypatch, coach_headers
):
    _seed_event_and_player(fake_db)
    _patch_schema(monkeypatch)

    payload = {
        "player_id": "p1",
        "type": "40yd",
        "value": 5.2,
        "event_id": "event-1",
        "idempotency_key": "score:event-1:p1:40yd:5.2:t1:n1",
    }
    first = app_client.post("/api/drill-results/", json=payload, headers=coach_headers)
    assert first.status_code == 200, first.text
    second = app_client.post("/api/drill-results/", json=payload, headers=coach_headers)
    assert second.status_code == 200, second.text
    assert first.json()["id"] == second.json()["id"]
    assert second.json().get("idempotent_replay") is True
    assert len(_list_results(fake_db)) == 1


def test_same_key_with_different_value_is_conflict(
    app_client, fake_db, monkeypatch, coach_headers
):
    _seed_event_and_player(fake_db)
    _patch_schema(monkeypatch)
    key = "score:event-1:p1:40yd:5.2:t1:n1"
    first = app_client.post(
        "/api/drill-results/",
        json={
            "player_id": "p1",
            "type": "40yd",
            "value": 5.2,
            "event_id": "event-1",
            "idempotency_key": key,
        },
        headers=coach_headers,
    )
    assert first.status_code == 200, first.text
    conflict = app_client.post(
        "/api/drill-results/",
        json={
            "player_id": "p1",
            "type": "40yd",
            "value": 5.8,
            "event_id": "event-1",
            "idempotency_key": key,
        },
        headers=coach_headers,
    )
    assert conflict.status_code == 409
    assert len(_list_results(fake_db)) == 1


def test_invalid_idempotency_key_rejected(
    app_client, fake_db, monkeypatch, coach_headers
):
    _seed_event_and_player(fake_db)
    _patch_schema(monkeypatch)
    response = app_client.post(
        "/api/drill-results/",
        json={
            "player_id": "p1",
            "type": "40yd",
            "value": 5.2,
            "event_id": "event-1",
            "idempotency_key": "bad key with spaces",
        },
        headers=coach_headers,
    )
    assert response.status_code == 400
    assert len(_list_results(fake_db)) == 0


def test_requests_without_key_still_create_results(
    app_client, fake_db, monkeypatch, coach_headers
):
    _seed_event_and_player(fake_db)
    _patch_schema(monkeypatch)
    payload = {"player_id": "p1", "type": "40yd", "value": 5.2, "event_id": "event-1"}
    first = app_client.post("/api/drill-results/", json=payload, headers=coach_headers)
    second = app_client.post("/api/drill-results/", json=payload, headers=coach_headers)
    assert first.status_code == 200
    assert second.status_code == 200
    assert first.json()["id"]
    assert second.json()["id"]
    assert first.json().get("idempotent_replay") is not True
    assert second.json().get("idempotent_replay") is not True
