"""SportsConnect participant CSV parser for Combine Core roster import."""

from __future__ import annotations

from typing import Any, Dict, List, Tuple

REQUIRED_HEADERS = ("Player First Name", "Player Last Name", "Division Name")


class SportsConnectCsvError(ValueError):
    """Raised when a SportsConnect CSV cannot be imported."""


def is_sportsconnect_csv(text: str) -> bool:
    first_line = (text or "").lstrip("\ufeff").splitlines()[:1]
    if not first_line:
        return False
    header = first_line[0]
    return all(required in header for required in REQUIRED_HEADERS)


def parse_registration_csv(text: str) -> List[Dict[str, Any]]:
    rows: List[List[str]] = []
    row: List[str] = []
    value = ""
    quoted = False
    text = (text or "").lstrip("\ufeff")

    i = 0
    while i < len(text):
        c = text[i]
        if c == '"':
            if quoted and i + 1 < len(text) and text[i + 1] == '"':
                value += '"'
                i += 1
            elif quoted or value == "":
                quoted = not quoted
            else:
                raise SportsConnectCsvError("Invalid CSV quoting.")
        elif not quoted and c in {",", "\n", "\r"}:
            row.append(value)
            value = ""
            if c != ",":
                if any(v.strip() for v in row):
                    rows.append(row)
                row = []
                if c == "\r" and i + 1 < len(text) and text[i + 1] == "\n":
                    i += 1
        else:
            value += c
        i += 1

    if quoted:
        raise SportsConnectCsvError("CSV has an unclosed quoted field.")
    row.append(value)
    if any(v.strip() for v in row):
        rows.append(row)

    headers = rows.pop(0) if rows else []
    if len(set(headers)) != len(headers):
        raise SportsConnectCsvError("Duplicate column headers; review the export.")
    for required in REQUIRED_HEADERS:
        if required not in headers:
            raise SportsConnectCsvError(
                f"Missing {required}. Use a SportsConnect participant or enrollment export."
            )

    parsed: List[Dict[str, Any]] = []
    for index, values in enumerate(rows):
        if len(values) != len(headers):
            raise SportsConnectCsvError(
                f"Row {index + 2} has a different column count."
            )
        record = dict(zip(headers, values))
        first_name = record["Player First Name"].strip()
        last_name = record["Player Last Name"].strip()
        division = record["Division Name"].strip()
        if not first_name or not last_name or not division:
            raise SportsConnectCsvError(
                f"Row {index + 2} needs player name and division."
            )
        source_id = (
            record.get("Participant ID") or record.get("Player ID") or ""
        ).strip() or None
        parsed.append(
            {
                "name": f"{first_name} {last_name}".strip(),
                "first_name": first_name,
                "last_name": last_name,
                "registration_division": record["Division Name"],
                "registration_program": record.get("Program Name") or None,
                "registration_source_id": source_id,
                "parent_reported_ability": record.get(
                    "Please rate the athletic ability of your child (5 being the strongest)"
                )
                or None,
                "registration_previous_team": record.get("Players Recent Team") or None,
                "parent_reported_experience": record.get(
                    "How many seasons has the participant played flag football?"
                )
                or None,
                "registration_source": "SportsConnect",
            }
        )
    return parsed


def reject_duplicate_source_ids(rows: List[Dict[str, Any]]) -> None:
    seen = set()
    for index, row in enumerate(rows, start=1):
        source_id = (row.get("registration_source_id") or "").strip()
        if not source_id:
            continue
        if source_id in seen:
            raise SportsConnectCsvError(
                f"Duplicate source ID {source_id} on row {index}. Nothing was imported."
            )
        seen.add(source_id)


def to_import_rows(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    reject_duplicate_source_ids(rows)
    converted = []
    for index, row in enumerate(rows, start=1):
        data = {
            "first_name": row["first_name"],
            "last_name": row["last_name"],
            "age_group": row["registration_division"],
            "external_id": row.get("registration_source_id"),
            "registration_source_id": row.get("registration_source_id"),
            "registration_source": "SportsConnect",
        }
        converted.append(
            {
                "row_id": index,
                "data": data,
                "errors": [],
                "original": row["name"],
            }
        )
    return converted


def parse_sportsconnect_import(
    text: str,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Return (valid_rows, errors). Duplicate source IDs yield no valid rows."""
    try:
        parsed = parse_registration_csv(text)
        valid_rows = to_import_rows(parsed)
        return valid_rows, []
    except SportsConnectCsvError as exc:
        return [], [{"row": 0, "message": str(exc)}]
