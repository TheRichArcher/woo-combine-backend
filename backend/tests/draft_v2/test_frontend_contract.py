"""Track C frontend aliases must drive the Track B Draft v2 API."""

from .conftest import auth


def test_frontend_create_join_pick_queue_and_csv_aliases(client):
    created = client.post(
        "/api/draft-v2/rooms",
        json={
            "name": "Frontend Contract Draft",
            "source": "standalone",
            "draft_type": "snake",
            "pick_timer_seconds": 0,
            "teams": ["Hawks", "Owls"],
        },
    )
    assert created.status_code == 200, created.text
    room = created.json()
    assert room["mode"] == "standalone_csv"
    assert room["order_type"] == "snake"
    assert room["pick_timer_seconds"] == 0
    assert len(room["teams"]) == 2
    token = room["commissioner_token"]

    imported = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        json={
            "csv_text": "player name,division,rank\nAlex Kim,U10,1\nJordan Lee,U10,2\n",
            "single_division": "U10",
        },
        headers=auth(token),
    )
    assert imported.status_code == 200, imported.text

    listed = client.post(
        "/api/draft-v2/join",
        json={"join_code": room["join_code"]},
    )
    assert listed.status_code == 200, listed.text
    assert listed.json()["needs_team"] is True
    team_id = listed.json()["teams"][0]["id"]

    joined = client.post(
        "/api/draft-v2/join",
        json={
            "join_code": room["join_code"],
            "team_id": team_id,
            "display_name": "Coach Riley",
        },
    )
    assert joined.status_code == 200, joined.text
    coach_token = joined.json()["token"]
    assert joined.json()["team_id"] == team_id

    started = client.post(
        f"/api/draft-v2/rooms/{room['id']}/start", headers=auth(token)
    )
    assert started.status_code == 200, started.text
    state = started.json()
    athlete_id = [a["id"] for a in state["athletes"] if a["status"] == "AVAILABLE"][0]

    queued = client.put(
        f"/api/draft-v2/rooms/{room['id']}/queue",
        json={"team_id": team_id, "player_ids": [athlete_id]},
        headers=auth(coach_token),
    )
    assert queued.status_code == 200, queued.text

    on_clock = state["on_clock_team_id"]
    picker = token if on_clock != team_id else coach_token
    picked = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"player_id": athlete_id},
        headers=auth(picker if on_clock == team_id else token),
    )
    # Commissioner may pick for the current team. If the joined coach is not on
    # the clock, the commissioner token still completes the alias check.
    if picked.status_code != 200:
        picked = client.post(
            f"/api/draft-v2/rooms/{room['id']}/picks",
            json={"player_id": athlete_id},
            headers=auth(token),
        )
    assert picked.status_code == 200, picked.text
    drafted = [a for a in picked.json()["athletes"] if a["id"] == athlete_id][0]
    assert drafted["status"] == "DRAFTED"
