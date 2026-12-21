"""Draft v2 HTTP routes, mounted at /api/draft-v2."""

from fastapi import APIRouter, HTTPException

from .config import is_draft_module_enabled
from .db import check_draft_database

router = APIRouter(prefix="/draft-v2", tags=["Draft v2"])


def _ensure_enabled() -> None:
    if not is_draft_module_enabled():
        raise HTTPException(
            status_code=503,
            detail="Draft module is disabled",
        )


@router.get("/health")
def draft_v2_health():
    """Draft module health. Does not affect Combine Core /health."""
    _ensure_enabled()
    db_status = check_draft_database()
    if not db_status.get("reachable"):
        raise HTTPException(
            status_code=503,
            detail={
                "status": "unavailable",
                "module": "draft_v2",
                "database": db_status,
            },
        )
    return {
        "status": "ok",
        "module": "draft_v2",
        "database": db_status,
    }


@router.get("/status")
def draft_v2_status():
    """Lightweight module status for isolation checks."""
    _ensure_enabled()
    return {
        "module": "draft_v2",
        "enabled": True,
        "api_prefix": "/api/draft-v2",
    }
