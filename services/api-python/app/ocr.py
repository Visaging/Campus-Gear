"""OCR engine — runs RapidOCR (in-memory, loaded once at startup) then falls back
to Tesseract CLI and optionally Gemini vision as last resort.

No per-image subprocess spawning for RapidOCR — the ONNX model is loaded once
into memory at startup, which is the main win over the Rust implementation.

Each OCR step has a hard timeout so uploads fail fast instead of hanging
indefinitely on Render's free tier (512 MB RAM, 0.5 vCPU shared).
"""

import os
import subprocess
import logging
import threading
from typing import List, Optional, Callable, Any

from PIL import Image

logger = logging.getLogger(__name__)

# ── Timeouts (seconds) ────────────────────────────────────────────
RAPIDOCR_TIMEOUT = 45
TESSERACT_TIMEOUT = 45
GEMINI_TIMEOUT = 60


def _run_with_timeout(func: Callable[[], Any], timeout: float) -> Any:
    """Run `func` in a worker thread with a hard timeout.

    Raises TimeoutError if the function does not complete within `timeout`
    seconds. Note: the worker thread is not forcibly killed (CPython cannot
    safely kill threads), but the caller stops waiting and treats it as a
    failure so the OCR chain falls through to the next step.
    """
    result_container: list[Any] = []
    error_container: list[BaseException] = []

    def _target() -> None:
        try:
            result_container.append(func())
        except BaseException as exc:  # noqa: BLE001
            error_container.append(exc)

    thread = threading.Thread(target=_target, daemon=True)
    thread.start()
    thread.join(timeout)
    if thread.is_alive():
        raise TimeoutError(f"Operation timed out after {timeout}s")
    if error_container:
        raise error_container[0]
    return result_container[0] if result_container else None

# ── Globals (initialized at startup) ──────────────────────────────
_rapidocr_engine = None


def init_rapidocr() -> bool:
    """Initialize RapidOCR once at app startup. Returns True if available."""
    global _rapidocr_engine
    try:
        from rapidocr_onnxruntime import RapidOCR
        _rapidocr_engine = RapidOCR()
        logger.info("RapidOCR engine initialized successfully")
        return True
    except Exception as exc:
        logger.warning(f"RapidOCR unavailable: {exc}")
        _rapidocr_engine = None
        return False


# ── OCR implementations ───────────────────────────────────────────

def ocr_with_rapidocr(image: Image.Image) -> str:
    """Run RapidOCR on a PIL Image with a hard timeout. Returns extracted text.

    RapidOCR returns per-line results with bounding boxes. We reconstruct
    spacing within each line using the word/character box x-coordinates so
    that words don't run together (e.g. "431isorthogonalornot?" -> "431 is orthogonal or not?").
    """
    if _rapidocr_engine is None:
        raise RuntimeError("RapidOCR engine not initialized")

    def _run() -> str:
        result, _ = _rapidocr_engine(image)
        if not result:
            return ""
        out_lines: list[str] = []
        for line in result:
            if not line or len(line) < 2:
                continue
            box = line[0]
            text = line[1]
            if not text:
                continue
            try:
                xs = [p[0] for p in box]
                x_min = min(xs)
                x_max = max(xs)
                ys = [p[1] for p in box]
                y_min = min(ys)
            except (TypeError, IndexError):
                x_min, x_max, y_min = 0, 0, 0
            out_lines.append((y_min, x_min, x_max, text))

        if not out_lines:
            return ""

        # Sort by vertical position (top), then by horizontal (left).
        out_lines.sort(key=lambda t: (t[0], t[1]))

        # Group entries that belong to the same text line (within 10px vertically).
        groups: list[list[tuple[int, int, str]]] = []
        current_group: list[tuple[int, int, str]] = []
        prev_y: int | None = None
        for y_min, x_min, x_max, text in out_lines:
            if prev_y is not None and abs(y_min - prev_y) > 10:
                if current_group:
                    groups.append(current_group)
                current_group = []
            current_group.append((x_min, x_max, text))
            prev_y = y_min
        if current_group:
            groups.append(current_group)

        # Within each line group, sort by x and insert spaces based on gaps.
        final_lines: list[str] = []
        for group in groups:
            group.sort(key=lambda t: t[0])
            parts: list[str] = []
            prev_x_max: int | None = None
            for x_min, x_max, text in group:
                if prev_x_max is not None and x_min - prev_x_max > 12:
                    parts.append(" ")
                parts.append(text)
                prev_x_max = x_max
            final_lines.append("".join(parts))

        return "\n".join(final_lines)

    return _run_with_timeout(_run, RAPIDOCR_TIMEOUT)


def ocr_with_tesseract(image: Image.Image) -> str:
    """Run Tesseract CLI on a PIL Image as fallback. Returns extracted text."""
    import tempfile

    try:
        import pytesseract
    except ImportError:
        pytesseract = None

    # Prefer pytesseract binding if installed (wrap with timeout)
    if pytesseract:
        def _run() -> str:
            return pytesseract.image_to_string(image).strip()
        return _run_with_timeout(_run, TESSERACT_TIMEOUT)

    # Otherwise shell out to the tesseract CLI once (per image, but cheap)
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        tmp_path = tmp.name
    try:
        image.save(tmp_path, format="PNG")
        proc = subprocess.run(
            ["tesseract", tmp_path, "stdout", "--psm", "6"],
            capture_output=True,
            text=True,
            timeout=TESSERACT_TIMEOUT,
        )
        return proc.stdout.strip()
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


def ocr_with_gemini(image: Image.Image, gemini_api_key: str, model: str) -> str:
    """Last-resort vision OCR via Gemini (only when GEMINI_API_KEY is set)."""
    import google.generativeai as genai

    genai.configure(api_key=gemini_api_key)
    model_obj = genai.GenerativeModel(model)

    def _run() -> str:
        resp = model_obj.generate_content(
            [
                "Extract all text from this image. Return ONLY the raw text content, "
                "no explanations or formatting.",
                image,
            ]
        )
        return (resp.text or "").strip()

    return _run_with_timeout(_run, GEMINI_TIMEOUT)


def extract_text_from_image(
    image: Image.Image,
    gemini_api_key: Optional[str] = None,
    gemini_model: Optional[str] = None,
) -> str:
    """Run the OCR chain: RapidOCR -> Tesseract -> Gemini fallback.

    Returns the first non-empty result. Each step is wrapped so one failure
    falls through to the next instead of crashing the whole upload.
    """
    # 1) RapidOCR (in-memory, fast)
    try:
        text = ocr_with_rapidocr(image)
        if text.strip():
            logger.info("OCR: RapidOCR succeeded")
            return text.strip()
    except Exception as exc:
        logger.warning(f"RapidOCR failed: {exc}")

    # 2) Tesseract CLI (local, no network)
    try:
        text = ocr_with_tesseract(image)
        if text.strip():
            logger.info("OCR: Tesseract succeeded")
            return text.strip()
    except Exception as exc:
        logger.warning(f"Tesseract failed: {exc}")

    # 3) Gemini vision (last resort, requires API key)
    if gemini_api_key and gemini_model:
        try:
            text = ocr_with_gemini(image, gemini_api_key, gemini_model)
            if text.strip():
                logger.info("OCR: Gemini succeeded")
                return text.strip()
        except Exception as exc:
            logger.warning(f"Gemini OCR failed: {exc}")

    return ""
