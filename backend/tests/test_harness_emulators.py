"""Smoke tests against local Firebase Auth and Firestore emulators.

These tests skip unless the emulator host variables are set. They never use
production Firebase credentials.
"""

import os
import uuid

import pytest
import requests

pytestmark = pytest.mark.skipif(
    not os.getenv("FIRESTORE_EMULATOR_HOST")
    or not os.getenv("FIREBASE_AUTH_EMULATOR_HOST"),
    reason="Firebase emulators are not running",
)


def _project_id() -> str:
    return (
        os.getenv("GOOGLE_CLOUD_PROJECT")
        or os.getenv("FIREBASE_PROJECT_ID")
        or "demo-woo-combine"
    )


def test_firestore_emulator_write_and_read():
    from backend.firestore_client import get_firestore_client

    db = get_firestore_client()
    doc_id = f"harness-{uuid.uuid4().hex[:8]}"
    ref = db.collection("harness_smoke").document(doc_id)
    ref.set({"ok": True, "source": "track-0"})
    snap = ref.get()
    assert snap.exists
    assert snap.to_dict()["ok"] is True
    ref.delete()


def test_auth_emulator_creates_user_and_issues_token():
    project_id = _project_id()
    host = os.environ["FIREBASE_AUTH_EMULATOR_HOST"]
    email = f"harness-{uuid.uuid4().hex[:8]}@example.com"
    password = "harness-pass-123"

    signup = requests.post(
        f"http://{host}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key",
        json={
            "email": email,
            "password": password,
            "returnSecureToken": True,
        },
        timeout=10,
    )
    assert signup.status_code == 200, signup.text
    payload = signup.json()
    assert payload.get("idToken")
    assert payload.get("localId")

    lookup = requests.post(
        f"http://{host}/identitytoolkit.googleapis.com/v1/accounts:lookup?key=fake-api-key",
        json={"idToken": payload["idToken"]},
        timeout=10,
    )
    assert lookup.status_code == 200, lookup.text
    users = lookup.json().get("users") or []
    assert users and users[0].get("email") == email
    assert project_id
