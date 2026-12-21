"""Draft v2 Postgres helpers.

Combine Core never imports this module. Connection failures stay inside Draft v2.
"""

from __future__ import annotations

import socket
from contextlib import contextmanager
from typing import Iterator, Optional
from urllib.parse import urlparse

from .config import get_draft_database_url
from .errors import DraftDbUnavailable
from .schema import SCHEMA_SQL

_SCHEMA_READY_FOR: Optional[str] = None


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


def _require_psycopg():
    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError as exc:
        raise DraftDbUnavailable("psycopg is not installed") from exc
    return psycopg, dict_row


def connect():
    """Open a Draft Postgres connection or raise DraftDbUnavailable."""
    url = get_draft_database_url()
    if not url:
        raise DraftDbUnavailable("DRAFT_DATABASE_URL is not set")
    psycopg, dict_row = _require_psycopg()
    try:
        conn = psycopg.connect(url, connect_timeout=2, row_factory=dict_row)
    except Exception as exc:
        raise DraftDbUnavailable(f"Draft database unreachable: {exc}") from exc
    return conn


def ensure_schema(conn=None) -> None:
    """Create Draft v2 tables if they do not exist."""
    global _SCHEMA_READY_FOR
    url = get_draft_database_url()
    owns = conn is None
    if owns:
        conn = connect()
    try:
        if _SCHEMA_READY_FOR == url:
            return
        with conn.cursor() as cur:
            cur.execute(SCHEMA_SQL)
        conn.commit()
        _SCHEMA_READY_FOR = url
    except Exception as exc:
        conn.rollback()
        raise DraftDbUnavailable(f"Draft schema init failed: {exc}") from exc
    finally:
        if owns:
            conn.close()


@contextmanager
def transaction() -> Iterator:
    """Yield a connection with schema ensured and a committed transaction."""
    conn = connect()
    try:
        ensure_schema(conn)
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def reset_schema_cache() -> None:
    global _SCHEMA_READY_FOR
    _SCHEMA_READY_FOR = None
