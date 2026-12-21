"""Safe Pick, coach-kid, sibling, undo, and buddy lock matrix."""

from .conftest import add_team, auth, create_room


def _import(client, room, csv_text):
    response = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        content=csv_text.encode("utf-8"),
        headers={**auth(room["commissioner_token"]), "Content-Type": "text/csv"},
    )
    assert response.status_code == 200, response.text
    return response.json()


def _start(client, room):
    response = client.post(
        f"/api/draft-v2/rooms/{room['id']}/start",
        headers=auth(room["commissioner_token"]),
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_zero_safe_picks_allows_normal_draft(client):
    room = create_room(client)
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    _import(
        client,
        room,
        "player name,division,rank\nA One,U10,3\nB Two,U10,2\nC Three,U10,1\nD Four,U10,0\n",
    )
    state = _start(client, room)
    assert all(team["safe_pick_count"] == 0 for team in state["teams"])
    assert state["room"]["status"] == "LIVE"
    assert state["on_clock_team_id"]


def test_one_and_two_safe_picks_reserve_snake_slots(client):
    for count in (1, 2):
        room = create_room(client)
        hawks = add_team(client, room, "Hawks")
        add_team(client, room, "Owls")
        rows = ["player name,division,coach_kid_team"]
        for i in range(count):
            rows.append(f"Kid {count}-{i},U10,Hawks")
        for i in range(6):
            rows.append(f"Free {count}-{i},U10,")
        _import(client, room, "\n".join(rows) + "\n")
        state = client.get(
            f"/api/draft-v2/rooms/{room['id']}",
            headers=auth(room["commissioner_token"]),
        ).json()
        hawks_state = [t for t in state["teams"] if t["id"] == hawks["id"]][0]
        assert hawks_state["safe_pick_count"] == count
        started = _start(client, room)
        reserved = [
            p
            for p in started["picks"]
            if p["team_id"] == hawks["id"] and p["kind"] == "safe"
        ]
        assert len(reserved) == count
        assert started["on_clock_team_id"]


def test_linear_order_keeps_same_sequence_each_round(client):
    room = create_room(client, order_type="linear")
    hawks = add_team(client, room, "Hawks")
    owls = add_team(client, room, "Owls")
    _import(
        client,
        room,
        "player name,division\nA,U10\nB,U10\nC,U10\nD,U10\n",
    )
    client.post(
        f"/api/draft-v2/rooms/{room['id']}/order",
        json={"team_ids": [hawks["id"], owls["id"]], "order_type": "linear"},
        headers=auth(room["commissioner_token"]),
    )
    state = _start(client, room)
    assert state["on_clock_team_id"] == hawks["id"]
    first = [a for a in state["athletes"] if a["status"] == "AVAILABLE"][0]
    after = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": first["id"]},
        headers=auth(room["commissioner_token"]),
    ).json()
    assert after["on_clock_team_id"] == owls["id"]
    second = [a for a in after["athletes"] if a["status"] == "AVAILABLE"][0]
    after2 = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": second["id"]},
        headers=auth(room["commissioner_token"]),
    ).json()
    assert after2["on_clock_team_id"] == hawks["id"]


def test_safe_pick_counts_including_coach_kids(client):
    room = create_room(client)
    hawks = add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    _import(
        client,
        room,
        "player name,division,coach_kid_team,safe_pick\n"
        "Kid One,U10,Hawks,\n"
        "Safe Two,U10,Hawks,true\n"
        "Safe Three,U10,Hawks,true\n"
        "Other,U10,,\n"
        "Other2,U10,,\n"
        "Other3,U10,,\n",
    )
    state = client.get(
        f"/api/draft-v2/rooms/{room['id']}",
        headers=auth(room["commissioner_token"]),
    ).json()
    hawks_state = [t for t in state["teams"] if t["id"] == hawks["id"]][0]
    assert hawks_state["safe_pick_count"] == 3
    started = _start(client, room)
    hawks_picks = [p for p in started["picks"] if p["team_id"] == hawks["id"]]
    assert len(hawks_picks) == 3
    assert all(p["kind"] in {"safe", "linked"} for p in hawks_picks)


def test_fourth_safe_pick_rejected(client):
    room = create_room(client)
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    response = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        content=(
            "player name,division,coach_kid_team\n"
            "K1,U10,Hawks\nK2,U10,Hawks\nK3,U10,Hawks\nK4,U10,Hawks\n"
            "A,U10,\nB,U10,\n"
        ).encode("utf-8"),
        headers={
            **auth(room["commissioner_token"]),
            "Content-Type": "text/csv",
        },
    )
    assert response.status_code == 400
    assert "maximum is 3" in str(response.json()["detail"])


def test_siblings_consume_same_team_future_turns_across_snake(client):
    room = create_room(client, order_type="snake")
    hawks = add_team(client, room, "Hawks")
    owls = add_team(client, room, "Owls")
    _import(
        client,
        room,
        "player name,division,sibling_group,rank\n"
        "Sib A,U10,G1,9\n"
        "Sib B,U10,G1,8\n"
        "Other 1,U10,,7\n"
        "Other 2,U10,,6\n"
        "Other 3,U10,,5\n"
        "Other 4,U10,,4\n",
    )
    client.post(
        f"/api/draft-v2/rooms/{room['id']}/order",
        json={"team_ids": [hawks["id"], owls["id"]], "order_type": "snake"},
        headers=auth(room["commissioner_token"]),
    )
    state = _start(client, room)
    sib = [a for a in state["athletes"] if a["name"] == "Sib A"][0]
    pick = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": sib["id"]},
        headers=auth(room["commissioner_token"]),
    )
    assert pick.status_code == 200, pick.text
    after = pick.json()
    drafted = [a for a in after["athletes"] if a["sibling_group"] == "G1"]
    assert {a["drafted_team_id"] for a in drafted} == {hawks["id"]}
    sibling_picks = [
        p for p in after["picks"] if p["athlete_id"] in {a["id"] for a in drafted}
    ]
    assert {p["team_id"] for p in sibling_picks} == {hawks["id"]}
    assert any(p["kind"] == "linked" for p in sibling_picks)
    # Next live turn should belong to Owls, not consume Owls' slot for the sibling.
    assert after["on_clock_team_id"] == owls["id"]

    undone = client.post(
        f"/api/draft-v2/rooms/{room['id']}/undo",
        headers=auth(room["commissioner_token"]),
    )
    assert undone.status_code == 200, undone.text
    restored = undone.json()
    assert all(
        a["status"] == "AVAILABLE"
        for a in restored["athletes"]
        if a["sibling_group"] == "G1"
    )


def test_reviewed_separation_splits_sibling_unit(client):
    room = create_room(client)
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    _import(
        client,
        room,
        "player name,division,sibling_group\n"
        "Sib A,U10,G1\nSib B,U10,G1\nOther 1,U10,\nOther 2,U10,\n",
    )
    review = client.post(
        f"/api/draft-v2/rooms/{room['id']}/siblings/review",
        json={"sibling_group": "G1", "separated": True},
        headers=auth(room["commissioner_token"]),
    )
    assert review.status_code == 200, review.text
    state = _start(client, room)
    sib = [a for a in state["athletes"] if a["name"] == "Sib A"][0]
    pick = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": sib["id"]},
        headers=auth(room["commissioner_token"]),
    )
    after = pick.json()
    other = [a for a in after["athletes"] if a["name"] == "Sib B"][0]
    assert other["status"] == "AVAILABLE"


def test_buddy_conflicts_flagged_in_setup(client):
    room = create_room(client)
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    _import(
        client,
        room,
        "player name,division,buddy_request,coach_kid_team\n"
        "Kid Hawks,U10,,Hawks\n"
        "Kid Owls,U10,Kid Hawks,Owls\n"
        "Free,U10,Missing Kid,\n",
    )
    flags = client.get(
        f"/api/draft-v2/rooms/{room['id']}/setup-flags",
        headers=auth(room["commissioner_token"]),
    ).json()
    reasons = {item["reason"] for item in flags["buddy_conflicts"]}
    assert "buddy_locked_to_other_team" in reasons
    assert "unresolved_or_ambiguous_buddy" in reasons
