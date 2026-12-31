"""Vision-LLM extraction — reads exam paper / syllabus photos with a vision model.

There is NO local OCR. A single vision-model call does the whole job:
look at the image and return structured JSON (questions or syllabus topics).

Routing:
  1. OpenRouter primary  (OPENROUTER_API_KEY, model from OPENROUTER_MODEL —
                          default particle-ai/particle-1, which accepts image input)
  2. OpenRouter free     (same key, OPENROUTER_FALLBACK_MODEL — default
                          openrouter/free, which routes to an available free model)
  3. Gemini              (GEMINI_API_KEY, model chain from
                          config.gemini_model_candidates — GEMINI_MODEL env
                          first, then gemini-3.5-flash-lite -> gemini-3.8-flash
                          -> gemini-3.6-flash -> gemini-flash-latest)
  4. All failed -> raise VisionUnavailable so the endpoint can return a
                   friendly "High demand" error.

Each provider call has a hard timeout so uploads fail fast instead of hanging
on Render's free tier.
"""

import base64
import json
import logging
import re
import threading
from typing import Any, Callable, Optional

import requests

from .config import (
    openrouter_api_key,
    openrouter_model,
    openrouter_fallback_model,
    gemini_api_key,
)
from .gemini import generate_text

logger = logging.getLogger("campusgear")

# ── Timeouts (seconds) ────────────────────────────────────────────
# Worst case: 30s primary + 30s free router + 30s Gemini = 90s, which stays
# inside the 100s outer cap in main.py (_VISION_CALL_TIMEOUT).
OPENROUTER_HTTP_TIMEOUT = 28   # requests-level timeout
OPENROUTER_TIMEOUT = 30        # hard join timeout around one OpenRouter call
GEMINI_TIMEOUT = 30

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"


class VisionUnavailable(Exception):
    """Raised when every vision provider (OpenRouter primary, OpenRouter free router, Gemini) failed."""


def _run_with_timeout(func: Callable[[], Any], timeout: float) -> Any:
    """Run `func` in a daemon thread with a hard join timeout."""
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


# ── JSON parsing helpers ──────────────────────────────────────────

def _parse_json_object(content: str) -> dict:
    """Leniently parse a JSON object out of a model response.

    Handles code fences and leading/trailing prose by falling back to the
    first '{' .. last '}' slice.
    """
    if not content or not content.strip():
        raise ValueError("empty response")
    text = content.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text).strip()
    try:
        obj = json.loads(text)
    except Exception:
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end <= start:
            raise ValueError("response is not JSON")
        obj = json.loads(text[start:end + 1])
    if not isinstance(obj, dict):
        raise ValueError("response JSON is not an object")
    return obj


def _coerce_int(val: Any) -> int:
    if isinstance(val, bool):
        return 0
    if isinstance(val, (int, float)):
        return max(0, int(val))
    if isinstance(val, str):
        m = re.search(r"\d+", val)
        return int(m.group()) if m else 0
    return 0


def _normalize_mime(mime: str) -> str:
    mime = (mime or "").lower().strip()
    if mime in ("", "image/jpg", "image/pjpeg"):
        return "image/jpeg"
    return mime


# ── Normalizers (also act as validators — a malformed shape counts as a provider failure) ──

def _norm_questions(obj: dict, known_topics: list[str]) -> list[dict]:
    raw_qs = obj.get("questions")
    if not isinstance(raw_qs, list):
        raise ValueError("missing 'questions' list")
    by_lower = {t.lower(): t for t in known_topics}
    out: list[dict] = []
    for q in raw_qs:
        if isinstance(q, str):
            text, marks, topic = q.strip(), 0, ""
        elif isinstance(q, dict):
            text = str(
                q.get("question_text") or q.get("text") or q.get("question") or ""
            ).strip()
            marks = _coerce_int(q.get("marks"))
            topic = str(q.get("topic_name") or q.get("topic") or "").strip()
        else:
            continue
        if not text:
            continue
        # Snap to the exact known topic casing when it matches the syllabus.
        if topic and topic.lower() in by_lower:
            topic = by_lower[topic.lower()]
        out.append({"question_text": text, "marks": marks, "topic_name": topic})
    return out


def _norm_topics(obj: dict) -> list[dict]:
    raw_ts = obj.get("topics")
    if not isinstance(raw_ts, list):
        raise ValueError("missing 'topics' list")
    out: list[dict] = []
    seen: set[str] = set()
    for t in raw_ts:
        if isinstance(t, dict):
            name = str(t.get("name") or t.get("topic") or t.get("title") or "").strip()
        else:
            name = str(t or "").strip()
        name = name.strip(" -•*\t")
        if not name or name.lower() in seen:
            continue
        seen.add(name.lower())
        out.append({"name": name, "unit_order": 0})
    return out


# ── Prompts ───────────────────────────────────────────────────────

def _questions_prompt(known_topics: list[str]) -> str:
    if known_topics:
        topics_block = "\n".join(f"- {t}" for t in known_topics)
        topic_rule = (
            "topic_name: the subject topic of the question. If it clearly matches one of the "
            "syllabus topics listed below, use that topic's EXACT name. Otherwise give a short, "
            "specific 2-5 word topic label (never 'General', 'Other' or 'Uncategorized').\n\n"
            f"Syllabus topics:\n{topics_block}"
        )
    else:
        topic_rule = (
            "topic_name: a short, specific 2-5 word topic label for the subject of the question "
            "(never 'General', 'Other' or 'Uncategorized')."
        )
    return (
        "You are reading a photo or scan of a university exam question paper "
        "(a Previous Year Question paper).\n"
        "Extract every exam question you can read and return it as JSON.\n\n"
        "Return ONLY a JSON object in exactly this shape:\n"
        '{"questions": [{"question_text": "...", "marks": 5, "topic_name": "..."}]}\n\n'
        "Rules:\n"
        "- question_text: the complete question text, verbatim, including sub-parts like "
        "(a), (b), (i), (ii) and any given data or equations. Do not summarize or shorten.\n"
        "- marks: integer marks for the question if shown (e.g. \"(10 marks)\", \"[5]\"); "
        "otherwise 0.\n"
        f"- {topic_rule}\n"
        "- Skip headers, instructions like \"Answer all questions\", page numbers and "
        "total-marks rows.\n"
        "- If no questions are visible, return {\"questions\": []}.\n"
        "- Do NOT output anything except the JSON object."
    )


def _syllabus_prompt() -> str:
    return (
        "You are reading a photo or scan of a university course syllabus.\n"
        "Extract the list of topics (units, chapters or syllabus items) and return it as JSON.\n\n"
        "Return ONLY a JSON object in exactly this shape:\n"
        '{"topics": ["Topic name 1", "Topic name 2"]}\n\n'
        "Rules:\n"
        "- Each entry is one concise topic name (2-8 words), keeping the syllabus wording.\n"
        "- Do not number them and do not include descriptions, marks, credits, textbooks or "
        "course outcomes.\n"
        "- If a line lists several comma-separated topics, split them into separate entries.\n"
        "- Ignore headers, course codes and administrative text.\n"
        "- If no topics are visible, return {\"topics\": []}.\n"
        "- Do NOT output anything except the JSON object."
    )


# ── Providers ─────────────────────────────────────────────────────

def _call_openrouter(prompt: str, raw: bytes, mime: str, api_key: str, model: str) -> dict:
    b64 = base64.b64encode(raw).decode("ascii")
    body = {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{mime};base64,{b64}"},
                    },
                ],
            }
        ],
        "temperature": 0,
        "max_tokens": 2000,
        "response_format": {"type": "json_object"},
        "reasoning_effort": "low",
    }
    resp = requests.post(
        OPENROUTER_URL,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json=body,
        timeout=OPENROUTER_HTTP_TIMEOUT,
    )
    resp.raise_for_status()
    data = resp.json()
    if isinstance(data, dict) and data.get("error"):
        raise RuntimeError(f"openrouter error: {data['error']}")
    choices = data.get("choices") or [{}]
    content = (choices[0].get("message") or {}).get("content") or ""
    return _parse_json_object(content)


def _call_gemini(prompt: str, raw: bytes, mime: str, api_key: str) -> dict:
    """Gemini vision call — walks the model fallback chain (see app/gemini.py)."""
    text = generate_text(
        prompt,
        api_key,
        image=(raw, mime),
        temperature=0,
        max_output_tokens=2048,
        json_mode=True,
    )
    return _parse_json_object(text)


def _extract(prompt: str, raw: bytes, mime: str, validate: Callable[[dict], Any]) -> Any:
    """Route a vision request: OpenRouter primary -> OpenRouter free router ->
    Gemini, else VisionUnavailable.

    `validate` converts the parsed JSON dict into the final result and raises
    ValueError if the shape is wrong — that also counts as a provider failure
    so the next provider gets a chance.
    """
    mime = _normalize_mime(mime)
    errors: list[str] = []

    # 1+2) OpenRouter — primary model, then the free-models router
    or_key = openrouter_api_key()
    if or_key:
        primary = openrouter_model()
        fallback = openrouter_fallback_model()
        models = [primary]
        if fallback and fallback != primary:
            models.append(fallback)
        for model in models:
            try:
                obj = _run_with_timeout(
                    lambda m=model: _call_openrouter(prompt, raw, mime, or_key, m),
                    OPENROUTER_TIMEOUT,
                )
                result = validate(obj)
                logger.info("Vision extraction via OpenRouter (%s) succeeded", model)
                return result
            except Exception as exc:  # noqa: BLE001
                errors.append(f"openrouter/{model}: {exc}")
                logger.warning("OpenRouter vision failed (%s): %s", model, exc)
    else:
        errors.append("openrouter: no OPENROUTER_API_KEY")

    # 3) Gemini fallback (walks the model chain internally)
    gm_key = gemini_api_key()
    if gm_key:
        try:
            obj = _run_with_timeout(
                lambda: _call_gemini(prompt, raw, mime, gm_key),
                GEMINI_TIMEOUT,
            )
            result = validate(obj)
            logger.info("Vision extraction via Gemini succeeded")
            return result
        except Exception as exc:  # noqa: BLE001
            errors.append(f"gemini: {exc}")
            logger.warning("Gemini vision failed: %s", exc)
    else:
        errors.append("gemini: no GEMINI_API_KEY")

    logger.error("All vision providers failed: %s", "; ".join(errors))
    raise VisionUnavailable("; ".join(errors))


# ── Public API ────────────────────────────────────────────────────

def extract_questions_from_image(
    raw: bytes,
    mime: str,
    known_topics: Optional[list[str]] = None,
) -> list[dict]:
    """Read an exam paper image and return [{"question_text", "marks", "topic_name"}].

    Raises VisionUnavailable if every provider (OpenRouter primary, OpenRouter
    free router, Gemini) fails.
    """
    topics = list(known_topics or [])
    prompt = _questions_prompt(topics)
    return _extract(prompt, raw, mime, lambda obj: _norm_questions(obj, topics))


def extract_topics_from_image(raw: bytes, mime: str) -> list[dict]:
    """Read a syllabus image and return [{"name", "unit_order"}].

    Raises VisionUnavailable if every provider (OpenRouter primary, OpenRouter
    free router, Gemini) fails.
    """
    return _extract(_syllabus_prompt(), raw, mime, _norm_topics)
