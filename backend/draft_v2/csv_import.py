"""Standalone CSV ingest for Draft v2. Parses fully before any write."""

from __future__ import annotations

import csv
import io
import re
from typing import Iterable, Optional

from .errors import DraftError

NAME_KEYS = {
    "player name",
    "player_name",
    "playername",
    "name",
    "athlete name",
    "athlete_name",
}
FIRST_KEYS = {"first name", "first_name", "firstname", "player first name"}
LAST_KEYS = {"last name", "last_name", "lastname", "player last name"}
DIVISION_KEYS = {"division", "age group", "age_group", "agegroup", "div"}
RANK_KEYS = {
    "rank",
    "score",
    "rank_score",
    "rank score",
    "composite",
    "composite_score",
}
SIBLING_KEYS = {"sibling_group", "sibling group", "siblings", "siblinggroup"}
COACH_KID_KEYS = {
    "coach_kid_team",
    "coach kid team",
    "coach_kid",
    "coach kid",
    "coachkidteam",
}
BUDDY_KEYS = {"buddy_request", "buddy request", "buddy", "buddyrequest"}
NOTES_KEYS = {"notes", "note", "comments"}
SOURCE_KEYS = {"source_id", "source id", "player id", "player_id", "id", "playerid"}
SAFE_KEYS = {"safe_pick", "safe pick", "safepick"}


def _norm_header(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").replace("\ufeff", "").strip().lower())


def _pick(row: dict, keys: set[str]) -> str:
    for key, value in row.items():
        if _norm_header(key) in keys:
            return (value or "").strip()
    return ""


def _decode_csv_bytes(raw: bytes) -> str:
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise DraftError(400, f"CSV must be UTF-8: {exc}") from exc


def parse_athlete_csv(
    raw: bytes | str, default_division: Optional[str] = None
) -> list[dict]:
    """Parse plain or SportsConnect CSV into athlete dicts.

    Raises DraftError on validation problems. Never writes.
    """
    text = _decode_csv_bytes(raw) if isinstance(raw, (bytes, bytearray)) else str(raw)
    if text.startswith("\ufeff"):
        text = text[1:]
    if not text.strip():
        raise DraftError(400, "CSV is empty")

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise DraftError(400, "CSV is missing a header row")

    headers = [_norm_header(h) for h in reader.fieldnames if h]
    has_name = any(h in NAME_KEYS for h in headers) or (
        any(h in FIRST_KEYS for h in headers) and any(h in LAST_KEYS for h in headers)
    )
    if not has_name:
        raise DraftError(
            400,
            "CSV requires a player name column (or first name + last name)",
        )

    has_division = any(h in DIVISION_KEYS for h in headers)
    if not has_division and not (default_division or "").strip():
        raise DraftError(
            400,
            "CSV requires a division column or a single-division room upload",
        )

    athletes: list[dict] = []
    seen_source: set[str] = set()
    seen_identity: set[tuple[str, str]] = set()
    errors: list[str] = []

    for index, raw_row in enumerate(reader, start=2):
        row = {k: (v if v is not None else "") for k, v in raw_row.items() if k}
        name = _pick(row, NAME_KEYS)
        if not name:
            first = _pick(row, FIRST_KEYS)
            last = _pick(row, LAST_KEYS)
            name = f"{first} {last}".strip()
        if not name:
            errors.append(f"Row {index}: missing player name")
            continue

        division = _pick(row, DIVISION_KEYS) or (default_division or "").strip()
        if not division:
            errors.append(f"Row {index}: missing division")
            continue

        source_id = _pick(row, SOURCE_KEYS) or None
        rank_raw = _pick(row, RANK_KEYS)
        rank_score = None
        if rank_raw:
            try:
                rank_score = float(rank_raw)
            except ValueError:
                errors.append(f"Row {index}: invalid rank/score '{rank_raw}'")
                continue

        identity = (name.casefold(), division.casefold())
        if identity in seen_identity:
            errors.append(
                f"Row {index}: duplicate athlete '{name}' in division '{division}'"
            )
            continue
        seen_identity.add(identity)

        if source_id:
            if source_id in seen_source:
                errors.append(f"Row {index}: duplicate source id '{source_id}'")
                continue
            seen_source.add(source_id)

        safe_raw = _pick(row, SAFE_KEYS).lower()
        athletes.append(
            {
                "name": name,
                "division": division,
                "rank_score": rank_score,
                "sibling_group": _pick(row, SIBLING_KEYS) or None,
                "coach_kid_team": _pick(row, COACH_KID_KEYS) or None,
                "buddy_request": _pick(row, BUDDY_KEYS) or None,
                "notes": _pick(row, NOTES_KEYS) or None,
                "source_id": source_id,
                "is_safe_pick": safe_raw in {"1", "true", "yes", "y"},
            }
        )

    if errors:
        raise DraftError(400, {"message": "CSV import rejected", "errors": errors})
    if not athletes:
        raise DraftError(400, "CSV contains no athlete rows")
    return athletes


def athletes_from_combine_snapshot(payload: dict) -> list[dict]:
    """Normalize a locked combine ranking snapshot into athlete dicts."""
    if not isinstance(payload, dict):
        raise DraftError(400, "Combine snapshot must be a JSON object")
    if payload.get("locked") is False:
        raise DraftError(400, "Combine snapshot is not locked")
    rows: Iterable = payload.get("athletes") or payload.get("players") or []
    if not isinstance(rows, list) or not rows:
        raise DraftError(400, "Combine snapshot contains no athletes")

    athletes: list[dict] = []
    seen_source: set[str] = set()
    seen_identity: set[tuple[str, str]] = set()
    errors: list[str] = []
    default_division = (payload.get("division") or "").strip() or None

    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            errors.append(f"Athlete {index}: expected object")
            continue
        name = (
            str(row.get("name") or row.get("player_name") or "").strip()
            or f"{row.get('first_name') or row.get('firstName') or ''} "
            f"{row.get('last_name') or row.get('lastName') or ''}".strip()
        )
        if not name:
            errors.append(f"Athlete {index}: missing name")
            continue
        division = str(
            row.get("division") or row.get("age_group") or default_division or ""
        ).strip()
        if not division:
            errors.append(f"Athlete {index}: missing division")
            continue
        source_id = str(row.get("source_id") or row.get("id") or "").strip() or None
        rank = row.get("rank_score", row.get("composite_score", row.get("score")))
        rank_score = None
        if rank is not None and rank != "":
            try:
                rank_score = float(rank)
            except (TypeError, ValueError):
                errors.append(f"Athlete {index}: invalid rank_score")
                continue
        identity = (name.casefold(), division.casefold())
        if identity in seen_identity:
            errors.append(f"Athlete {index}: duplicate athlete '{name}'")
            continue
        seen_identity.add(identity)
        if source_id:
            if source_id in seen_source:
                errors.append(f"Athlete {index}: duplicate source id '{source_id}'")
                continue
            seen_source.add(source_id)
        athletes.append(
            {
                "name": name,
                "division": division,
                "rank_score": rank_score,
                "sibling_group": (
                    row.get("sibling_group") or row.get("siblingGroupId") or None
                ),
                "coach_kid_team": (
                    row.get("coach_kid_team")
                    or row.get("coachKidTeam")
                    or row.get("coach_kid_team_id")
                    or None
                ),
                "buddy_request": row.get("buddy_request") or row.get("buddyRequest"),
                "notes": row.get("notes"),
                "source_id": source_id,
                "is_safe_pick": bool(row.get("is_safe_pick") or row.get("safe_pick")),
            }
        )

    if errors:
        raise DraftError(400, {"message": "Combine import rejected", "errors": errors})
    return athletes
