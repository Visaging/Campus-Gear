"""FirstResume: portal autofill, versioned documents and ATS guidance."""

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StrictFloat, StrictInt, ValidationError

from . import config
from .ai import generate_json
from .auth import current_user
from .db import batch, fetch_one, query, records

router = APIRouter()

_SECTIONS = ('summary', 'education', 'skills', 'projects', 'experience', 'links')
_DEFAULT_COLOR = '#1d4ed8'
_I64 = Annotated[StrictInt, Field(ge=-(2**63), lt=2**63)]


class CustomTemplate(BaseModel):
    name: str
    accent_color: str = _DEFAULT_COLOR
    font_family: str = 'sans'
    section_order: list[str] = Field(default_factory=list)
    header_note: str = ''


class GenerateRequest(BaseModel):
    title: str | None = None
    education: str | None = None
    skills: str | None = None
    projects: list[str] | None = None
    experience: list[str] | None = None
    template: str | None = None
    custom_template: CustomTemplate | None = None


class SummaryRequest(BaseModel):
    details: str = ''


class ResumeContent(BaseModel):
    name: str
    email: str
    branch: str
    year: _I64
    cgpa: StrictFloat = Field(allow_inf_nan=False)
    summary: str
    education: list[str]
    skills: list[str]
    projects: list[str]
    experience: list[str]
    links: list[str]
    template: str = 'classic'
    custom_template: CustomTemplate | None = None
    ats_score: _I64
    ats_tips: list[str]


def _validate(body: GenerateRequest) -> None:
    for key, limit in (('title', 150), ('education', 2000), ('skills', 1000), ('template', 32)):
        if len(getattr(body, key) or '') > limit:
            raise HTTPException(400, f'{key} must be at most {limit} characters')
    for key in ('projects', 'experience'):
        if len(getattr(body, key) or []) > 20:
            raise HTTPException(400, f'{key} must have at most 20 entries')


def _sanitize(raw: CustomTemplate) -> CustomTemplate:
    color = raw.accent_color.strip()
    font = raw.font_family.strip().lower()
    order = []
    for section in [*raw.section_order, *_SECTIONS]:
        key = section.strip().lower()
        if key in _SECTIONS and key not in order:
            order.append(key)
    return CustomTemplate(
        name=raw.name.strip()[:48] or 'Custom',
        accent_color=color.lower() if re.fullmatch(r'#[0-9a-fA-F]{6}', color) else _DEFAULT_COLOR,
        font_family=font if font in ('mono', 'serif') else 'sans',
        section_order=order, header_note=raw.header_note.strip()[:120],
    )


@dataclass
class _PortalMeta:
    program: str = ''
    branch: str = ''
    semester: int = 0
    cgpa: float = 0.0
    qualifications: list[dict] = field(default_factory=list)


def _text(value) -> str:
    return value.strip() if isinstance(value, str) else ''


def _semester(value) -> int:
    if isinstance(value, str) and re.fullmatch(r'[+-]?[0-9]+', value.strip()):
        try:
            value = int(value)
        except ValueError:
            return 0
    return value if type(value) is int and 1 <= value <= 12 else 0


def _cgpa(value) -> float:
    if isinstance(value, str) and value.strip().isascii() and '_' not in value:
        try:
            value = float(value)
        except ValueError:
            return 0.0
    return float(value) if type(value) in (int, float) and 0 < value <= 10 else 0.0


def _portal_meta(user_id: str) -> _PortalMeta:
    meta = _PortalMeta()
    try:
        snapshots = query('''SELECT ps.payload FROM portal_snapshots ps JOIN portal_accounts pa
                             ON pa.id=ps.portal_account_id WHERE pa.user_id=?
                             ORDER BY ps.captured_at DESC,ps.rowid DESC LIMIT 15''', [user_id])
    except Exception:
        # A portal sync is optional; the student's own profile is still usable.
        return meta
    seen = set()
    for row in snapshots:
        try:
            data = json.loads(row[0] or '{}')
        except (ValueError, TypeError, RecursionError):
            continue
        if not isinstance(data, dict):
            continue
        profile = data.get('profile')
        if not isinstance(profile, dict):
            profile = {}
        # Within a snapshot, key presence determines precedence, even for nulls.
        # Older snapshots can supply fields not yet populated by newer ones.
        if not meta.program:
            meta.program = _text(data.get('program', data.get('course', profile.get('program'))))
        if not meta.branch:
            meta.branch = _text(data.get('branch', profile.get('branch')))
        if not meta.semester:
            meta.semester = _semester(data.get('semester', profile.get('semester')))
        if not meta.cgpa:
            meta.cgpa = _cgpa(data.get('cgpa', profile.get('cgpa')))
        qualifications = data.get('qualifications')
        if not isinstance(qualifications, list):
            qualifications = profile.get('qualifications')
        if not isinstance(qualifications, list):
            continue
        for qualification in qualifications:
            if not isinstance(qualification, dict):
                continue
            exam = _text(qualification.get('exam'))
            school = _text(qualification.get('institution'))
            key = f'{exam}|{school}'.encode().lower()
            if (exam or school) and key not in seen:
                seen.add(key)
                meta.qualifications.append(qualification)
    return meta


def _education(student: dict, meta: _PortalMeta) -> list[str]:
    primary = []
    program = meta.program or student['branch']
    if program:
        primary.append(program)
    if student['year'] > 0:
        primary.append(f"Year {student['year']}")
    if meta.semester:
        primary.append(f'Semester {meta.semester}')
    if student['cgpa'] > 0:
        primary.append(f"CGPA {student['cgpa']:.2f}")
    lines = [' · '.join([*primary, 'Chandigarh University'])] if primary else []
    for q in meta.qualifications:
        parts = [_text(q.get('exam')), _text(q.get('institution'))]
        year = q.get('year')
        if type(year) is int and 1950 < year < 2**63:
            parts.append(str(year))
        parts.append(_text(q.get('score')))
        lines.append(' · '.join(part for part in parts if part))
        if len(lines) == 6:
            break
    return lines


def _autofill(user_id: str) -> dict:
    user = fetch_one('SELECT name,email,branch,year,cgpa,skills,links FROM users WHERE id=?', [user_id])
    if user is None:
        raise HTTPException(404, 'user not found')
    meta = _portal_meta(user_id)
    try:
        links = json.loads(user['links'] or '[]')
    except (ValueError, TypeError, RecursionError):
        links = []
    if not isinstance(links, list) or not all(isinstance(link, str) for link in links):
        links = []
    student = {
        'name': user['name'] or '', 'email': user['email'] or '', 'branch': _text(user['branch']) or meta.branch,
        'year': user['year'] or 0, 'semester': meta.semester,
        'cgpa': user['cgpa'] if (user['cgpa'] or 0) > 0 else meta.cgpa,
        'program': meta.program, 'qualifications': meta.qualifications, 'skills': user['skills'] or '', 'links': links,
    }
    student['education_lines'] = _education(student, meta)
    return student


@router.get('/resume/autofill')
def autofill(user_id: str = Depends(current_user)):
    return _autofill(user_id)


def _clean(values: list[str]) -> list[str]:
    return [s.strip() for s in values if s.strip()]


def _build_content(body: GenerateRequest, student: dict) -> ResumeContent:
    name = student['name'].strip() or 'Student'
    email = student['email']
    branch = student['branch']
    skills = _clean((_text(body.skills) or student['skills']).split(','))
    education = (_clean(body.education.split('\n'))[:6] if body.education and body.education.strip()
                 else student['education_lines'])
    projects = _clean(body.projects or [])[:10]
    experience = _clean(body.experience or [])[:10]
    links = _clean(student['links'])
    role = f'{branch} student' if branch else 'Student'
    summary = (f"{role} skilled in {', '.join(skills[:3])}." if skills
               else f'{role} — eager to learn and build.')
    custom = _sanitize(body.custom_template) if body.custom_template else None
    template = _text(body.template).lower()
    if template not in ('modern', 'minimal', 'tech'):
        template = 'custom' if custom else 'classic'

    checks = [
        (name and email.strip(), 'Add your name and email so recruiters can reach you.'),
        (len(skills) >= 3, 'List at least 3 skills (e.g. Python, SQL, Git).'),
        (len(projects) >= 2, 'Add 2+ projects with a one-line outcome each.'),
        (education, 'Add your degree, branch and graduation year.'),
        (experience or links, 'Add an internship, club role or portfolio link.'),
    ]
    tips = [tip for met, tip in checks if not met]
    return ResumeContent(
        name=name, email=email, branch=branch, year=student['year'], cgpa=student['cgpa'], summary=summary,
        education=education, skills=skills, projects=projects, experience=experience, links=links,
        template=template, custom_template=custom, ats_score=20 * (len(checks) - len(tips)), ats_tips=tips,
    )


@router.post('/resume/generate')
def generate(body: GenerateRequest, user_id: str = Depends(current_user)):
    _validate(body)
    content = _build_content(body, _autofill(user_id))
    resume_id = str(uuid4())
    created = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    # Assign the version in the INSERT so simultaneous requests cannot read the same MAX.
    batch([
        ('''INSERT INTO resumes (id,user_id,title,pdf_path,version,created_at)
            SELECT ?,?,COALESCE(?, 'Resume v' || next_version),'',next_version,?
            FROM (SELECT COALESCE(MAX(version),0)+1 AS next_version FROM resumes WHERE user_id=?)''',
         [resume_id, user_id, _text(body.title) or None, created, user_id]),
        ('INSERT OR REPLACE INTO resume_docs (resume_id,content,template) VALUES (?,?,?)',
         [resume_id, content.model_dump_json(exclude_none=True), content.template]),
    ])
    return _detail(resume_id, user_id)


_SELECT = '''SELECT r.id,r.title,COALESCE(r.version,0) AS version,r.created_at,d.content
             FROM resumes r LEFT JOIN resume_docs d ON d.resume_id=r.id WHERE r.user_id=?'''


def _parse(raw: str | None) -> ResumeContent | None:
    if not raw:
        return None
    try:
        return ResumeContent.model_validate_json(raw, strict=True)
    except ValidationError:
        return None


@router.get('/resumes')
def list_resumes(user_id: str = Depends(current_user)):
    rows = records(_SELECT + ' ORDER BY r.created_at DESC,r.rowid DESC LIMIT 20', [user_id])
    for row in rows:
        content = _parse(row.pop('content'))
        row['ats_score'] = content.ats_score if content else 0
    return {'resumes': rows}


def _detail(resume_id: str, user_id: str) -> dict:
    row = fetch_one(_SELECT + ' AND r.id=?', [user_id, resume_id])
    if row is None:
        raise HTTPException(404, 'resume not found')
    content = _parse(row['content'])
    if content is None:
        raise HTTPException(500, 'failed to parse resume content')
    return {'resume': {**row, 'template': content.template, 'content': content.model_dump(exclude_none=True)}}


@router.get('/resume/{id}')
def detail(id: str, user_id: str = Depends(current_user)):
    return _detail(id, user_id)


@router.post('/resume/ai-summary')
def generate_ai_summary(body: SummaryRequest):
    if not 1 <= len(body.details) <= 2000:
        raise HTTPException(400, 'details are required')
    result = generate_json(
        f'Write a 2-3 sentence professional resume summary for a student based on these details: "{body.details.strip()}". '
        'Keep it concise, ATS-friendly, and tailored for entry-level roles. '
        'Return ONLY JSON: {"summary": "the summary text"}'
    )
    if isinstance(result, dict):
        summary = result.get('summary')
        if not isinstance(summary, str):
            summary = 'No summary generated.'
    elif config.openrouter_api_key() or config.gemini_api_key():
        summary = 'Could not generate AI summary. Please try again later.'
    else:
        summary = 'AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI-generated resume summaries.'
    return {'summary': summary}
