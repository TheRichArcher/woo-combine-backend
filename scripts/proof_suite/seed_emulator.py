#!/usr/bin/env python3
"""Seed Firebase Auth and Firestore emulators for Track D proof runs."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone

os.environ.setdefault("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099")
os.environ.setdefault("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080")
os.environ.setdefault("GOOGLE_CLOUD_PROJECT", "demo-woo-combine")
os.environ.setdefault("FIREBASE_PROJECT_ID", "demo-woo-combine")
os.environ.pop("GOOGLE_APPLICATION_CREDENTIALS", None)
os.environ.pop("GOOGLE_APPLICATION_CREDENTIALS_JSON", None)

import firebase_admin
from firebase_admin import auth, credentials
from google.cloud import firestore

PROJECT = "demo-woo-combine"
EMAIL = "organizer.proof@woo-combine.test"
PASSWORD = "ProofSuite1!"
LEAGUE_ID = "league-proof"
EVENT_ID = "event-proof"


def _init():
    if not firebase_admin._apps:
        firebase_admin.initialize_app(options={"projectId": PROJECT})
    return firestore.Client(project=PROJECT)


def _user():
    try:
        user = auth.get_user_by_email(EMAIL)
        auth.update_user(user.uid, password=PASSWORD, email_verified=True)
        return user.uid
    except auth.UserNotFoundError:
        user = auth.create_user(
            email=EMAIL,
            password=PASSWORD,
            email_verified=True,
            display_name="Proof Organizer",
        )
        return user.uid


def seed() -> dict:
    db = _init()
    uid = _user()
    now = datetime.now(timezone.utc).isoformat()

    db.collection("users").document(uid).set(
        {
            "id": uid,
            "email": EMAIL,
            "role": "organizer",
            "created_at": now,
        }
    )
    db.collection("leagues").document(LEAGUE_ID).set(
        {"name": "Proof League", "created_by_user_id": uid, "created_at": now}
    )
    db.collection("leagues").document(LEAGUE_ID).collection("members").document(uid).set(
        {"role": "organizer", "joined_at": now, "email": EMAIL, "name": "Proof Organizer"}
    )
    db.collection("user_memberships").document(uid).set(
        {"leagues": {LEAGUE_ID: {"role": "organizer", "joined_at": now}}}
    )

    event = {
        "name": "Proof Combine",
        "date": "2026-12-21",
        "location": "Local Harness",
        "notes": "",
        "league_id": LEAGUE_ID,
        "drillTemplate": "football",
        "disabled_drills": [],
        "created_at": now,
        "live_entry_active": True,
        "isLocked": False,
    }
    db.collection("leagues").document(LEAGUE_ID).collection("events").document(EVENT_ID).set(
        event
    )
    db.collection("events").document(EVENT_ID).set(event)

    players = [
        {"id": "player-1", "first_name": "Alex", "last_name": "Kim", "name": "Alex Kim", "number": 11, "age_group": "U10"},
        {"id": "player-2", "first_name": "Jordan", "last_name": "Lee", "name": "Jordan Lee", "number": 12, "age_group": "U10"},
        {"id": "player-3", "first_name": "Sam", "last_name": "Patel", "name": "Sam Patel", "number": 13, "age_group": "U10"},
        {"id": "player-4", "first_name": "Riley", "last_name": "Chen", "name": "Riley Chen", "number": 14, "age_group": "U10"},
    ]
    for player in players:
        payload = {
            **player,
            "event_id": EVENT_ID,
            "league_id": LEAGUE_ID,
            "scores": {},
        }
        player_ref = (
            db.collection("events").document(EVENT_ID).collection("players").document(player["id"])
        )
        for result in player_ref.collection("drill_results").stream():
            result.reference.delete()
        player_ref.set(payload)

    result = {
        "email": EMAIL,
        "password": PASSWORD,
        "uid": uid,
        "league_id": LEAGUE_ID,
        "event_id": EVENT_ID,
        "players": players,
    }
    print(json.dumps(result))
    return result


if __name__ == "__main__":
    seed()
