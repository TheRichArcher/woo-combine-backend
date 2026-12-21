"""Isolated Draft v2 package.

This module owns the /api/draft-v2 API surface and its Postgres dependency.
Combine Core routes must keep working when this module is disabled or when
the Draft database is unavailable.
"""

from .config import is_draft_module_enabled
from .routes import router

__all__ = ["is_draft_module_enabled", "router"]
