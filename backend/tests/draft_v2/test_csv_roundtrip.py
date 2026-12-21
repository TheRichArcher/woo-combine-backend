"""Standalone CSV import -> draft -> CSV export round trip."""

import csv
import io

from .conftest import add_team, auth, create_room

CSV_TEXT = """player name,division,rank,sibling_group,coach_kid_team,buddy_request,notes
"O'Neil, Patrick",U10,91,,,,"quoted, comma"
José Álvarez,U10,88,,,,
Sam Lee,U10,80,LEE,,Alex Kim,
Alex Kim,U10,79,,,Sam Lee,
Riley Chen,U10,70,,,,
"""


def test_standalone_csv_draft_export_round_trip(client):
    room = create_room(client)
    token = room["commissioner_token"]
    team_a = add_team(client, room, "Hawks")
    team_b = add_team(client, room, "Owls")

    imported = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        content=CSV_TEXT.encode("utf-8"),
        headers={**auth(token), "Content-Type": "text/csv"},
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["imported"] == 5

    started = client.post(
        f"/api/draft-v2/rooms/{room['id']}/start", headers=auth(token)
    )
    assert started.status_code == 200, started.text
    state = started.json()
    assert state["room"]["status"] == "LIVE"

    athletes = {a["name"]: a for a in state["athletes"]}
    first = athletes["José Álvarez"]
    pick = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": first["id"], "idempotency_key": "p1"},
        headers=auth(token),
    )
    assert pick.status_code == 200, pick.text

    export = client.get(
        f"/api/draft-v2/rooms/{room['id']}/export.csv", headers=auth(token)
    )
    assert export.status_code == 200, export.text
    body = export.content.decode("utf-8")
    assert "\\n" not in body
    assert "\n" in body
    rows = list(csv.reader(io.StringIO(body)))
    assert rows[0][0] == "team_name"
    names = {row[3] for row in rows[1:]}
    assert "O'Neil, Patrick" in names
    assert "José Álvarez" in names
    drafted = [row for row in rows[1:] if row[3] == "José Álvarez"][0]
    assert drafted[0] in {team_a["name"], team_b["name"]}
    assert drafted[11] == "DRAFTED"


def test_csv_rejects_duplicates_without_partial_write(client):
    room = create_room(client)
    token = room["commissioner_token"]
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    bad = "player name,division\nPat Lee,U10\nPat Lee,U10\n"
    response = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        content=bad.encode("utf-8"),
        headers={**auth(token), "Content-Type": "text/csv"},
    )
    assert response.status_code == 400
    state = client.get(f"/api/draft-v2/rooms/{room['id']}", headers=auth(token)).json()
    assert state["athletes"] == []


def test_csv_accepts_utf8_bom_and_sportsconnect_names(client):
    room = create_room(client)
    token = room["commissioner_token"]
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    csv_bytes = "\ufeffFirst Name,Last Name,Division\nAva,Ng,U10\n".encode("utf-8")
    response = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-csv",
        content=csv_bytes,
        headers={**auth(token), "Content-Type": "text/csv"},
    )
    assert response.status_code == 200, response.text
    state = client.get(f"/api/draft-v2/rooms/{room['id']}", headers=auth(token)).json()
    assert state["athletes"][0]["name"] == "Ava Ng"
