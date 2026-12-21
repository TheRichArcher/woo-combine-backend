"""RFC-4180 roster export for Draft v2."""

from __future__ import annotations

import csv
import io

EXPORT_HEADERS = [
    "team_name",
    "draft_slot",
    "coach_name",
    "athlete_name",
    "division",
    "overall_pick",
    "round",
    "pick_kind",
    "rank_score",
    "sibling_group",
    "notes",
    "status",
    "source_id",
]


def render_roster_csv(rows: list[dict]) -> str:
    """Return RFC-4180 CSV with a header row and real newlines."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n", quoting=csv.QUOTE_MINIMAL)
    writer.writerow(EXPORT_HEADERS)
    for row in rows:
        writer.writerow(
            [
                row.get("team_name") or "",
                row.get("draft_slot") if row.get("draft_slot") is not None else "",
                row.get("coach_name") or "",
                row.get("athlete_name") or "",
                row.get("division") or "",
                row.get("overall_pick") if row.get("overall_pick") is not None else "",
                row.get("round") if row.get("round") is not None else "",
                row.get("pick_kind") or "",
                row.get("rank_score") if row.get("rank_score") is not None else "",
                row.get("sibling_group") or "",
                row.get("notes") or "",
                row.get("status") or "",
                row.get("source_id") or "",
            ]
        )
    return buffer.getvalue()
