"""Fixtures for Draft v2 Postgres tests."""

import os

import pytest
from starlette.testclient import TestClient


def _database_url() -> str:
    return os.getenv(
        "DRAFT_DATABASE_URL", "postgresql://woo:woo@127.0.0.1:5432/woo_draft"
    )


@pytest.fixture()
def draft_env(monkeypatch):
    url = _database_url()
    monkeypatch.setenv("DRAFT_MODULE_ENABLED", "true")
    monkeypatch.setenv("DRAFT_DATABASE_URL", url)
    from backend.draft_v2.db import check_draft_database, reset_schema_cache

    reset_schema_cache()
    status = check_draft_database()
    if not status.get("reachable"):
        pytest.skip(f"Draft Postgres unavailable: {status}")
    return url


@pytest.fixture()
def client(draft_env):
    from backend.main import app

    return TestClient(app)


@pytest.fixture()
def commissioner_headers():
    def _headers(token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    return _headers


def create_room(client, **overrides):
    payload = {
        "name": "U10 Draft",
        "division": "U10",
        "mode": "standalone_csv",
        "order_type": "snake",
        "pick_timer_seconds": 0,
    }
    payload.update(overrides)
    response = client.post("/api/draft-v2/rooms", json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def add_team(client, room, name, coach_name=None):
    response = client.post(
        f"/api/draft-v2/rooms/{room['id']}/teams",
        json={"name": name, "coach_name": coach_name or f"Coach {name}"},
        headers={"Authorization": f"Bearer {room['commissioner_token']}"},
    )
    assert response.status_code == 200, response.text
    return response.json()


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}
