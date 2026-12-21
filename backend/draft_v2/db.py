"""Draft v2 Postgres helpers.

Combine Core never imports this module. Connection failures stay inside Draft v2.
"""

from __future__ import annotations

import socket
from typing import Optional
from urllib.parse import urlparse

from .config import get_draft_database_url


def check_draft_database(timeout_seconds: float = 1.5) -> dict:
    """Probe the Draft database without raising into Combine Core.

    Returns a status dict. Callers decide the HTTP status.
    """
    url = get_draft_database_url()
    if not url:
        return {
            "configured": False,
            "reachable": False,
            "detail": "DRAFT_DATABASE_URL is not set",
        }

    parsed = urlparse(url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 5432

    try:
        with socket.create_connection((host, port), timeout=timeout_seconds):
            pass
    except OSError as exc:
        return {
            "configured": True,
            "reachable": False,
            "detail": f"Draft database unreachable: {exc}",
        }

    # Optional driver-level ping when psycopg is installed.
    ping_error = _optional_sql_ping(url, timeout_seconds)
    if ping_error:
        return {
            "configured": True,
            "reachable": False,
            "detail": ping_error,
        }

    return {
        "configured": True,
        "reachable": True,
        "detail": "ok",
    }


def _optional_sql_ping(url: str, timeout_seconds: float) -> Optional[str]:
    try:
        import psycopg
    except ImportError:
        return None

    try:
        with psycopg.connect(url, connect_timeout=max(1, int(timeout_seconds))) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
    except Exception as exc:  # pragma: no cover - driver-specific failures
        return f"Draft database query failed: {exc}"
    return None
