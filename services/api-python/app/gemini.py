"""Gemini REST client — walks a model fallback chain.

Google retires model names regularly (`gemini-2.0-flash` is shut down), so a
single hardcoded model is guaranteed to rot. Mirrors the Rust implementation
(`services/api/src/llm.rs::gemini_model_candidates`): try `GEMINI_MODEL` env
(if set) first, then the built-in multimodal chain:

    gemini-3.5-flash-lite -> gemini-3.8-flash -> gemini-3.6-flash
    -> gemini-flash-latest

Retired models (HTTP 404), rate limits and server errors move on to the next
candidate; auth errors (401/403) stop immediately. Never include untrusted
provider messages or request details in the final error.
"""

import base64
from time import monotonic
from typing import Callable, Iterator, Optional, Sequence

import requests

from .config import gemini_model_candidates

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models"
GEMINI_HTTP_TIMEOUT = 15


class GeminiError(Exception):
    """Raised when every Gemini model candidate failed."""


def _response_text(data: object) -> str:
    """Ignore errors, incomplete candidates and private thinking parts."""
    if not isinstance(data, dict) or data.get("error"):
        return ""
    candidates = data.get("candidates")
    if not isinstance(candidates, list) or not candidates or not isinstance(candidates[0], dict):
        return ""
    candidate = candidates[0]
    if candidate.get("finishReason") not in (None, "STOP"):
        return ""
    content = candidate.get("content")
    parts = content.get("parts") if isinstance(content, dict) else None
    if not isinstance(parts, list):
        return ""
    return "".join(
        p["text"] for p in parts
        if isinstance(p, dict) and not p.get("thought") and isinstance(p.get("text"), str)
    )


def iter_texts(
    prompt: str,
    api_key: str,
    *,
    request_timeout: Callable[[], float],
    image: Optional[tuple[bytes, str]] = None,
    temperature: float = 0,
    max_output_tokens: int = 2048,
    json_mode: bool = True,
    models: Optional[Sequence[str]] = None,
) -> Iterator[str]:
    """Yield answers lazily so a rejected reply can fall through to the next model."""
    api_key = api_key.strip()
    if not api_key:
        return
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

    for model in dict.fromkeys(models or gemini_model_candidates()):
        timeout = request_timeout()
        if timeout <= 0:
            return
        try:
            resp = requests.post(
                f"{GEMINI_BASE_URL}/{model}:generateContent",
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=body, timeout=timeout, allow_redirects=False,
            )
            if resp.status_code in (401, 403):
                return
            if not 200 <= resp.status_code < 300:
                continue
            text = _response_text(resp.json())
        except (OSError, ValueError, RecursionError):
            continue
        if text.strip():
            yield text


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
    """Return the first usable text or raise GeminiError, sharing one HTTP budget."""
    deadline = monotonic() + GEMINI_HTTP_TIMEOUT
    answers = iter_texts(
        prompt, api_key, image=image, temperature=temperature,
        max_output_tokens=max_output_tokens, json_mode=json_mode, models=models,
        request_timeout=lambda: deadline - monotonic(),
    )
    answer = next(answers, None)
    if answer is None:
        raise GeminiError("No Gemini model returned an answer")
    return answer
