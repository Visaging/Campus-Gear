"""Gemini REST client — walks a model fallback chain.

Google retires model names regularly (`gemini-2.0-flash` is shut down), so a
single hardcoded model is guaranteed to rot. Mirrors the Rust implementation
(`services/api/src/llm.rs::gemini_model_candidates`): try `GEMINI_MODEL` env
(if set) first, then the built-in multimodal chain:

    gemini-3.5-flash-lite -> gemini-3.8-flash -> gemini-3.6-flash
    -> gemini-flash-latest

Retired models (HTTP 404), rate limits and server errors move on to the next
candidate; auth errors (401/403) stop immediately because the key itself is
bad. The final error names every model and HTTP status so callers can see
exactly why Gemini failed.

Plain `requests` REST calls — no `google-generativeai` SDK, which keeps the
Docker image small and memory low on Render's free tier (512 MB).
"""

import base64
import logging
from typing import Optional, Sequence

import requests

from .config import gemini_model_candidates

logger = logging.getLogger("campusgear")

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models"
# Per-model HTTP timeout (seconds). Retired models 404 instantly, so walking
# the chain is cheap; a hung model is abandoned after this long.
GEMINI_HTTP_TIMEOUT = 15


class GeminiError(Exception):
    """Raised when every Gemini model candidate failed."""


def _response_text(data: dict) -> str:
    """Extract the answer text from a generateContent response, skipping any
    thinking parts."""
    candidates = data.get("candidates") or []
    if not candidates:
        return ""
    parts = (candidates[0].get("content") or {}).get("parts") or []
    return "".join(
        p.get("text") or ""
        for p in parts
        if isinstance(p, dict) and not p.get("thought")
    )


def generate_text(
    prompt: str,
    api_key: str,
    *,
    image: Optional[tuple[bytes, str]] = None,
    temperature: float = 0,
    max_output_tokens: int = 2048,
    json_mode: bool = True,
    models: Optional[Sequence[str]] = None,
) -> str:
    """Call Gemini `generateContent`, walking the model fallback chain.

    `image` is an optional `(raw_bytes, mime_type)` tuple sent inline.
    `models` overrides the candidate list (default: `gemini_model_candidates()`).
    Returns the response text from the first model that answers; raises
    `GeminiError` with every failure reason if no model works.
    """
    parts: list[dict] = [{"text": prompt}]
    if image is not None:
        raw, mime = image
        parts.append({
            "inline_data": {
                "mime_type": mime,
                "data": base64.b64encode(raw).decode("ascii"),
            }
        })
    generation_config: dict = {
        "temperature": temperature,
        "maxOutputTokens": max_output_tokens,
    }
    if json_mode:
        generation_config["responseMimeType"] = "application/json"
    body = {"contents": [{"parts": parts}], "generationConfig": generation_config}

    candidates = list(models) if models else gemini_model_candidates()
    errors: list[str] = []
    for model in candidates:
        url = f"{GEMINI_BASE_URL}/{model}:generateContent"
        try:
            resp = requests.post(
                url,
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=body,
                timeout=GEMINI_HTTP_TIMEOUT,
            )
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{model}: {exc}")
            logger.warning("Gemini request failed (%s): %s; trying next model", model, exc)
            continue
        if resp.status_code >= 400:
            detail = (resp.text or "")[:200].replace("\n", " ")
            errors.append(f"{model}: HTTP {resp.status_code} {detail}")
            logger.warning(
                "Gemini returned HTTP %s (%s): %s; trying next model",
                resp.status_code, model, detail,
            )
            if resp.status_code in (401, 403):
                break  # bad API key — other models will fail the same way
            continue
        try:
            data = resp.json()
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{model}: unreadable JSON ({exc})")
            logger.warning("Gemini returned unreadable JSON (%s): %s", model, exc)
            continue
        text = _response_text(data)
        if not text.strip():
            errors.append(f"{model}: empty response")
            logger.warning("Gemini (%s) returned an empty response; trying next model", model)
            continue
        logger.info("Gemini answered with model %s", model)
        return text

    raise GeminiError("; ".join(errors) or "no Gemini model candidates")
