"""Synchronous generation shared by the JSON routers, vision and topic matching."""

import base64
import json
import logging
import math
import re
from contextvars import ContextVar
from threading import BoundedSemaphore, Thread
from time import monotonic
from typing import Callable, Iterator, TypeVar

import requests

from . import config, gemini

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
TEXT_TIMEOUT = 18
VISION_TIMEOUT = 24
_TEXT_SLOTS = BoundedSemaphore(config.concurrency('PYQ_MATCH_CONCURRENCY'))
_VISION_SLOTS = BoundedSemaphore(config.concurrency('PYQ_VISION_CONCURRENCY'))
T = TypeVar("T")
logger = logging.getLogger(__name__)

# Capture task-local settings before starting the provider thread, which has its own context.
generation_deadline: ContextVar[float] = ContextVar("generation_deadline", default=math.inf)
json_validator: ContextVar[Callable[[dict], bool] | None] = ContextVar("json_validator", default=None)


def is_available() -> bool:
    """Check local configuration, not remote provider health."""
    return bool((config.openrouter_api_key() or "").strip() or (config.gemini_api_key() or "").strip())


def _finite_float(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Non-finite number")
    return number


def parse_json_object(text: str) -> dict:
    """Accept one object, optionally fenced. Never unwrap an array for object callers."""
    text = text.strip()
    fence = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, re.IGNORECASE | re.DOTALL)
    if fence:
        text = fence.group(1)
    value = json.loads(text, parse_constant=_finite_float, parse_float=_finite_float)
    if not isinstance(value, dict) or not value or "error" in value:
        raise ValueError("Expected a JSON answer object")
    return value


def _openrouter_texts(
    prompt: str, api_key: str, *, request_timeout: Callable[[], float],
    image: tuple[bytes, str] | None, temperature: float, max_output_tokens: int, json_mode: bool,
) -> Iterator[str]:
    content: str | list[dict] = prompt
    body: dict = {"temperature": temperature, "max_tokens": max_output_tokens}
    if image is not None:
        raw, mime = image
        url = f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"
        content = [{"type": "text", "text": prompt}]
        if mime == 'application/pdf':
            content.append({'type': 'file', 'file': {'filename': 'document.pdf', 'file_data': url}})
            # Omitting the engine can incur OCR charges. https://openrouter.ai/docs/guides/overview/multimodal/pdfs
            body['plugins'] = [{'id': 'file-parser', 'pdf': {'engine': 'cloudflare-ai'}}]
        else:
            content.append({'type': 'image_url', 'image_url': {'url': url}})
    body['messages'] = [{'role': 'user', 'content': content}]
    if json_mode:
        body["response_format"] = {"type": "json_object"}
    # Separate requests allow a 200 with invalid model output to fall through too.
    for model in dict.fromkeys((config.openrouter_model(), config.openrouter_fallback_model())):
        timeout = request_timeout()
        if timeout <= 0:
            return
        try:
            response = requests.post(
                OPENROUTER_URL,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={**body, "model": model}, timeout=timeout, allow_redirects=False,
            )
            if not 200 <= response.status_code < 300:
                continue
            data = response.json()
        except (OSError, ValueError, RecursionError):
            continue
        if not isinstance(data, dict) or data.get("error"):
            continue
        choices = data.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            continue
        choice = choices[0]
        if choice.get("finish_reason") not in (None, "stop") or choice.get("error"):
            continue
        message = choice.get("message")
        answer = message.get("content") if isinstance(message, dict) else None
        if isinstance(answer, str) and answer.strip():
            yield answer


def generate_validated(
    prompt: str,
    parse: Callable[[str], T],
    *,
    image: tuple[bytes, str] | None = None,
    keys: tuple[str | None, str | None] | None = None,
    gemini_model_name: str | None = None,
    json_mode: bool = True,
) -> T | None:
    """Return the first parsed answer. A ValueError rejects just that model."""
    if keys is None:
        keys = config.openrouter_api_key(), config.gemini_api_key()
    router_key, google_key = ((key or "").strip() for key in keys)
    if not (router_key or google_key) or not prompt.strip():
        return None

    budget = VISION_TIMEOUT if image is not None else TEXT_TIMEOUT
    now = monotonic()
    deadline = min(now + budget, generation_deadline.get())
    if deadline <= now:
        return None

    def request_timeout() -> float:
        # Reserve room for both OpenRouter models and at least one Gemini try.
        return min(budget / 3, deadline - monotonic())

    def answers() -> Iterator[str]:
        options = dict(request_timeout=request_timeout, image=image, json_mode=json_mode,
                       temperature=0.5 if json_mode and image is None else 0,
                       max_output_tokens=2048 if image else (4096 if json_mode else 100))
        if router_key:
            yield from _openrouter_texts(prompt, router_key, **options)
        if google_key and request_timeout() > 0:
            models = config.gemini_model_candidates()
            if gemini_model_name and gemini_model_name.strip():
                models = [gemini_model_name.strip(), *models]
            yield from gemini.iter_texts(prompt, google_key, models=models, **options)

    result: T | None = None

    def run() -> None:
        nonlocal result
        try:
            for text in answers():
                if request_timeout() <= 0:
                    return
                try:
                    result = parse(text)
                except (ValueError, RecursionError):
                    continue
                return
        except Exception:
            # Never let a thread traceback expose request headers, prompts or replies.
            logger.warning("AI generation failed unexpectedly")
        finally:
            slots.release()

    # Socket inactivity timeouts don't cap wall time. Only the actual provider
    # thread releases its slot, even when the caller has already timed out.
    slots = _VISION_SLOTS if image is not None else _TEXT_SLOTS
    if not slots.acquire(timeout=max(0, deadline - monotonic())):
        return None
    try:
        worker = Thread(target=run, daemon=True)
        worker.start()
    except RuntimeError:
        slots.release()
        return None
    worker.join(max(0, deadline - monotonic()))
    return None if worker.is_alive() else result


def generate_json(prompt: str) -> dict | None:
    """Return a JSON object or None so each router can apply its own fallback."""
    validate = json_validator.get()

    def parse(text: str) -> dict:
        result = parse_json_object(text)
        if validate is not None and not validate(result):
            raise ValueError("Invalid JSON answer for this task")
        return result

    return generate_validated(prompt, parse)
