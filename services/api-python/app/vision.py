"""Extract exam questions and syllabus topics directly from photos, without local OCR."""

import re
from typing import Any, Callable, Optional

from .ai import generate_validated, parse_json_object


class VisionUnavailable(Exception):
    """No vision provider returned a usable extraction within the image budget."""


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

def _field(row: dict, *aliases: str) -> str:
    for key in aliases:
        value = row.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _norm_questions(obj: dict, known_topics: list[str]) -> list[dict]:
    raw_qs = obj.get("questions")
    if not isinstance(raw_qs, list):
        raise ValueError("missing 'questions' list")
    by_lower = {t.casefold(): t for t in known_topics}
    out: list[dict] = []
    for q in raw_qs:
        if isinstance(q, str):
            text, marks, topic = q.strip(), 0, ""
        elif isinstance(q, dict):
            text = _field(q, "question_text", "text", "question")
            marks = _coerce_int(q.get("marks"))
            topic = _field(q, "topic_name", "topic")
        else:
            continue
        if not text:
            continue
        topic = by_lower.get(topic.casefold(), topic)
        out.append({"question_text": text, "marks": marks, "topic_name": topic})
    if raw_qs and not out:
        raise ValueError("no usable question rows")
    return out


def _norm_topics(obj: dict) -> list[dict]:
    raw_ts = obj.get("topics")
    if not isinstance(raw_ts, list):
        raise ValueError("missing 'topics' list")
    out: list[dict] = []
    seen: set[str] = set()
    for row in raw_ts:
        name = _field(row, "name", "topic", "title") if isinstance(row, dict) else row
        if not isinstance(name, str):
            continue
        name = name.strip().strip(" -•*\t")
        if not name or name.casefold() in seen:
            continue
        seen.add(name.casefold())
        out.append({"name": name, "unit_order": 0})
    if raw_ts and not out:
        raise ValueError("no usable topic rows")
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


def _extract(
    prompt: str, raw: bytes, mime: str, validate: Callable[[dict], list[dict]],
) -> list[dict]:
    mime = _normalize_mime(mime)
    empty_pdf = False

    def parse(text: str) -> list[dict]:
        nonlocal empty_pdf
        rows = validate(parse_json_object(text))
        # PDF conversion may discard scans. Try the remaining models before
        # accepting an otherwise valid empty extraction.
        if mime == 'application/pdf' and not rows:
            empty_pdf = True
            raise ValueError('No PDF rows')
        return rows

    result = generate_validated(prompt, parse, image=(raw, mime))
    if result is None:
        if empty_pdf:
            return []
        raise VisionUnavailable("No vision provider returned a usable extraction")
    return result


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
