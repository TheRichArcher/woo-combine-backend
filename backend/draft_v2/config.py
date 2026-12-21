"""Draft v2 runtime configuration."""

import os


def is_draft_module_enabled() -> bool:
    """Return True only when DRAFT_MODULE_ENABLED is an explicit truthy value."""
    return os.getenv("DRAFT_MODULE_ENABLED", "false").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def get_draft_database_url() -> str:
    """Return the Draft Postgres URL. Empty string means the DB is not configured."""
    return (os.getenv("DRAFT_DATABASE_URL") or "").strip()
