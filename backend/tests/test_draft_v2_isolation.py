"""Isolation tests for the Draft v2 module boundary and kill switch."""

import os

from starlette.testclient import TestClient

COMBINE_CORE_PATHS = ("/health", "/api/health", "/api", "/api/meta")


def _client():
    from backend.main import app

    return TestClient(app)


def test_draft_v2_disabled_returns_503_and_combine_core_stays_up(monkeypatch):
    monkeypatch.setenv("DRAFT_MODULE_ENABLED", "false")
    client = _client()

    disabled = client.get("/api/draft-v2/health")
    assert disabled.status_code == 503
    assert disabled.json()["detail"] == "Draft module is disabled"

    status = client.get("/api/draft-v2/status")
    assert status.status_code == 503

    for path in COMBINE_CORE_PATHS:
        response = client.get(path)
        assert response.status_code == 200, path


def test_combine_core_unaffected_when_draft_database_is_down(monkeypatch):
    monkeypatch.setenv("DRAFT_MODULE_ENABLED", "true")
    # Closed port: Draft DB is down, Combine Core must still answer.
    monkeypatch.setenv(
        "DRAFT_DATABASE_URL", "postgresql://woo:woo@127.0.0.1:1/woo_draft"
    )
    client = _client()

    draft_health = client.get("/api/draft-v2/health")
    assert draft_health.status_code == 503

    for path in COMBINE_CORE_PATHS:
        response = client.get(path)
        assert response.status_code == 200, path
        if path in {"/health", "/api/health"}:
            assert response.json().get("status") == "ok"


def test_draft_v2_health_ok_when_enabled_and_database_reachable(monkeypatch):
    database_url = os.getenv("DRAFT_DATABASE_URL")
    if not database_url:
        import pytest

        pytest.skip("DRAFT_DATABASE_URL is not set")

    monkeypatch.setenv("DRAFT_MODULE_ENABLED", "true")
    monkeypatch.setenv("DRAFT_DATABASE_URL", database_url)
    client = _client()

    response = client.get("/api/draft-v2/health")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "ok"
    assert body["module"] == "draft_v2"
