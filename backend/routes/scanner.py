from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
    status,
)
import logging
import re

from ..auth import require_verified_user
from ..middleware.rate_limiting import write_rate_limit
from ..utils.authorization import ensure_event_access
from ..utils.data_integrity import enforce_event_league_relationship

logger = logging.getLogger(__name__)

router = APIRouter()


def _extract_numbers(raw_text: str) -> list[float]:
    """Extract candidate numeric values from OCR text.

    Supports:
    - ints: 31
    - floats: 5.23
    - comma decimals: 5,23
    """
    if not raw_text:
        return []

    # Normalize common OCR variants
    # - decimal comma -> dot
    # - Unicode colon variants to ':'
    normalized = (
        raw_text.replace(",", ".")
        .replace("：", ":")
        .replace("﹕", ":")
        .replace("∶", ":")
    )

    # Compact OCR that returns spaced digits/punctuation.
    # Examples:
    # - "0 7 . 1 3" -> "07.13"
    # - "0: 0 5 . 2 3" -> "0:05.23"
    compact = normalized
    compact = re.sub(r"(?<=\d)\s+(?=\d)", "", compact)
    compact = re.sub(r"\s*([\.:])\s*", r"\1", compact)

    numbers: list[float] = []

    # 1) Timer-style formats that OCR often returns using ':'
    # Examples:
    # - "5:23" -> 5.23 seconds (common for sprint timers)
    # - "0:05.23" or "0:05:23" -> 5.23 seconds
    # - "1:02.34" -> 62.34 seconds
    # Extract these first so we can prefer precise candidates.
    for m in re.findall(
        r"(?<!\d)(\d{1,2})\s*:\s*(\d{2})\s*(?:[\.:]\s*(\d{1,3}))?(?!\d)",
        compact,
    ):
        try:
            minutes = int(m[0])
            seconds = int(m[1])
            frac = m[2]
            frac_val = int(frac) if frac else 0
            denom = 10 ** (len(frac) if frac else 0)
            total = minutes * 60 + seconds + (frac_val / denom if denom else 0.0)
            numbers.append(float(total))
        except Exception:
            continue

    # Pattern: S:FF where ':' is actually a decimal separator
    # Example: "5:23" => 5.23
    for m in re.findall(r"(?<!\d)(\d{1,2})\s*:\s*(\d{1,3})(?!\d)", compact):
        try:
            whole = int(m[0])
            frac = m[1]
            frac_val = int(frac)
            denom = 10 ** len(frac)
            numbers.append(float(whole + frac_val / denom))
        except Exception:
            continue

    # 2) Plain ints/floats
    # 3) Plain ints/floats (on compact text so spaced digits form a single token)
    matches = re.findall(r"(?<!\d)(\d{1,4}(?:\.\d{1,3})?)(?!\d)", compact)
    for m in matches:
        try:
            numbers.append(float(m))
        except Exception:
            continue

    # 4) SKLZ-style timer fallback when OCR drops punctuation entirely.
    # Common output: "0713" meaning 7.13 seconds.
    for token in re.findall(r"(?<!\d)(\d{3,4})(?!\d)", compact):
        try:
            val = float(f"{int(token[:-2])}.{token[-2:]}")
            # Keep this heuristic conservative: only values that could plausibly be a sprint time.
            if 0.5 < val < 60:
                numbers.append(val)
        except Exception:
            continue

    return numbers


def _classify_drill(drill_type: str) -> str:
    k = (drill_type or "").lower().strip()

    if any(
        tok in k
        for tok in [
            "40",
            "dash",
            "shuttle",
            "cone",
            "3cone",
            "3-cone",
            "time",
            "sec",
            "seconds",
        ]
    ):
        return "seconds"

    if any(
        tok in k
        for tok in [
            "vert",
            "vertical",
            "broad",
            "jump",
            "height",
            "inch",
            "inches",
            "in",
        ]
    ):
        return "inches"

    return "score"


def _is_vertical_jump(drill_type: str, raw_text: str = "") -> bool:
    k = (drill_type or "").lower().strip()
    if any(tok in k for tok in ["vert", "vertical", "vertical leap"]):
        return True
    t = (raw_text or "").lower()
    # App screens often show these labels
    if any(tok in t for tok in ["vert", "last jump", "avg high", "jump height"]):
        return True
    return False


def _pick_best_value(numbers: list[float], drill_type: str) -> float | None:
    if not numbers:
        return None

    kind = _classify_drill(drill_type)

    # De-dup while preserving order
    seen = set()
    deduped: list[float] = []
    for n in numbers:
        if n in seen:
            continue
        seen.add(n)
        deduped.append(n)

    if kind == "seconds":
        candidates = [n for n in deduped if 0.5 < n < 60]
        if not candidates:
            return None
        decimals = [n for n in candidates if abs(n - round(n)) > 1e-6]
        # Prefer values with a fractional part (timer readings) over integers (stray labels).
        pool = decimals or candidates
        # Keep original OCR order; do not bias toward any particular time (e.g., 6.0).
        return pool[0]

    if kind == "inches":
        candidates = [n for n in deduped if 1 < n < 200]
        if not candidates:
            return None
        preferred = [n for n in candidates if abs(n * 2 - round(n * 2)) < 1e-6]
        pool = preferred or candidates
        return sorted(pool, key=lambda n: (abs(n - 30.0), n))[0]

    candidates = [n for n in deduped if 0 <= n < 10000]
    if not candidates:
        return None
    return candidates[0]


@router.post("/ocr", response_model=dict)
@write_rate_limit()
async def ocr_image(
    request: Request,
    image: UploadFile = File(...),
    event_id: str = Form(...),
    drill_type: str = Form(...),
    current_user=Depends(require_verified_user),
):
    """OCR an uploaded image and extract the most likely numeric value."""
    enforce_event_league_relationship(event_id=event_id)
    ensure_event_access(
        current_user["uid"],
        event_id,
        allowed_roles=("organizer", "coach"),
        operation_name="scanner OCR",
    )

    if not image.content_type or not image.content_type.startswith("image/"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid file type. Please upload an image.",
        )

    content = await image.read()
    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Empty image upload"
        )

    max_bytes = 10 * 1024 * 1024
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Image too large (max 10MB)",
        )

    try:
        from ..utils.ocr import OCRProcessor

        kind = _classify_drill(drill_type)

        # Timed drills (sprint/shuttle) also render the true time in a large font.
        # Use Vision text_annotations bounding boxes to pick the largest seconds value.
        if kind == "seconds":
            try:
                value, confidence2, raw_text2, candidates2 = (
                    OCRProcessor.extract_largest_seconds_value_from_image(content)
                )
                if value is not None:
                    return {
                        "value": value,
                        "confidence": float(confidence2 or 0.0),
                        "raw_text": raw_text2,
                        "all_numbers": candidates2,
                    }
            except Exception:
                # If Vision isn't configured (or in tests where OCRProcessor is monkeypatched),
                # fall back to full-text OCR below.
                pass

        # Vertical jump screens render the true result in a very large font.
        # Use Vision text_annotations bounding boxes to pick the largest inches value.
        if _is_vertical_jump(drill_type):
            value, confidence, raw_text, candidates = (
                OCRProcessor.extract_largest_inches_value_from_image(content)
            )
            return {
                "value": value,
                "confidence": float(confidence or 0.0),
                "raw_text": raw_text,
                "all_numbers": candidates,
            }

        lines, confidence = OCRProcessor.extract_rows_from_image(content)
        raw_text = "\n".join(lines)

        # Auto-detect vertical based on OCR text if drill_type is ambiguous
        if _is_vertical_jump(drill_type, raw_text=raw_text):
            value, _, raw_text2, candidates = (
                OCRProcessor.extract_largest_inches_value_from_image(content)
            )
            return {
                "value": value,
                "confidence": float(confidence or 0.0),
                "raw_text": raw_text2 or raw_text,
                "all_numbers": candidates,
            }

        numbers = _extract_numbers(raw_text)
        value = _pick_best_value(numbers, drill_type)

        return {
            "value": value,
            "confidence": float(confidence or 0.0),
            "raw_text": raw_text,
            "all_numbers": numbers,
        }
    except HTTPException:
        raise
    except Exception as e:
        # Graceful failure for bad photos/OCR issues
        logger.warning(f"[SCANNER] OCR failed: {e}")
        return {
            "value": None,
            "confidence": 0.0,
            "raw_text": "",
            "all_numbers": [],
        }
