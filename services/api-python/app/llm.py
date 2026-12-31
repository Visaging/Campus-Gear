"""LLM abstraction — OpenRouter primary → Gemini fallback → keyword fallback.

Matches extracted text/syllabus to course topics for PYQ auto-tagging.
"""

import os
import logging
import re
from typing import List, Optional

import requests

from .config import openrouter_api_key, gemini_api_key, gemini_model_candidates
from .gemini import generate_text

logger = logging.getLogger(__name__)


def _match_keywords(text: str, topics: List[str]) -> str:
    """Keyword-based topic matching (zero-cost fallback)."""
    text_lower = text.lower()
    best_topic = ""
    best_score = 0
    for topic in topics:
        topic_lower = topic.lower()
        # Count occurrences of each topic word
        score = sum(1 for word in topic_lower.split() if word in text_lower)
        if score > best_score:
            best_score = score
            best_topic = topic
    return best_topic


def match_topics(
    extracted_text: str,
    topics: List[str],
    openrouter_key: Optional[str] = None,
    gemini_key: Optional[str] = None,
    gemini_model_name: Optional[str] = None,
) -> str:
    """Match extracted text to the most relevant topic from the syllabus.

    Returns the matched topic name (or empty string if none matches).
    """
    if not topics:
        return ""

    # Try OpenRouter first
    if openrouter_key:
        try:
            result = _match_openrouter(extracted_text, topics, openrouter_key)
            if result:
                return result
        except Exception as exc:
            logger.warning(f"OpenRouter match failed: {exc}")

    # Try Gemini fallback (walks the model fallback chain internally)
    if gemini_key:
        try:
            result = _match_gemini(
                extracted_text, topics, gemini_key, gemini_model_name
            )
            if result:
                return result
        except Exception as exc:
            logger.warning(f"Gemini match failed: {exc}")

    # Keyword fallback
    return _match_keywords(extracted_text, topics)


def _match_openrouter(
    extracted_text: str, topics: List[str], api_key: str
) -> str:
    url = "https://openrouter.ai/api/v1/chat/completions"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    topics_list = "\n".join(f"- {t}" for t in topics)
    body = {
        "model": "openrouter/free",
        "messages": [
            {
                "role": "user",
                "content": (
                    "Given this extracted question text and a list of syllabus topics, "
                    "pick the SINGLE most relevant topic. Reply with ONLY the topic name.\n\n"
                    f"Question text:\n{extracted_text[:2000]}\n\n"
                    f"Topics:\n{topics_list}"
                ),
            }
        ],
        "temperature": 0,
        "max_tokens": 100,
    }
    resp = requests.post(url, headers=headers, json=body, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    content = data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
    # Return exact topic match if possible
    for t in topics:
        if t.lower() == content.lower():
            return t
    # Otherwise return cleaned content
    return content.strip('"').strip()


def _match_gemini(
    extracted_text: str,
    topics: List[str],
    api_key: str,
    model_name: Optional[str] = None,
) -> str:
    """Gemini topic match via REST, walking the model fallback chain."""
    topics_list = "\n".join(f"- {t}" for t in topics)
    models: Optional[List[str]] = None
    if model_name:
        models = [model_name] + [
            m for m in gemini_model_candidates() if m != model_name
        ]
    content = generate_text(
        "Given this extracted question text and a list of syllabus topics, "
        "pick the SINGLE most relevant topic. Reply with ONLY the topic name.\n\n"
        f"Question text:\n{extracted_text[:2000]}\n\n"
        f"Topics:\n{topics_list}",
        api_key,
        temperature=0,
        max_output_tokens=100,
        json_mode=False,
        models=models,
    ).strip()
    for t in topics:
        if t.lower() == content.lower():
            return t
    return content.strip('"').strip()
