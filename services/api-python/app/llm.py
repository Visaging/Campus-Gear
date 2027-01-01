"""LLM abstraction — OpenRouter primary → Gemini fallback → keyword fallback.

Matches extracted text/syllabus to course topics for PYQ auto-tagging.
"""

from typing import List, Optional

from .ai import generate_validated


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

    def exact_topic(answer: str) -> str:
        name = answer.strip().strip('"').strip().casefold()
        for topic in topics:
            if topic.casefold() == name:
                return topic
        raise ValueError("Answer was not a syllabus topic")

    topics_list = "\n".join(f"- {t}" for t in topics)
    match = generate_validated(
        "Given this extracted question text and a list of syllabus topics, "
        "pick the SINGLE most relevant topic. Reply with ONLY the topic name.\n\n"
        f"Question text:\n{extracted_text[:2000]}\n\n"
        f"Topics:\n{topics_list}",
        exact_topic,
        keys=(openrouter_key, gemini_key),
        gemini_model_name=gemini_model_name,
        json_mode=False,
    )
    return match or _match_keywords(extracted_text, topics)
