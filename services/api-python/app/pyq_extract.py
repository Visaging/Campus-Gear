"""Validate complete uploads before making any vision calls. No local OCR."""

import base64
import binascii
import re
from dataclasses import dataclass
from io import BytesIO

import pypdf
from fastapi import HTTPException

from . import pyq_workers as workers, vision

MAX_BYTES = 7 * 1024 * 1024
BUSY = 'The AI reader is temporarily unavailable. Please try again in a minute.'
NO_CONTENT = 'No readable questions found. For scanned PDFs, upload clear photos of the pages.'


@dataclass(frozen=True)
class Document:
    name: str
    mime: str
    raw: bytes = b''
    text: str = ''


@dataclass(frozen=True)
class Question:
    text: str
    marks: int = 0
    topic: str = ''
    confidence: float = 1.0
    outside: bool = False


def _pdf(name: str, raw: bytes) -> Document:
    try:
        reader = pypdf.PdfReader(BytesIO(raw))
        if reader.is_encrypted is True or len(reader.pages) > 200:
            raise ValueError
        parts = []
        size = 0
        for page in reader.pages:
            text = page.extract_text() or ''
            size += len(text)
            if size > MAX_BYTES:
                raise ValueError
            parts.append(text)
        embedded = '\n'.join(parts)
        if not embedded.strip() and any(page.get('/Contents') is not None for page in reader.pages):
            return Document(name, 'application/pdf', raw=raw)
        return Document(name, 'application/pdf', text=embedded)
    except Exception:
        raise HTTPException(400, 'Use a valid, unlocked PDF of at most 200 pages.') from None


def decode(name: str, content_type: str, data: str) -> Document:
    data = data.strip()
    if data[:5].lower() == 'data:':
        header, sep, data = data.partition(',')
        if not sep or not header.lower().endswith(';base64'):
            raise HTTPException(400, 'Invalid base64 data URI.')
        content_type = content_type or header[5:].split(';')[0]
    if len(data) > 4 * ((MAX_BYTES + 2) // 3):
        raise HTTPException(400, 'Each file must be at most 7 MiB.')
    try:
        raw = base64.b64decode(data, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(400, 'Invalid base64 file data.') from None
    if not 0 < len(raw) <= MAX_BYTES:
        raise HTTPException(400, 'Files must be nonempty and at most 7 MiB each.')
    if raw.startswith(b'%PDF-'):
        return _pdf(name, raw)
    if raw.startswith(b'\x89PNG\r\n\x1a\n'):
        return Document(name, 'image/png', raw)
    if raw.startswith(b'\xff\xd8\xff'):
        return Document(name, 'image/jpeg', raw)
    if raw.startswith(b'RIFF') and raw[8:12] == b'WEBP':
        return Document(name, 'image/webp', raw)
    if name.lower().endswith(('.txt', '.md', '.csv')) or content_type.lower().startswith('text/'):
        if b'\x00' not in raw:
            try:
                return Document(name, 'text/plain', text=raw.decode('utf-8-sig'))
            except UnicodeDecodeError:
                pass
    raise HTTPException(400, 'Use PNG, JPEG, WebP, PDF or UTF-8 text files.')


_UNIT = re.compile(r'^(?:unit|module|chapter)\s*[-:]?\s*(?:[0-9]+|[ivxlcdm]+)\b\s*[:.\-–]*\s*', re.I)
_BULLET = re.compile(r'^(?:[-*•]+|\(?\d{1,3}[.)])\s*')
_HEADER = re.compile(r'^(?:syllabus|course (?:code|name|outcomes?)|total (?:hours|credits|marks)|'
                     r'page \d+|instructions?|section [A-Z0-9]|(?:answer|attempt) (?:all|any))\b', re.I)


def unique_topics(names: list[str]) -> list[str]:
    seen = {}
    for name in names:
        name = name.strip()
        if name:
            seen.setdefault(name.casefold(), name)
    return list(seen.values())


def parse_topics(text: str) -> list[str]:
    names = []
    for line in text.splitlines():
        line = _UNIT.sub('', line.strip())
        if not line or _HEADER.match(line):
            continue
        for part in re.split(r'[,;•|]', line):
            name = _BULLET.sub('', part.strip()).strip()
            if 2 <= len(name) <= 200 and any(c.isalpha() for c in name):
                names.append(name)
    return unique_topics(names)[:120]


def syllabus(doc: Document, deadline: float) -> list[str]:
    if doc.raw:
        def read(image: Document) -> list[str]:
            try:
                rows = vision.extract_topics_from_image(image.raw, image.mime)
                return unique_topics([r['name'] for r in rows if isinstance(r, dict)
                                      and isinstance(r.get('name'), str) and len(r['name']) <= 200])[:120]
            except Exception:
                raise HTTPException(503, BUSY) from None

        names = workers.ordered_map(read, [doc], 1, deadline)[0]
        if names is None:
            raise HTTPException(503, BUSY)
    else:
        names = parse_topics(doc.text)
    if not names:
        raise HTTPException(422, 'No readable syllabus topics found. Try a text file or a clear photo.')
    return names


_MARKER = re.compile(r'^(?:(?:q(?:uestion)?\.?\s*)?\d{1,3}\s*[.):\-]|'
                     r'q(?:uestion)?\.?\s*\d{1,3}\b|\((?:[a-z]|\d{1,3})\))\s*', re.I)
_MARKS = re.compile(r'(?:[\[(]\s*(\d{1,3})\s*(?:marks?|points?|pts?)?\s*[\])]|'
                    r'\b(\d{1,3})\s*(?:marks?|points?|pts?))\s*$', re.I)
_PROMPT = re.compile(r'^(?:explain|describe|define|derive|compare|calculate|prove|discuss|differentiate|'
                     r'illustrate|evaluate|find|solve|state|write|design|demonstrate|list)\b', re.I)


def parse_questions(text: str) -> list[Question]:
    """Keep numbered continuations together; never promote generic prose to a paper."""
    numbered: list[list[str]] = []
    standalone = []
    for line in text.splitlines():
        line = line.strip()
        if not line or _HEADER.match(line):
            continue
        marker = _MARKER.match(line)
        if marker:
            numbered.append([line[marker.end():]])
        elif numbered:
            numbered[-1].append(line)
        elif line.endswith('?') or _PROMPT.match(line) or _MARKS.search(line) and '?' in line:
            standalone.append([line])
    questions = []
    for lines in numbered or standalone:
        value = ' '.join(' '.join(lines).split())
        marks = _MARKS.search(value)
        points = 0
        if marks:
            points = int(marks.group(1) or marks.group(2))
            value = value[:marks.start()].rstrip()
        if len(value) >= 3 and not _HEADER.match(value) and any(c.isalnum() for c in value):
            questions.append(Question(value, points))
        if len(questions) == 150:
            break
    return questions


def _image_questions(doc: Document, topics: list[str]) -> tuple[list[Question], str]:
    try:
        rows = vision.extract_questions_from_image(doc.raw, doc.mime, topics)
        questions = []
        for row in rows:
            text = row.get('question_text')
            if not isinstance(text, str) or not text.strip():
                continue
            marks, topic = row.get('marks'), row.get('topic_name')
            questions.append(Question(text.strip(), marks if type(marks) is int and 0 <= marks <= 10000 else 0,
                                      topic.strip() if isinstance(topic, str) else ''))
        return questions, 'no_content'
    except TimeoutError:
        return [], 'timeout'
    except Exception:
        return [], 'provider_unavailable'


def papers(docs: list[Document], topics: list[str], deadline: float) -> tuple[dict[int, list[Question]], list[dict]]:
    # Local, readable papers must survive even if every vision slot times out.
    images = [doc for doc in docs if doc.raw]
    scans = iter(workers.ordered_map(lambda doc: _image_questions(doc, topics), images,
                                     workers.concurrency('PYQ_VISION_CONCURRENCY'), deadline))
    accepted = {}
    failures = []
    for index, doc in enumerate(docs):
        if doc.raw:
            questions, reason = next(scans) or ([], 'timeout')
        else:
            questions, reason = parse_questions(doc.text), 'no_content'
        if questions:
            accepted[index] = questions
        else:
            failures.append({'index': index, 'file_name': doc.name, 'reason': reason})
    if not accepted:
        if any(f['reason'] != 'no_content' for f in failures):
            raise HTTPException(503, BUSY)
        raise HTTPException(422, NO_CONTENT)
    return accepted, failures
