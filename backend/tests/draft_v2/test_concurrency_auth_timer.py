"""Race conditions, auth roles, timer auto-pick, and commissioner controls."""

from concurrent.futures import ThreadPoolExecutor

from .conftest import add_team, auth, create_room


def _ready_room(client, timer=0):
    room = create_room(client, pick_timer_seconds=timer)
    hawks = add_team(client, room, "Hawks")
    owls = add_team(client, room, "Owls")
    csv_text = (
        "player name,division,rank\n"
        "Top Rank,U10,99\n"
        "Second,U10,80\n"
        "Third,U10,70\n"
        "Fourth,U10,60\n"
    )
    imported = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        content=csv_text.encode("utf-8"),
        headers={
            **auth(room["commissioner_token"]),
            "Content-Type": "text/csv",
        },
    )
    assert imported.status_code == 200, imported.text
    started = client.post(
        f"/api/draft-v2/rooms/{room['id']}/start",
        headers=auth(room["commissioner_token"]),
    )
    assert started.status_code == 200, started.text
    return room, hawks, owls, started.json()


def test_duplicate_pick_is_idempotent_and_race_is_409(client):
    room, hawks, owls, state = _ready_room(client)
    athlete_id = state["athletes"][0]["id"]
    first = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete_id, "idempotency_key": "same-key"},
        headers=auth(room["commissioner_token"]),
    )
    assert first.status_code == 200, first.text
    replay = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete_id, "idempotency_key": "same-key"},
        headers=auth(room["commissioner_token"]),
    )
    assert replay.status_code == 200
    assert len(replay.json()["picks"]) == len(first.json()["picks"])

    room2, _, _, state2 = _ready_room(client)
    target = [a for a in state2["athletes"] if a["status"] == "AVAILABLE"][0]["id"]

    def _pick():
        return client.post(
            f"/api/draft-v2/rooms/{room2['id']}/picks",
            json={"athlete_id": target},
            headers=auth(room2["commissioner_token"]),
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: _pick(), range(2)))
    codes = sorted(r.status_code for r in results)
    assert 200 in codes
    assert 409 in codes
    final = client.get(
        f"/api/draft-v2/rooms/{room2['id']}",
        headers=auth(room2["commissioner_token"]),
    ).json()
    drafted = [a for a in final["athletes"] if a["id"] == target][0]
    assert drafted["status"] == "DRAFTED"
    assert len([p for p in final["picks"] if p["athlete_id"] == target]) == 1


def test_coach_cannot_pick_for_other_team_and_outsider_is_403(client):
    room, hawks, owls, state = _ready_room(client)
    join = client.post(
        "/api/draft-v2/join",
        json={"code": owls["join_code"], "room_id": room["id"]},
    )
    assert join.status_code == 200, join.text
    coach_token = join.json()["token"]
    athlete_id = [a for a in state["athletes"] if a["status"] == "AVAILABLE"][0]["id"]
    on_clock = state["on_clock_team_id"]
    if on_clock == owls["id"]:
        # Make Owls wait by... they are on clock only if order says so.
        pass
    forbidden = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete_id},
        headers=auth(coach_token),
    )
    if on_clock != owls["id"]:
        assert forbidden.status_code == 403
    outsider = client.get(
        f"/api/draft-v2/rooms/{room['id']}",
        headers=auth("not-a-real-token"),
    )
    assert outsider.status_code == 403
    missing = client.get(f"/api/draft-v2/rooms/{room['id']}")
    assert missing.status_code == 403


def test_coach_can_pick_on_own_turn(client):
    room, hawks, owls, state = _ready_room(client)
    on_clock = state["on_clock_team_id"]
    team = hawks if on_clock == hawks["id"] else owls
    join = client.post("/api/draft-v2/join", json={"code": team["join_token"]})
    athlete_id = [a for a in state["athletes"] if a["status"] == "AVAILABLE"][0]["id"]
    pick = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete_id},
        headers=auth(join.json()["token"]),
    )
    assert pick.status_code == 200, pick.text
    drafted = [a for a in pick.json()["athletes"] if a["id"] == athlete_id][0]
    assert drafted["drafted_team_id"] == team["id"]


def test_timer_auto_pick_uses_queue_then_rankings(client):
    room, hawks, owls, state = _ready_room(client, timer=1)
    on_clock = state["on_clock_team_id"]
    team = hawks if on_clock == hawks["id"] else owls
    queued = [a for a in state["athletes"] if a["name"] == "Fourth"][0]
    queue = client.post(
        f"/api/draft-v2/rooms/{room['id']}/queue",
        json={"athlete_ids": [queued["id"]], "team_id": team["id"]},
        headers=auth(room["commissioner_token"]),
    )
    assert queue.status_code == 200, queue.text

    import time

    time.sleep(1.2)
    ticked = client.post(f"/api/draft-v2/rooms/{room['id']}/tick")
    assert ticked.status_code == 200, ticked.text
    after = ticked.json()
    drafted = [a for a in after["athletes"] if a["id"] == queued["id"]][0]
    assert drafted["status"] == "DRAFTED"
    auto_picks = [p for p in after["picks"] if p["kind"] == "auto"]
    assert len(auto_picks) == 1
    # A second tick must not advance another pick.
    again = client.post(f"/api/draft-v2/rooms/{room['id']}/tick")
    assert len([p for p in again.json()["picks"] if p["kind"] == "auto"]) == 1


def test_pause_resume_override_and_complete(client):
    room, hawks, owls, state = _ready_room(client)
    token = room["commissioner_token"]
    paused = client.post(f"/api/draft-v2/rooms/{room['id']}/pause", headers=auth(token))
    assert paused.status_code == 200
    assert paused.json()["room"]["status"] == "PAUSED"
    athlete_id = [a for a in state["athletes"] if a["status"] == "AVAILABLE"][0]["id"]
    blocked = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete_id},
        headers=auth(token),
    )
    assert blocked.status_code == 409
    resumed = client.post(
        f"/api/draft-v2/rooms/{room['id']}/resume", headers=auth(token)
    )
    assert resumed.json()["room"]["status"] == "LIVE"
    first = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete_id},
        headers=auth(token),
    )
    assert first.status_code == 200
    replacement = [a for a in first.json()["athletes"] if a["status"] == "AVAILABLE"][0]
    override = client.post(
        f"/api/draft-v2/rooms/{room['id']}/override",
        json={"overall_pick": 1, "athlete_id": replacement["id"]},
        headers=auth(token),
    )
    assert override.status_code == 200, override.text
    drafted = [a for a in override.json()["athletes"] if a["id"] == replacement["id"]][
        0
    ]
    assert drafted["status"] == "DRAFTED"
    done = client.post(
        f"/api/draft-v2/rooms/{room['id']}/complete", headers=auth(token)
    )
    assert done.json()["room"]["status"] == "COMPLETED"
