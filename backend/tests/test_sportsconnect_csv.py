from backend.utils.importers import DataImporter
from backend.utils.sportsconnect_csv import (
    SportsConnectCsvError,
    is_sportsconnect_csv,
    parse_registration_csv,
    parse_sportsconnect_import,
    to_import_rows,
)

HEADER = (
    "Player First Name,Player Last Name,Division Name,Players Recent Team,"
    "Please rate the athletic ability of your child (5 being the strongest),"
    "How many seasons has the participant played flag football?,User Email"
)


def test_quoted_commas_and_contact_data_discarded():
    rows = parse_registration_csv(
        HEADER + '\r\nTest,Player,10U,"Blue, Team",4,Two seasons,private@example.com'
    )
    assert rows[0]["registration_previous_team"] == "Blue, Team"
    assert rows[0]["parent_reported_experience"] == "Two seasons"
    assert "private@example.com" not in str(rows[0])


def test_bom_apostrophes_and_accents():
    csv = (
        "\ufeffPlayer First Name,Player Last Name,Division Name,Participant ID\n"
        "Sean,O'Brien,10U,sc-1\n"
        "Jose,Garcia,10U,sc-2\n"
    )
    rows = parse_registration_csv(csv)
    assert rows[0]["last_name"] == "O'Brien"
    accented = parse_registration_csv(
        "\ufeffPlayer First Name,Player Last Name,Division Name,Participant ID\n"
        "Jose,Garcia,10U,sc-3\n".replace("Jose", "Jos\u00e9").replace(
            "Garcia", "Garc\u00eda"
        )
    )
    assert accented[0]["name"] == "Jos\u00e9 Garc\u00eda"


def test_duplicate_source_ids_reject_with_no_partial_rows():
    text = (
        "Player First Name,Player Last Name,Division Name,Participant ID\n"
        "Ann,Lee,10U,dup-1\n"
        "Bo,Lee,10U,dup-1\n"
    )
    valid, errors = parse_sportsconnect_import(text)
    assert valid == []
    assert errors
    assert "Duplicate source ID" in errors[0]["message"]
    parsed = parse_registration_csv(text)
    try:
        to_import_rows(parsed)
        raise AssertionError("expected duplicate source IDs to fail")
    except SportsConnectCsvError as exc:
        assert "Duplicate source ID" in str(exc)


def test_detects_sportsconnect_headers():
    assert is_sportsconnect_csv(
        "Player First Name,Player Last Name,Division Name\nA,B,10U\n"
    )
    assert not is_sportsconnect_csv("first_name,last_name\nA,B\n")


def test_data_importer_uses_sportsconnect_parser_and_rejects_duplicates():
    csv = (
        "Player First Name,Player Last Name,Division Name,Participant ID\n"
        "Ann,Lee,10U,dup-1\n"
        "Bo,Lee,10U,ok-2\n"
    ).encode("utf-8")
    parsed = DataImporter.parse_csv(csv)
    assert parsed.errors == []
    assert len(parsed.valid_rows) == 2
    assert parsed.valid_rows[0]["data"]["first_name"] == "Ann"
    assert parsed.valid_rows[0]["data"]["external_id"] == "dup-1"

    duplicate = (
        "Player First Name,Player Last Name,Division Name,Participant ID\n"
        "Ann,Lee,10U,dup-1\n"
        "Bo,Lee,10U,dup-1\n"
    ).encode("utf-8")
    rejected = DataImporter.parse_csv(duplicate)
    assert rejected.valid_rows == []
    assert rejected.errors
    assert "Duplicate source ID" in rejected.errors[0]["message"]


def test_upload_rejects_duplicate_source_ids_with_no_writes(
    app_client, fake_db, organizer_headers
):
    fake_db.collection("leagues").document("league-1").set({"name": "L"})
    fake_db.collection("events").document("event-1").set(
        {"name": "E", "league_id": "league-1", "drillTemplate": "football"}
    )
    response = app_client.post(
        "/api/players/upload",
        json={
            "event_id": "event-1",
            "mode": "create_or_update",
            "players": [
                {
                    "first_name": "Ann",
                    "last_name": "Lee",
                    "external_id": "dup-1",
                },
                {
                    "first_name": "Bo",
                    "last_name": "Lee",
                    "external_id": "dup-1",
                },
            ],
        },
        headers=organizer_headers,
    )
    assert response.status_code == 400, response.text
    assert "Duplicate source ID" in response.text
    players = list(
        fake_db.collection("events").document("event-1").collection("players").stream()
    )
    assert players == []


def test_unclosed_quote_and_missing_headers():
    try:
        parse_registration_csv(HEADER + '\n"unfinished')
        raise AssertionError("expected unclosed quote failure")
    except SportsConnectCsvError as exc:
        assert "unclosed" in str(exc)
    try:
        parse_registration_csv("Name\nTest")
        raise AssertionError("expected missing header failure")
    except SportsConnectCsvError as exc:
        assert "Missing" in str(exc)
