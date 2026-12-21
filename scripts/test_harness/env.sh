#!/usr/bin/env bash
# Shared local/CI harness environment. No production credentials.

export FIREBASE_PROJECT_ID="${FIREBASE_PROJECT_ID:-demo-woo-combine}"
export GOOGLE_CLOUD_PROJECT="${GOOGLE_CLOUD_PROJECT:-demo-woo-combine}"
export GCLOUD_PROJECT="${GCLOUD_PROJECT:-demo-woo-combine}"
export FIRESTORE_EMULATOR_HOST="${FIRESTORE_EMULATOR_HOST:-127.0.0.1:8080}"
export FIREBASE_AUTH_EMULATOR_HOST="${FIREBASE_AUTH_EMULATOR_HOST:-127.0.0.1:9099}"
export DRAFT_DATABASE_URL="${DRAFT_DATABASE_URL:-postgresql://woo:woo@127.0.0.1:5432/woo_draft}"
export DRAFT_MODULE_ENABLED="${DRAFT_MODULE_ENABLED:-false}"
export ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-http://localhost:5173}"

# Explicitly unset production credential material for harness runs.
unset GOOGLE_APPLICATION_CREDENTIALS_JSON || true
unset GOOGLE_APPLICATION_CREDENTIALS || true
