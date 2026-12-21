"""Optional Firestore read counter for local proof runs."""

from __future__ import annotations

import os
from typing import Any

_READS = 0
_ENABLED = False


def proof_metrics_enabled() -> bool:
    return os.getenv("DRAFT_PROOF_METRICS", "false").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def reset_firestore_reads() -> None:
    global _READS
    _READS = 0


def firestore_read_count() -> int:
    return _READS


def _bump(amount: int = 1) -> None:
    global _READS
    if _ENABLED or proof_metrics_enabled():
        _READS += amount


class _CountingSnapshot:
    def __init__(self, inner: Any):
        self._inner = inner

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


class _CountingDocument:
    def __init__(self, inner: Any):
        self._inner = inner

    def get(self, *args, **kwargs):
        _bump(1)
        return self._inner.get(*args, **kwargs)

    def collection(self, *args, **kwargs):
        return _CountingCollection(self._inner.collection(*args, **kwargs))

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


class _CountingQuery:
    def __init__(self, inner: Any):
        self._inner = inner

    def stream(self, *args, **kwargs):
        results = list(self._inner.stream(*args, **kwargs))
        _bump(len(results) or 1)
        return iter(results)

    def get(self, *args, **kwargs):
        results = list(self._inner.get(*args, **kwargs))
        _bump(len(results) or 1)
        return results

    def where(self, *args, **kwargs):
        return _CountingQuery(self._inner.where(*args, **kwargs))

    def order_by(self, *args, **kwargs):
        return _CountingQuery(self._inner.order_by(*args, **kwargs))

    def limit(self, *args, **kwargs):
        return _CountingQuery(self._inner.limit(*args, **kwargs))

    def offset(self, *args, **kwargs):
        return _CountingQuery(self._inner.offset(*args, **kwargs))

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


class _CountingCollection(_CountingQuery):
    def document(self, *args, **kwargs):
        return _CountingDocument(self._inner.document(*args, **kwargs))

    def list_documents(self, *args, **kwargs):
        docs = list(self._inner.list_documents(*args, **kwargs))
        _bump(len(docs) or 1)
        return [_CountingDocument(doc) for doc in docs]


class CountingFirestoreClient:
    def __init__(self, inner: Any):
        self._inner = inner

    def collection(self, *args, **kwargs):
        return _CountingCollection(self._inner.collection(*args, **kwargs))

    def collection_group(self, *args, **kwargs):
        return _CountingQuery(self._inner.collection_group(*args, **kwargs))

    def get_all(self, references, *args, **kwargs):
        refs = list(references)
        _bump(len(refs) or 1)
        return self._inner.get_all(refs, *args, **kwargs)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


def wrap_firestore_client(client: Any) -> Any:
    global _ENABLED
    if not proof_metrics_enabled():
        return client
    _ENABLED = True
    if isinstance(client, CountingFirestoreClient):
        return client
    return CountingFirestoreClient(client)
