"""Combine snapshot handoff -> draft -> CSV export."""

import csv
import io

from .conftest import add_team, auth, create_room


def test_combine_handoff_draft_export(client):
    room = create_room(client, mode="combine_linked")
    token = room["commissioner_token"]
    add_team(client, room, "Hawks")
    add_team(client, room, "Owls")
    snapshot = {
        "event_id": "evt-1",
        "locked": True,
        "division": "U10",
        "athletes": [
            {"id": "p1", "name": "Jordan Hale", "rank_score": 95},
            {"id": "p2", "name": "Casey Brooks", "composite_score": 90},
            {"id": "p3", "name": "Morgan Ellis", "rank_score": 80},
            {"id": "p4", "name": "Quinn Adler", "rank_score": 70},
        ],
    }
    imported = client.post(
        f"/api/draft-v2/rooms/{room['id']}/import-combine",
        json=snapshot,
        headers=auth(token),
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["imported"] == 4

    started = client.post(
        f"/api/draft-v2/rooms/{room['id']}/start", headers=auth(token)
    )
    assert started.status_code == 200, started.text
    athlete = started.json()["athletes"][0]
    pick = client.post(
        f"/api/draft-v2/rooms/{room['id']}/picks",
        json={"athlete_id": athlete["id"]},
        headers=auth(token),
    )
    assert pick.status_code == 200, pick.text

    export = client.get(
        f"/api/draft-v2/rooms/{room['id']}/export.csv", headers=auth(token)
    )
    rows = list(csv.reader(io.StringIO(export.content.decode("utf-8"))))
    assert len(rows) == 5
    drafted = [row for row in rows[1:] if row[11] == "DRAFTED"]
    assert len(drafted) == 1
    assert drafted[0][0] in {"Hawks", "Owls"}
