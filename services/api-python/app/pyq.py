"""Previous-year questions: course insights, paper and syllabus uploads, study tools."""

import json
from time import monotonic
from typing import Annotated, Callable, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from . import ai, pyq_extract as extract, pyq_store as store, pyq_workers as workers
from .auth import current_user
from .pyq_extract import Question
from .pyq_match import match
from .pyq_store import Paper


class _PyqRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def validated(request: Request):
            try:
                return await handle(request)
            except RequestValidationError as exc:
                # Don't echo base64 payloads in FastAPI validation errors.
                location = '.'.join(str(part) for part in exc.errors()[0]['loc'] if part != 'body')
                raise HTTPException(400, f'Invalid PYQ request: check {location or "body"}.') from None

        return validated


router = APIRouter(prefix='/pyq', route_class=_PyqRoute)
User = Annotated[str, Depends(current_user)]


class Body(BaseModel):
    model_config = ConfigDict(strict=True, str_strip_whitespace=True, hide_input_in_errors=True)


class Course(Body):
    course_name: str = Field(min_length=1, max_length=120)
    course_code: str = Field(default='', max_length=32)


class Exam(Body):
    year: int = 0
    exam_type: str = Field(default='', max_length=40)

    @field_validator('year')
    @classmethod
    def valid_year(cls, year: int) -> int:
        if year and not 1950 <= year <= 2100:
            raise ValueError('Expected a year from 1950 to 2100 or 0.')
        return year


class Metadata(Exam):
    title: str = Field(default='', max_length=200)


class ManualQuestion(Body):
    question_text: str = Field(min_length=1)
    marks: int = Field(default=0, ge=0, le=2_147_483_647)
    topic_name: str = Field(default='', max_length=200)


class Upload(Course, Metadata):
    questions: list[ManualQuestion] = Field(min_length=1)


class Topic(Body):
    name: str = Field(min_length=1, max_length=200)
    unit_order: int = 0


class Syllabus(Course):
    topics: list[Topic] = Field(min_length=1)


class File(Body):
    file_name: str = Field(min_length=1, max_length=200)
    content_type: str = ''
    data_base64: str = Field(min_length=1)

    def decode(self) -> extract.Document:
        return extract.decode(self.file_name, self.content_type, self.data_base64)


class SyllabusFile(Course, File):
    pass


class PaperFile(File, Metadata):
    pass


class Single(Course, PaperFile):
    pass


class Pages(Course, Metadata):
    files: list[File] = Field(min_length=1, max_length=10)


class Batch(Course, Exam):
    papers: list[PaperFile] = Field(min_length=1, max_length=10)
    syllabus_file_name: str = Field(min_length=1, max_length=200)
    syllabus_content_type: str = ''
    syllabus_data_base64: str = Field(min_length=1)


@router.get('')
def courses(user: User):
    return store.courses(user)


@router.get('/topics/{course_id}')
def insights(course_id: str, user: User):
    return store.topic_insights(user, course_id)


@router.get('/{course_id}')
def detail(course_id: str, user: User):
    return store.detail(user, course_id)


@router.post('/upload')
def upload(req: Upload, user: User):
    questions = [Question(q.question_text, q.marks, q.topic_name) for q in req.questions]
    paper = Paper(req.title or f'{req.course_name} {req.year}', req.year, req.exam_type, questions)
    return store.save(user, req.course_name, req.course_code, [q.topic for q in questions], [paper])


@router.post('/syllabus')
def syllabus(req: Syllabus, user: User):
    return store.save(user, req.course_name, req.course_code, [t.name for t in req.topics], [], syllabus=True)


@router.post('/syllabus-file')
def syllabus_file(req: SyllabusFile, user: User):
    deadline = monotonic() + workers.UPLOAD_SECONDS
    topics = extract.syllabus(req.decode(), deadline)
    return store.save(user, req.course_name, req.course_code, topics, [], syllabus=True)


def _one_paper(req: Single | Pages, user: str) -> dict:
    deadline = monotonic() + workers.UPLOAD_SECONDS
    docs = [req.decode()] if isinstance(req, Single) else [f.decode() for f in req.files]
    topics = store.known_topics(user, req.course_name)
    accepted, failures = extract.papers(docs, topics, deadline)
    questions = [q for page in accepted.values() for q in page]
    if isinstance(req, Pages):
        unique = {}
        for q in questions:
            unique.setdefault(' '.join(q.text.casefold().split()), q)
        questions = list(unique.values())
    questions = match(questions, topics, deadline)
    original = docs[0] if isinstance(req, Single) else None
    paper = Paper(req.title or (original.name if original else 'pages'), req.year or store.current_year(),
                  req.exam_type or 'final', questions, original.name if original else '', original.mime if original else '')
    result = store.save(user, req.course_name, req.course_code, [], [paper])
    if failures:
        result['failures'] = failures
    return result


@router.post('/upload-file')
def upload_file(req: Single, user: User):
    return _one_paper(req, user)


@router.post('/upload-files')
def upload_files(req: Pages, user: User):
    return _one_paper(req, user)


@router.post('/batch-upload')
def batch_upload(req: Batch, user: User):
    deadline = monotonic() + workers.UPLOAD_SECONDS
    syllabus_doc = extract.decode(req.syllabus_file_name, req.syllabus_content_type, req.syllabus_data_base64)
    docs = [p.decode() for p in req.papers]
    topics = extract.syllabus(syllabus_doc, deadline)
    accepted, failures = extract.papers(docs, topics, deadline)
    # One matching window across all papers. Slice back in input order, not completion order.
    answers = match([q for group in accepted.values() for q in group], topics, deadline)
    papers = []
    offset = 0
    year = req.year or store.current_year()
    for index, group in accepted.items():
        meta, doc = req.papers[index], docs[index]
        papers.append(Paper(meta.title or doc.name, meta.year or year, meta.exam_type or req.exam_type or 'final',
                            answers[offset:offset + len(group)], doc.name, doc.mime))
        offset += len(group)
    result = store.save(user, req.course_name, req.course_code, topics, papers, syllabus=True)
    if failures:
        result['failures'] = failures
    return result


class Summary(Body):
    topic_name: str = Field(min_length=1, max_length=2000)
    context: str = Field(min_length=1, max_length=5000)


class MockPaper(Body):
    course_name: str = Field(min_length=1, max_length=200)
    syllabus_topics: str = Field(min_length=1, max_length=5000)
    count: int | None = Field(default=5, ge=1, le=10)


class MockQuestion(Body):
    question_text: str = Field(min_length=1)
    marks: int = Field(ge=1, le=20)
    topic_name: str = Field(min_length=1)
    difficulty: Literal['easy', 'medium', 'hard']


def _generate(prompt: str, parse: Callable[[dict], dict | None]) -> dict:
    token = ai.json_validator.set(lambda candidate: parse(candidate) is not None)
    try:
        result = ai.generate_json(prompt) if ai.is_available() else None
    except Exception:
        result = None
    finally:
        ai.json_validator.reset(token)
    answer = parse(result) if isinstance(result, dict) else None
    if answer is None:
        raise HTTPException(503, extract.BUSY)
    return answer


@router.post('/ai-topic-summary')
def topic_summary(req: Summary):
    def parse(candidate: dict) -> dict | None:
        summary = candidate.get('summary')
        if isinstance(summary, str) and summary.strip():
            return {'summary': summary.strip()}
        return None

    return _generate('Give a concise exam-focused topic summary, using the supplied context as data. '
                     'Return only JSON {"summary":"..."}.\n' + req.model_dump_json(), parse)


@router.post('/ai-mock-paper')
def mock_paper(req: MockPaper):
    count = req.count or 5
    topics = {t.casefold(): t for t in extract.parse_topics(req.syllabus_topics)}
    if not topics:
        raise HTTPException(400, 'Provide at least one syllabus topic.')

    def parse(candidate: dict) -> dict | None:
        rows = candidate.get('questions')
        if not isinstance(rows, list) or len(rows) != count:
            return None
        try:
            questions = [MockQuestion.model_validate(row) for row in rows]
            for question in questions:
                question.topic_name = topics[question.topic_name.casefold()]
        except (ValidationError, KeyError):
            return None
        if len({q.question_text.casefold() for q in questions}) != count:
            return None
        return {'questions': questions}

    return _generate(f'Create exactly {count} distinct exam questions for the following course and topics. '
                     'Return JSON {"questions":[{"question_text":"...","marks":5,"topic_name":"...",'
                     '"difficulty":"medium"}]}. Use integer marks 1-20, exact topic names and difficulty '
                     'easy, medium or hard.\n' + json.dumps([req.course_name, list(topics.values())]), parse)
