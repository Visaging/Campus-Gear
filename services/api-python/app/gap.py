"""GapMap: manual marks and portal snapshots share one assessment and report format."""

import json
import math
import re
from collections import defaultdict
from dataclasses import dataclass
from string import ascii_lowercase, ascii_uppercase
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt, ValidationError

from . import config
from .ai import generate_json
from .auth import current_user
from .db import batch, fetch_one, query
from .streak import try_award_xp

router = APIRouter()


class MarkEntry(BaseModel):
    topic_name: str
    marks: StrictFloat
    max_marks: StrictFloat


class MarksRequest(BaseModel):
    course_id: str = ''
    topics: list[MarkEntry] = Field(default_factory=list)


class FixPlanRequest(BaseModel):
    topics: str = ''
    count: StrictInt | None = None


@dataclass(frozen=True)
class Coverage:
    topic_id: str
    topic_name: str
    marks_pct: float
    weightage_score: float
    pyq_count: int = 0


# Validate nested data when reading snapshots produced by either API.
class Topic(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    topic_id: str
    topic_name: str
    marks_pct: float
    weightage_score: float


class WeakTopic(Topic):
    pyq_count: int
    priority: Literal['Critical', 'High', 'Medium', 'Low']


class FixStep(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    topic_id: str
    topic_name: str
    action: str
    estimated_hours: float
    order: int


class GapReport(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    course_id: str
    course_name: str
    weak_topics: list[WeakTopic]
    strong_topics: list[Topic]
    overall_coverage_pct: float
    fix_plan: list[FixStep]


_ASCII_LOWER = str.maketrans(ascii_uppercase, ascii_lowercase)
_SEMESTER = re.compile(r'sem(?:ester)?\s*(\d{1,2})\b', re.I | re.ASCII)
_CATEGORIES = {
    'Programming': ('program', 'python', 'java', 'c++', 'data structure', 'dsa', 'algorithm', 'coding',
                    'software', 'web', 'sql', 'dbms', 'database', 'oop', 'javascript', 'csh', 'csp'),
    'Communication': ('communicat', 'english', 'soft skill', 'presentation', 'writing', 'aptitude',
                      'humanities', 'ethics', 'pch', 'tgp'),
    'Mathematics': ('math', 'calculus', 'linear algebra', 'matrix', 'probabil', 'stat', 'discrete',
                    'differential', 'smt', 'mth'),
    'Physics': ('physic', 'optics', 'quantum', 'mechanic', 'laser', 'wave', 'sph', 'phy'),
    'Electronics': ('electronic', 'circuit', 'digital', 'analog', 'microprocess', 'vlsi', 'signal',
                    'ece', 'ect', 'bjt', 'cmos', 'embedded'),
    'Systems': ('operating system', 'network', 'computer org', 'architecture', 'compiler', 'cloud',
                'linux', 'security', 'crypto', 'distributed'),
    'Design & Workshop': ('cad', 'drawing', 'workshop', 'design', 'graphic', 'mechatronic', 'manufactur'),
}


def categorize_subject(name: str) -> str:
    lower = name.translate(_ASCII_LOWER)
    for category, keywords in _CATEGORIES.items():
        if any(word in lower for word in keywords):
            return category
    return 'Core'


def _summary(topics: list[Topic]) -> dict:
    avg = sum(t.marks_pct for t in topics) / len(topics)
    return {'avg_pct': math.floor(avg * 10 + 0.5) / 10, 'subject_count': len(topics),
            'weak_count': sum(isinstance(t, WeakTopic) for t in topics)}


def _response(report_id: str, report: GapReport) -> dict:
    # Adequate topics contribute to overall coverage, but not to either breakdown.
    by_category: dict[str, list[Topic]] = defaultdict(list)
    by_semester: dict[int, list[Topic]] = defaultdict(list)
    for topic in [*report.weak_topics, *report.strong_topics]:
        by_category[categorize_subject(topic.topic_name)].append(topic)
        match = _SEMESTER.search(topic.topic_name)
        if match and 1 <= (semester := int(match[1])) <= 12:
            by_semester[semester].append(topic)
    categories = []
    for name, topics in by_category.items():
        summary = _summary(topics)
        avg = summary['avg_pct']
        status = 'weak' if avg < 60 else 'watch' if avg < 75 else 'strong'
        categories.append({'category': name, **summary, 'status': status})
    categories.sort(key=lambda c: (c['avg_pct'], c['category']))
    semesters = [{'semester': key, **_summary(topics)} for key, topics in sorted(by_semester.items())]
    return {'report_id': report_id, **report.model_dump(), 'categories': categories, 'semesters': semesters}


def _analyze(course_id: str, course_name: str, coverage: list[Coverage]) -> GapReport:
    weak: list[WeakTopic] = []
    strong: list[Topic] = []
    for t in coverage:
        if t.marks_pct < 50:
            weak.append(WeakTopic(topic_id=t.topic_id, topic_name=t.topic_name, marks_pct=t.marks_pct,
                                  weightage_score=t.weightage_score, pyq_count=t.pyq_count,
                                  priority='Critical' if t.weightage_score >= 70 else 'High'))
        elif t.marks_pct >= 75:
            strong.append(Topic(topic_id=t.topic_id, topic_name=t.topic_name, marks_pct=t.marks_pct,
                                weightage_score=t.weightage_score))
    # All Critical topics weigh at least 70 and all High topics weigh less.
    weak.sort(key=lambda t: t.weightage_score, reverse=True)
    plan = []
    for order, topic in enumerate(weak[:5], 1):
        critical = topic.priority == 'Critical'
        action = (f'Immediate: Revise {topic.topic_name} PYQs & notes' if critical else
                  f'Focus: Review {topic.topic_name} concepts & solve PYQs')
        plan.append(FixStep(topic_id=topic.topic_id, topic_name=topic.topic_name, action=action,
                            estimated_hours=4 if critical else 3, order=order))
    avg = sum(t.marks_pct for t in coverage) / len(coverage)
    return GapReport(course_id=course_id, course_name=course_name, weak_topics=weak,
                     strong_topics=strong, overall_coverage_pct=avg, fix_plan=plan)


def _save(user_id: str, report: GapReport, writes: list[tuple[str, list]]) -> dict:
    report_id = str(uuid4())
    ids = [report_id, user_id, report.course_id]
    data = report.model_dump()
    batch([
        *writes,
        ('''INSERT INTO gap_reports (id,user_id,course_id,weak_topics,strong_topics,fix_plan)
            VALUES (?,?,?,?,?,?)''', [*ids, json.dumps(data['weak_topics']), json.dumps(data['strong_topics']),
                                      json.dumps(data['fix_plan'])]),
        ('''INSERT INTO gap_snapshots (id,user_id,course_id,course_name,overall_coverage_pct,report_json)
            VALUES (?,?,?,?,?,?)''', [*ids, report.course_name, report.overall_coverage_pct, json.dumps(data)]),
    ])
    try_award_xp(user_id, 20)
    return _response(report_id, report)


@router.post('/gap/marks')
def submit_marks(req: MarksRequest, user_id: str = Depends(current_user)):
    if not 1 <= len(req.course_id) <= 128:
        raise HTTPException(400, 'course_id is required (max 128 characters)')
    if not req.topics:
        raise HTTPException(400, 'at least one topic with marks is required')
    for i, topic in enumerate(req.topics, 1):
        if not topic.topic_name.strip():
            raise HTTPException(400, f'topic {i}: topic_name is required')
        if not math.isfinite(topic.max_marks) or topic.max_marks <= 0:
            raise HTTPException(400, f'topic {i}: max_marks must be greater than 0')
        if not 0 <= topic.marks <= topic.max_marks:
            raise HTTPException(400, f'topic {i}: marks must be between 0 and max_marks')

    course = fetch_one('SELECT name FROM courses WHERE id=? AND user_id=?', [req.course_id, user_id])
    if course is None:
        raise HTTPException(404, f"course '{req.course_id}' not found")
    writes: list[tuple[str, list]] = [
        ('DELETE FROM internal_marks WHERE user_id=? AND course_id=?', [user_id, req.course_id])
    ]
    coverage = []
    for topic in req.topics:
        name = topic.topic_name.strip()
        writes.append(('''INSERT INTO internal_marks (id,user_id,course_id,topic_name,marks,max_marks)
                          VALUES (?,?,?,?,?,?)''',
                       [str(uuid4()), user_id, req.course_id, name, topic.marks, topic.max_marks]))
        row = fetch_one('''SELECT t.id, (SELECT COUNT(*) FROM questions WHERE topic_id=t.id) AS pyq_count
                           FROM topics t JOIN syllabi s ON s.id=t.syllabus_id
                           WHERE s.course_id=? AND t.name=? COLLATE NOCASE LIMIT 1''', [req.course_id, name])
        topic_id = row['id'] if row else 'adhoc:' + name.lower()
        count = row['pyq_count'] if row else 0
        # Unit order is zero for manual marks: 20 for position, 10/20 for coverage, up to 60 for PYQs.
        weight = 20 + (20 if count else 10) + 2 * min(count, 30)
        coverage.append(Coverage(topic_id, name, topic.marks / topic.max_marks * 100, weight, count))
    return _save(user_id, _analyze(req.course_id, course['name'], coverage), writes)


@router.get('/gap/report')
def latest_report(course_id: str | None = None, user_id: str = Depends(current_user)):
    sql = 'SELECT id,report_json FROM gap_snapshots WHERE user_id=?'
    params = [user_id]
    if course_id is not None:
        sql += ' AND course_id=?'
        params.append(course_id)
    row = fetch_one(sql + ' ORDER BY created_at DESC,rowid DESC LIMIT 1', params)
    if not row:
        raise HTTPException(404, 'no gap report yet — submit internal marks first')
    try:
        report = GapReport.model_validate_json(row['report_json'], strict=True)
    except (ValidationError, TypeError) as exc:
        raise HTTPException(500, 'stored gap report is corrupt') from exc
    return _response(row['id'], report)


def _semester(value: object) -> int | None:
    if isinstance(value, str):
        match = re.fullmatch(r'\+?0*([1-9]|1[0-2])', value.strip())
        return int(match[1]) if match else None
    return value if type(value) is int and 1 <= value <= 12 else None


def _number(value: object) -> float | None:
    if type(value) not in (int, float):
        return None
    try:
        return float(value) if math.isfinite(value) else None
    except OverflowError:
        return None


def _measurement(item: dict) -> tuple[float, float, float] | None:
    marks = _number(item.get('marks', item.get('obtained')))
    if marks is not None:
        maximum = _number(item.get('max_marks', item.get('total')))
        return marks, max(1.0, maximum) if maximum is not None else 100.0, 80.0
    pct = _number(item.get('attendance_pct', item.get('percentage')))
    if pct is not None:
        return pct, 100.0, 65.0
    attended, delivered = _number(item.get('attended')), _number(item.get('delivered'))
    if attended is not None and delivered is not None and delivered > 0:
        return attended, delivered, 65.0
    return None


def _portal_items(payload: dict):
    profile = payload.get('profile')
    default = _semester(payload.get('semester', profile.get('semester') if isinstance(profile, dict) else None))
    for key in ('marks', 'subjects', 'courses', 'records', 'attendance'):
        items = payload.get(key)
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            name = next((item[k] for k in ('subject', 'course_name', 'course', 'name', 'title') if k in item), None)
            if not isinstance(name, str) or not name.strip():
                continue
            measurement = _measurement(item)
            if measurement:
                yield name.strip(), _semester(item.get('semester')) or default, measurement


@router.post('/gap/from-portal')
def from_portal(user_id: str = Depends(current_user)):
    rows = query('''SELECT ps.payload FROM portal_snapshots ps
                    JOIN portal_accounts pa ON pa.id=ps.portal_account_id WHERE pa.user_id=?
                    ORDER BY ps.captured_at DESC,ps.rowid DESC LIMIT 25''', [user_id])
    coverage = []
    seen = set()
    for row in rows:
        try:
            payload = json.loads(row[0])
        except (TypeError, ValueError, RecursionError):
            continue
        if not isinstance(payload, dict):
            continue
        for name, semester, (marks, maximum, weight) in _portal_items(payload):
            lower = name.translate(_ASCII_LOWER)
            if (semester, lower) in seen:
                continue
            seen.add((semester, lower))
            if semester and 'sem' not in lower:
                name += f' · Sem {semester}'
            pct = min(max(marks, 0), maximum) / maximum * 100
            coverage.append(Coverage(f'portal:{len(coverage)}', name, pct, weight))
    if not coverage:
        raise HTTPException(404, 'no subject marks or attendance found in your portal snapshot — sync CUIMS first')
    course_id, course_name = f'portal-sync-{user_id}', 'CUIMS Multi-Semester Analysis'
    return _save(user_id, _analyze(course_id, course_name, coverage), [
        ('INSERT OR IGNORE INTO courses (id,user_id,code,name) VALUES (?,?,?,?)',
         [course_id, user_id, 'CUIMS', course_name]),
    ])


@router.post('/gap/fix-plan')
def generate_fix_plan(req: FixPlanRequest):
    if not 1 <= len(req.topics) <= 5000:
        raise HTTPException(400, 'topics text is required')
    count = 5 if req.count is None else req.count
    if not 1 <= count <= 10:
        raise HTTPException(400, 'count must be 1-10')
    result = generate_json(
        f'A student is weak in these topics: {req.topics.strip()}. '
        f'Generate a practical, step-by-step study fix plan with {count} prioritized actions. '
        'For each action include: topic, what to do, resources to use, and time estimate. '
        'Return ONLY JSON: {"plan": "detailed markdown-formatted study plan"}'
    )
    if isinstance(result, dict):
        plan = result.get('plan')
        return {'plan': plan if isinstance(plan, str) else 'No plan generated.'}
    if not (config.openrouter_api_key() or config.gemini_api_key()):
        return {'plan': 'AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI-generated study plans.'}
    return {'plan': 'Could not generate AI plan. Please try again later.'}
