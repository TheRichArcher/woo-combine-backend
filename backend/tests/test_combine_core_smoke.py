"""Baseline Combine Core smoke tests for the local/CI harness."""


def test_combine_core_root_and_health(app_client):
    root = app_client.get("/")
    assert root.status_code == 200
    assert root.json()["status"] == "running"

    api_root = app_client.get("/api")
    assert api_root.status_code == 200
    assert api_root.json()["status"] == "running"

    health = app_client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    api_health = app_client.get("/api/health")
    assert api_health.status_code == 200
    assert api_health.json()["status"] == "ok"


def test_combine_core_meta(app_client):
    response = app_client.get("/api/meta")
    assert response.status_code == 200
    body = response.json()
    assert "version" in body
