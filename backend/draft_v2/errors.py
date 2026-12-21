"""Draft v2 domain errors mapped to HTTP responses."""

from fastapi import HTTPException


class DraftError(Exception):
    def __init__(self, status_code: int, detail):
        super().__init__(str(detail))
        self.status_code = status_code
        self.detail = detail


class DraftDbUnavailable(DraftError):
    def __init__(self, detail="Draft database unavailable"):
        super().__init__(503, detail)


def raise_http(exc: DraftError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.detail)
