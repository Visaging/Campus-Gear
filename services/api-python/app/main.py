"""Campus Gear API — FastAPI port of the Rust axum API.

Routes (parity with Rust implementation):
  GET  /health
  POST /auth/register
  POST /auth/login
  GET  /auth/me
  GET  /pyq                 -> list user's courses with PYQ counts
  POST /pyq/upload          -> manual paper + questions upload
  POST /pyq/syllabus        -> syllabus topics upload
  GET  /pyq/topics/{course_id}
  GET  /pyq/{course_id}     -> course detail (papers, questions, topics)
  POST /pyq/upload-file     -> AI vision paper upload
  POST /pyq/upload-files    -> AI vision multi-page paper upload
  POST /pyq/syllabus-file   -> AI vision syllabus upload
  POST /pyq/batch-upload    -> syllabus + multiple papers in one flow
  POST /pyq/ai-topic-summary
  POST /pyq/ai-mock-paper

Vision extraction (no local OCR):
  OpenRouter vision (particle-1) -> OpenRouter free router (openrouter/free)
  -> Gemini vision fallback -> 503 "High demand"

LLM chain: OpenRouter primary -> Gemini fallback -> keyword fallback
"""

import base64
import asyncio
import logging
import os
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, Depends, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, EmailStr, validator

from .config import (
    PRODUCTION,
    jwt_secret,
    portal_cred_key,
    database_url,
    turso_auth_token,
    openrouter_api_key,
    gemini_api_key,
)
from .gemini import generate_text
from .db import execute, fetch_one, query, create_client
from .auth import (
    RegisterRequest,
    RegisterResponse,
    LoginRequest,
    LoginResponse,
    MeResponse,
    get_password_hash,
    verify_password,
    create_access_token,
    user_id_from_headers,
    require_user,
)
from .vision import extract_questions_from_image, extract_topics_from_image, VisionUnavailable
from .llm import match_topics

logger = logging.getLogger("campusgear")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

# Friendly error shown when every AI vision provider fails / is overloaded.
_AI_BUSY_DETAIL = "High demand — the AI reader is overloaded right now. Please try again in a minute."
# Hard cap for one vision extraction call (3 providers x 30s + slack).
_VISION_CALL_TIMEOUT = 100

app = FastAPI(title="Campus Gear API", version="1.0.0")

# ── CORS ──────────────────────────────────────────────────────────
# Permissive CORS for browser apps (JWT sent via Authorization header).
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Startup ───────────────────────────────────────────────────────

_CORE_SQL = [
    # Users
    """CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        branch TEXT DEFAULT '',
        year INTEGER DEFAULT 0,
        cgpa REAL DEFAULT 0.0,
        skills TEXT DEFAULT '',
        links TEXT DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )""",
    # Courses / syllabi / topics / PYQs
    """CREATE TABLE IF NOT EXISTS courses (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        code TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        branch TEXT DEFAULT '',
        semester INTEGER DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )""",
    """CREATE TABLE IF NOT EXISTS syllabi (
        id TEXT PRIMARY KEY,
        course_id TEXT NOT NULL,
        unit_name TEXT NOT NULL DEFAULT '',
        unit_order INTEGER DEFAULT 0,
        topics TEXT DEFAULT '',
        source_type TEXT DEFAULT 'manual',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )""",
    """CREATE TABLE IF NOT EXISTS topics (
        id TEXT PRIMARY KEY,
        syllabus_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        pyq_count INTEGER DEFAULT 0,
        weightage REAL DEFAULT 0.0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )""",
    """CREATE TABLE IF NOT EXISTS pyq_papers (
        id TEXT PRIMARY KEY,
        course_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        year INTEGER DEFAULT 0,
        semester INTEGER DEFAULT 0,
        exam_type TEXT DEFAULT '',
        file_path TEXT DEFAULT '',
        ocr_text TEXT DEFAULT '',
        total_marks INTEGER DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )""",
    """CREATE TABLE IF NOT EXISTS questions (
        id TEXT PRIMARY KEY,
        pyq_paper_id TEXT NOT NULL,
        topic_id TEXT,
        question_text TEXT NOT NULL DEFAULT '',
        marks INTEGER DEFAULT 0,
        year_seen INTEGER DEFAULT 0,
        out_of_syllabus INTEGER DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )""",
    # Share links
    """CREATE TABLE IF NOT EXISTS share_links (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        user_id TEXT NOT NULL,
        share_type TEXT NOT NULL DEFAULT '',
        payload TEXT DEFAULT '{}',
        views INTEGER DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT
    )""",
]


@app.on_event("startup")
def _startup():
    # Validate required config in production
    if PRODUCTION:
        jwt_secret()
        portal_cred_key()
        database_url()

    # Create core tables idempotently (migrations cover the rest)
    client = create_client()
    try:
        for stmt in _CORE_SQL:
            client.execute(stmt)
    finally:
        client.close()


# ── Dependency: current user ──────────────────────────────────────

def current_user(authorization: Optional[str] = Header(None)):
    if not authorization:
        raise HTTPException(status_code=401, detail="Missing Authorization header")
    try:
        return user_id_from_headers(authorization)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired token")


def current_user_full(authorization: Optional[str] = Header(None)):
    """Returns the full user dict from the DB."""
    if not authorization:
        raise HTTPException(status_code=401, detail="Missing Authorization header")
    token = authorization
    if token.startswith("Bearer "):
        token = token[len("Bearer "):]
    try:
        import jwt
        payload = jwt.decode(token, jwt_secret(), algorithms=["HS256"])
        user_id = payload.get("sub")
        if not user_id:
            raise HTTPException(status_code=401, detail="Invalid token")
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")

    row = fetch_one(
        "SELECT id, email, name, portal_user_id, full_name, avatar_url FROM users WHERE id = ?",
        [user_id],
    )
    if not row:
        raise HTTPException(status_code=401, detail="User not found")
    return dict(row)


# ── Health ────────────────────────────────────────────────────────

@app.get("/health")
async def health():
    return {"status": "ok", "service": "campusgear-api", "env": "production" if PRODUCTION else "dev"}


# ── Auth ──────────────────────────────────────────────────────────

@app.post("/auth/register", response_model=RegisterResponse)
async def auth_register(req: RegisterRequest):
    # Validate email uniqueness
    existing = fetch_one("SELECT id FROM users WHERE email = ?", [req.email])
    if existing:
        raise HTTPException(status_code=400, detail="Email already registered")

    user_id = str(uuid.uuid4())
    password_hash = get_password_hash(req.password)
    execute(
        "INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)",
        [user_id, req.email, password_hash, req.name],
    )
    return RegisterResponse(user_id=user_id)


@app.post("/auth/login", response_model=LoginResponse)
async def auth_login(req: LoginRequest):
    row = fetch_one(
        "SELECT id, email, name, password_hash FROM users WHERE email = ?",
        [req.email],
    )
    if not row or not verify_password(req.password, row["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    token = create_access_token(row["id"])
    return LoginResponse(access_token=token, refresh_token="")


@app.get("/auth/me", response_model=MeResponse)
async def auth_me(user=Depends(current_user_full)):
    return MeResponse(
        id=user["id"],
        email=user.get("email", ""),
        name=user.get("name", ""),
        portal_user_id=user.get("portal_user_id", ""),
        full_name=user.get("full_name", ""),
        avatar_url=user.get("avatar_url", ""),
    )


# ── PYQ: list courses ─────────────────────────────────────────────

@app.get("/pyq")
async def pyq_list_courses(user_id: str = Depends(current_user)):
    rows = query(
        """SELECT c.id, c.name, c.code,
                  (SELECT COUNT(*) FROM pyq_papers p WHERE p.course_id = c.id) AS papers,
                  (SELECT COUNT(*) FROM questions q
                   JOIN pyq_papers p2 ON q.pyq_paper_id = p2.id
                   WHERE p2.course_id = c.id) AS questions
           FROM courses c
           WHERE c.user_id = ? AND c.id NOT LIKE 'portal-sync-%'
           ORDER BY c.created_at DESC""",
        [user_id],
    )
    courses = []
    for r in rows:
        courses.append({
            "id": r[0],
            "name": r[1],
            "code": r[2] or "",
            "papers": r[3] or 0,
            "questions": r[4] or 0,
        })
    return {"courses": courses}


# ── PYQ upload models ─────────────────────────────────────────────

class UploadQuestion(BaseModel):
    question_text: str
    marks: int = 0
    topic_name: str = ""


class UploadRequest(BaseModel):
    course_name: str = Field(..., max_length=120)
    course_code: str = Field(default="", max_length=32)
    title: str = Field(default="", max_length=200)
    year: int = 0
    exam_type: str = Field(default="", max_length=40)
    questions: list[UploadQuestion] = []

    @validator("course_name")
    def _name_not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("course_name is required")
        return v.strip()


class UploadResponse(BaseModel):
    course_id: str
    paper_id: str
    questions_added: int
    topics_created: int


@app.post("/pyq/upload", response_model=UploadResponse)
async def pyq_upload(req: UploadRequest, user_id: str = Depends(current_user)):
    course_name = req.course_name.strip()
    if not req.questions:
        raise HTTPException(status_code=400, detail="at least one question is required")
    for i, q in enumerate(req.questions):
        if not q.question_text or not q.question_text.strip():
            raise HTTPException(status_code=400, detail=f"question {i+1}: question_text is required")
        if q.marks < 0:
            raise HTTPException(status_code=400, detail=f"question {i+1}: marks cannot be negative")
    if req.year != 0 and not (1950 <= req.year <= 2100):
        raise HTTPException(status_code=400, detail="year must be between 1950 and 2100")

    # 1. Find or create course
    row = fetch_one(
        "SELECT id FROM courses WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
        [user_id, course_name],
    )
    if row:
        course_id = row["id"]
    else:
        course_id = str(uuid.uuid4())
        execute(
            "INSERT INTO courses (id, user_id, code, name) VALUES (?, ?, ?, ?)",
            [course_id, user_id, req.course_code.strip(), course_name],
        )

    # 2. Ensure syllabus exists
    row = fetch_one("SELECT id FROM syllabi WHERE course_id = ? LIMIT 1", [course_id])
    if row:
        syllabus_id = row["id"]
    else:
        syllabus_id = str(uuid.uuid4())
        execute(
            "INSERT INTO syllabi (id, course_id, unit_name, unit_order) VALUES (?, ?, 'General', 0)",
            [syllabus_id, course_id],
        )

    # 3. Resolve/create topics for questions with topic_name
    topics_created = 0
    topic_ids: list[Optional[str]] = []
    topic_cache: dict[str, str] = {}
    for q in req.questions:
        name = q.topic_name.strip()
        if not name:
            topic_ids.append(None)
            continue
        key = name.lower()
        if key in topic_cache:
            topic_ids.append(topic_cache[key])
            continue
        row = fetch_one(
            "SELECT id FROM topics WHERE syllabus_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
            [syllabus_id, name],
        )
        if row:
            topic_id = row["id"]
        else:
            topic_id = str(uuid.uuid4())
            execute(
                "INSERT INTO topics (id, syllabus_id, name) VALUES (?, ?, ?)",
                [topic_id, syllabus_id, name],
            )
            topics_created += 1
        topic_cache[key] = topic_id
        topic_ids.append(topic_id)

    # 4. Insert paper
    paper_id = str(uuid.uuid4())
    total_marks = sum(q.marks for q in req.questions)
    title = req.title.strip() if req.title.strip() else f"{course_name} {req.year}"
    execute(
        "INSERT INTO pyq_papers (id, course_id, title, year, exam_type, total_marks) VALUES (?, ?, ?, ?, ?, ?)",
        [paper_id, course_id, title, req.year, req.exam_type.strip(), total_marks],
    )

    # 5. Insert questions
    for i, q in enumerate(req.questions):
        qid = str(uuid.uuid4())
        if topic_ids[i]:
            execute(
                "INSERT INTO questions (id, pyq_paper_id, topic_id, question_text, marks, year_seen) VALUES (?, ?, ?, ?, ?, ?)",
                [qid, paper_id, topic_ids[i], q.question_text.strip(), q.marks, req.year],
            )
        else:
            execute(
                "INSERT INTO questions (id, pyq_paper_id, question_text, marks, year_seen) VALUES (?, ?, ?, ?, ?)",
                [qid, paper_id, q.question_text.strip(), q.marks, req.year],
            )

    # 6. Refresh pyq_count
    execute(
        "UPDATE topics SET pyq_count = (SELECT COUNT(*) FROM questions WHERE topic_id = topics.id) WHERE syllabus_id = ?",
        [syllabus_id],
    )

    return UploadResponse(
        course_id=course_id,
        paper_id=paper_id,
        questions_added=len(req.questions),
        topics_created=topics_created,
    )


# ── PYQ syllabus upload ───────────────────────────────────────────

class SyllabusTopic(BaseModel):
    name: str
    unit_order: int = 0


class UploadSyllabusRequest(BaseModel):
    course_name: str = Field(..., max_length=120)
    course_code: str = Field(default="", max_length=32)
    topics: list[SyllabusTopic] = []

    @validator("course_name")
    def _name_not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("course_name is required")
        return v.strip()

    @validator("topics")
    def _topics_not_empty(cls, v):
        if not v:
            raise ValueError("at least one syllabus topic is required")
        return v


class UploadSyllabusResponse(BaseModel):
    course_id: str
    syllabus_id: str
    topics_created: int


@app.post("/pyq/syllabus", response_model=UploadSyllabusResponse)
async def pyq_upload_syllabus(req: UploadSyllabusRequest, user_id: str = Depends(current_user)):
    course_name = req.course_name.strip()
    if not course_name:
        raise HTTPException(status_code=400, detail="course_name is required")

    row = fetch_one(
        "SELECT id FROM courses WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
        [user_id, course_name],
    )
    if row:
        course_id = row["id"]
    else:
        course_id = str(uuid.uuid4())
        execute(
            "INSERT INTO courses (id, user_id, code, name) VALUES (?, ?, ?, ?)",
            [course_id, user_id, req.course_code.strip(), course_name],
        )

    row = fetch_one("SELECT id FROM syllabi WHERE course_id = ? LIMIT 1", [course_id])
    if row:
        syllabus_id = row["id"]
    else:
        syllabus_id = str(uuid.uuid4())
        execute(
            "INSERT INTO syllabi (id, course_id, unit_name, unit_order) VALUES (?, ?, 'General', 0)",
            [syllabus_id, course_id],
        )

    topics_created = 0
    for topic in req.topics:
        name = topic.name.strip()
        if not name:
            continue
        row = fetch_one(
            "SELECT id FROM topics WHERE syllabus_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
            [syllabus_id, name],
        )
        if not row:
            execute(
                "INSERT INTO topics (id, syllabus_id, name, pyq_count) VALUES (?, ?, ?, 0)",
                [str(uuid.uuid4()), syllabus_id, name],
            )
            topics_created += 1

    return UploadSyllabusResponse(
        course_id=course_id,
        syllabus_id=syllabus_id,
        topics_created=topics_created,
    )


# ── PYQ: topics likelihood ────────────────────────────────────────

class TopicLikelihood(BaseModel):
    topic_id: Optional[str]
    topic_name: str
    syllabus_covered: bool
    pyq_count: int
    year_weights: list[tuple[int, int]]
    likelihood: float


class TopicsResponse(BaseModel):
    course_id: str
    course_name: str
    current_year: int
    topics: list[TopicLikelihood]


@app.get("/pyq/topics/{course_id}", response_model=TopicsResponse)
async def pyq_topics_likelihood(course_id: str, user_id: str = Depends(current_user)):
    row = fetch_one(
        "SELECT name FROM courses WHERE id = ? AND user_id = ? LIMIT 1",
        [course_id, user_id],
    )
    if not row:
        raise HTTPException(status_code=404, detail="course not found")
    course_name = row["name"]

    topic_rows = query(
        "SELECT id, name FROM topics WHERE syllabus_id = "
        "(SELECT id FROM syllabi WHERE course_id = ? LIMIT 1) ORDER BY name",
        [course_id],
    )

    current_year = datetime.now(timezone.utc).year
    topics_out: list[TopicLikelihood] = []
    for tr in topic_rows:
        tid = tr[0]
        tname = tr[1]
        # PYQ count
        count_rows = query(
            "SELECT COUNT(*) FROM questions q JOIN pyq_papers p ON q.pyq_paper_id = p.id "
            "WHERE q.topic_id = ? AND p.course_id = ?",
            [tid, course_id],
        )
        pyq_count = count_rows[0][0] if count_rows else 0

        # Year weights
        yr_rows = query(
            "SELECT q.year_seen, COUNT(*) FROM questions q JOIN pyq_papers p ON q.pyq_paper_id = p.id "
            "WHERE q.topic_id = ? AND p.course_id = ? GROUP BY q.year_seen ORDER BY q.year_seen DESC",
            [tid, course_id],
        )
        year_weights = [(int(y[0]), int(y[1])) for y in yr_rows if y[0] is not None]

        likelihood = 0.6 if pyq_count > 0 else 0.1
        for year, count in year_weights:
            if year >= current_year - 2:
                likelihood += 0.15 * count
        likelihood = min(likelihood, 1.0)

        topics_out.append(TopicLikelihood(
            topic_id=tid,
            topic_name=tname,
            syllabus_covered=True,
            pyq_count=int(pyq_count),
            year_weights=year_weights,
            likelihood=likelihood,
        ))

    return TopicsResponse(
        course_id=course_id,
        course_name=course_name,
        current_year=current_year,
        topics=topics_out,
    )


# ── PYQ: course detail ────────────────────────────────────────────

class PaperSummary(BaseModel):
    id: str
    title: str
    year: int
    exam_type: str
    total_marks: int
    question_count: int


class QuestionRow(BaseModel):
    id: str
    question_text: str
    marks: int
    year_seen: int
    topic_name: str


class TopicInsight(BaseModel):
    topic_id: Optional[str]
    topic_name: str
    question_count: int
    total_marks: int
    year_weights: list[tuple[int, int]]
    likelihood: float
    syllabus_covered: bool


class CourseInfo(BaseModel):
    id: str
    name: str
    code: str


class CourseDetailResponse(BaseModel):
    course: CourseInfo
    papers: list[PaperSummary]
    questions: list[QuestionRow]
    topics: list[TopicInsight]


@app.get("/pyq/{course_id}", response_model=CourseDetailResponse)
async def pyq_course_detail(course_id: str, user_id: str = Depends(current_user)):
    row = fetch_one(
        "SELECT id, name, code FROM courses WHERE id = ? AND user_id = ?",
        [course_id, user_id],
    )
    if not row:
        raise HTTPException(status_code=404, detail=f"course '{course_id}' not found")
    course = CourseInfo(id=row["id"], name=row["name"], code=row["code"] or "")

    # Papers
    paper_rows = query(
        "SELECT p.id, p.title, p.year, p.exam_type, p.total_marks, "
        "(SELECT COUNT(*) FROM questions q WHERE q.pyq_paper_id = p.id) "
        "FROM pyq_papers p WHERE p.course_id = ? ORDER BY p.year DESC, p.created_at DESC",
        [course_id],
    )
    papers = [
        PaperSummary(
            id=pr[0], title=pr[1], year=int(pr[2] or 0), exam_type=pr[3] or "",
            total_marks=int(pr[4] or 0), question_count=int(pr[5] or 0),
        )
        for pr in paper_rows
    ]

    # Questions with topic names
    qrows = query(
        "SELECT q.id, q.question_text, q.marks, q.year_seen, COALESCE(t.name, ''), COALESCE(q.topic_id, '') "
        "FROM questions q JOIN pyq_papers p ON q.pyq_paper_id = p.id "
        "LEFT JOIN topics t ON q.topic_id = t.id WHERE p.course_id = ? "
        "ORDER BY q.year_seen DESC, q.created_at DESC",
        [course_id],
    )
    questions = []
    topic_names_map: dict[str, str] = {}
    for qr in qrows:
        qid, qtext, marks, year_seen, tname, tid_raw = qr
        if tid_raw:
            topic_names_map[tid_raw] = tname
        questions.append(QuestionRow(
            id=qid, question_text=qtext, marks=int(marks or 0),
            year_seen=int(year_seen or 0), topic_name=tname or "",
        ))

    # Build topic insights (simple clustering equivalent)
    topic_agg: dict[str, dict] = {}
    for q in questions:
        tid = q.topic_name  # key by name for aggregation
        if tid not in topic_agg:
            topic_agg[tid] = {
                "topic_name": tid,
                "question_count": 0,
                "total_marks": 0,
                "year_weights": {},
            }
        topic_agg[tid]["question_count"] += 1
        topic_agg[tid]["total_marks"] += q.marks
        topic_agg[tid]["year_weights"][q.year_seen] = topic_agg[tid]["year_weights"].get(q.year_seen, 0) + 1

    current_year = datetime.now(timezone.utc).year
    topics_out: list[TopicInsight] = []
    covered_ids = set()
    for tname, agg in topic_agg.items():
        yw = sorted(agg["year_weights"].items(), reverse=True)
        likelihood = 0.6 if agg["question_count"] > 0 else 0.1
        for year, count in yw:
            if year >= current_year - 2:
                likelihood += 0.15 * count
        likelihood = min(likelihood, 1.0)
        topics_out.append(TopicInsight(
            topic_id=None,
            topic_name=tname,
            question_count=agg["question_count"],
            total_marks=agg["total_marks"],
            year_weights=[(int(y), int(c)) for y, c in yw],
            likelihood=likelihood,
            syllabus_covered=False,
        ))

    # Add syllabus topics with 0 questions
    syllabus_rows = query(
        "SELECT t.id, t.name FROM topics t JOIN syllabi s ON t.syllabus_id = s.id WHERE s.course_id = ? ORDER BY t.name",
        [course_id],
    )
    existing_names = {t.topic_name for t in topics_out}
    for sr in syllabus_rows:
        tid, tname = sr[0], sr[1]
        if tname not in existing_names:
            topics_out.append(TopicInsight(
                topic_id=tid,
                topic_name=tname,
                question_count=0,
                total_marks=0,
                year_weights=[],
                likelihood=0.1,
                syllabus_covered=True,
            ))

    return CourseDetailResponse(
        course=course,
        papers=papers,
        questions=questions,
        topics=topics_out,
    )


# ── PYQ: upload-file (AI vision extraction) ───────────────────────

class UploadFileRequest(BaseModel):
    course_name: str = Field(..., max_length=120)
    course_code: str = Field(default="", max_length=32)
    title: str = Field(default="", max_length=200)
    year: int = 0
    exam_type: str = Field(default="", max_length=40)
    file_name: str = Field(..., max_length=200)
    content_type: str = Field(default="")
    data_base64: str

    @validator("course_name")
    def _name_not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("course_name is required")
        return v.strip()

    @validator("data_base64")
    def _data_not_empty(cls, v):
        if not v:
            raise ValueError("data_base64 is required")
        return v


def _decode_upload(file_name: str, content_type: str, data_base64: str):
    try:
        raw = base64.b64decode(data_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"invalid base64: {exc}")
    kind = content_type.lower() if content_type else ""
    if not kind:
        ext = os.path.splitext(file_name)[1].lower()
        if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff"):
            kind = "image/" + ext.lstrip(".")
        elif ext == ".pdf":
            kind = "application/pdf"
        elif ext in (".txt", ".md"):
            kind = "text/plain"
        else:
            kind = "application/octet-stream"
    return raw, kind


def _extract_pdf_text(raw: bytes) -> str:
    """Extract embedded text from a PDF using pypdf (no OCR — scanned PDFs return '')."""
    try:
        import io
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(raw))
        parts = []
        for page in reader.pages:
            try:
                parts.append(page.extract_text() or "")
            except Exception:
                continue
        return "\n".join(p for p in parts if p).strip()
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Could not read that PDF: {exc}")


def _parse_paper_text(text: str, known_topics: list[str]):
    """Very lightweight question parser: split on numbered lines."""
    import re
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    questions = []
    current = None
    for ln in lines:
        m = re.match(r'^(?:Q|Question)?\s*(\d+)[\.\:\)]\s*(.*)', ln, re.IGNORECASE)
        if m:
            if current:
                questions.append(current)
            current = {
                "question_text": m.group(2).strip(),
                "marks": 0,
                "topic_name": "",
            }
        elif current:
            current["question_text"] += " " + ln
    if current:
        questions.append(current)
    # Try to extract marks from trailing "(10 marks)" etc.
    for q in questions:
        m = re.search(r'\((\d+)\s*marks?\)', q["question_text"], re.IGNORECASE)
        if m:
            q["marks"] = int(m.group(1))
    return questions


@app.post("/pyq/upload-file", response_model=UploadResponse)
async def pyq_upload_file(req: UploadFileRequest, user_id: str = Depends(current_user)):
    raw, kind = _decode_upload(req.file_name, req.content_type, req.data_base64)

    # Known topics for auto-tagging — fetched first so the vision model can
    # assign questions directly to the user's syllabus topics.
    known_topics = []
    try:
        krows = query(
            "SELECT t.name FROM topics t JOIN syllabi s ON t.syllabus_id = s.id "
            "JOIN courses c ON s.course_id = c.id WHERE c.user_id = ? AND c.name = ? COLLATE NOCASE",
            [user_id, req.course_name.strip()],
        )
        known_topics = [r[0] for r in krows if r[0]]
    except Exception:
        pass

    if kind.startswith("image/"):
        # One vision-LLM call reads the image and returns structured questions.
        try:
            parsed = await asyncio.wait_for(
                asyncio.to_thread(extract_questions_from_image, raw, kind, known_topics),
                timeout=_VISION_CALL_TIMEOUT,
            )
        except (VisionUnavailable, asyncio.TimeoutError) as exc:
            logger.warning("Vision extraction unavailable: %s", exc)
            raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
        except Exception as exc:
            logger.warning("Vision extraction failed: %s", exc)
            raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
    elif kind == "text/plain":
        extracted_text = raw.decode("utf-8", errors="replace")
        if not extracted_text.strip():
            raise HTTPException(status_code=422, detail="No text could be extracted from the file")
        parsed = _parse_paper_text(extracted_text, known_topics)
    elif kind == "application/pdf":
        extracted_text = _extract_pdf_text(raw)
        if not extracted_text:
            raise HTTPException(
                status_code=422,
                detail="Could not extract text from this PDF — it has no embedded text (scanned image). Upload clear photos of the pages instead.",
            )
        parsed = _parse_paper_text(extracted_text, known_topics)
    else:
        raise HTTPException(status_code=400, detail="unsupported file type")

    if not parsed:
        raise HTTPException(
            status_code=422,
            detail="No exam questions could be detected in that file. Try a clearer photo, numbered lines like 'Q1. ... (10 marks)', or add manually.",
        )

    year = req.year if 1950 <= req.year <= 2100 else datetime.now(timezone.utc).year

    forward = UploadRequest(
        course_name=req.course_name,
        course_code=req.course_code,
        title=req.title.strip() if req.title.strip() else req.file_name,
        year=year,
        exam_type=req.exam_type.strip() if req.exam_type.strip() else "final",
        questions=[
            UploadQuestion(
                question_text=q["question_text"],
                marks=q["marks"],
                topic_name=q["topic_name"],
            )
            for q in parsed
        ],
    )
    return await pyq_upload(forward, user_id)


# ── PYQ: upload-files (parallel vision extraction) ─────────────────

class UploadFileItem(BaseModel):
    file_name: str = Field(..., max_length=200)
    content_type: str = Field(default="")
    data_base64: str


class UploadFilesRequest(BaseModel):
    course_name: str = Field(..., max_length=120)
    course_code: str = Field(default="", max_length=32)
    title: str = Field(default="", max_length=200)
    year: int = 0
    exam_type: str = Field(default="", max_length=40)
    files: list[UploadFileItem] = Field(..., min_length=1, max_length=10)


@app.post("/pyq/upload-files", response_model=UploadResponse)
async def pyq_upload_files(req: UploadFilesRequest, user_id: str = Depends(current_user)):
    """Extract questions from multiple paper images in parallel and combine them into one paper.

    Each image is read concurrently via asyncio.gather so total wall-clock time
    is close to the slowest single image rather than the sum.
    """
    # Known topics for auto-tagging — fetched first so the vision model can
    # assign questions directly to the user's syllabus topics.
    known_topics = []
    try:
        krows = query(
            "SELECT t.name FROM topics t JOIN syllabi s ON t.syllabus_id = s.id "
            "JOIN courses c ON s.course_id = c.id WHERE c.user_id = ? AND c.name = ? COLLATE NOCASE",
            [user_id, req.course_name.strip()],
        )
        known_topics = [r[0] for r in krows if r[0]]
    except Exception:
        pass

    async def extract_one(item: UploadFileItem) -> list[dict]:
        raw, kind = _decode_upload(item.file_name, item.content_type, item.data_base64)
        if kind.startswith("image/"):
            try:
                return await asyncio.wait_for(
                    asyncio.to_thread(extract_questions_from_image, raw, kind, known_topics),
                    timeout=_VISION_CALL_TIMEOUT,
                )
            except Exception as exc:
                logger.warning("Vision extraction failed for %s: %s", item.file_name, exc)
                raise VisionUnavailable(str(exc)) from exc
        if kind == "application/pdf":
            text = _extract_pdf_text(raw)
            return _parse_paper_text(text, known_topics) if text else []
        if kind == "text/plain":
            text = raw.decode("utf-8", errors="replace")
            return _parse_paper_text(text, known_topics) if text.strip() else []
        return []

    results = await asyncio.gather(
        *[extract_one(item) for item in req.files], return_exceptions=True
    )
    ok_pages = [r for r in results if isinstance(r, list)]
    if not ok_pages:
        # Every page failed (providers busy/down) — friendly error.
        raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)

    # Merge pages, dropping exact duplicates (e.g. a header repeated across pages).
    parsed: list[dict] = []
    seen: set[str] = set()
    for page in ok_pages:
        for q in page:
            key = " ".join(q["question_text"].lower().split())
            if key in seen:
                continue
            seen.add(key)
            parsed.append(q)

    if not parsed:
        raise HTTPException(
            status_code=422,
            detail="No exam questions could be detected in those files. Try clearer photos, numbered lines like 'Q1. ... (10 marks)', or add manually.",
        )

    year = req.year if 1950 <= req.year <= 2100 else datetime.now(timezone.utc).year

    forward = UploadRequest(
        course_name=req.course_name,
        course_code=req.course_code,
        title=req.title.strip() if req.title.strip() else "pages",
        year=year,
        exam_type=req.exam_type.strip() if req.exam_type.strip() else "final",
        questions=[
            UploadQuestion(
                question_text=q["question_text"],
                marks=q["marks"],
                topic_name=q["topic_name"],
            )
            for q in parsed
        ],
    )
    return await pyq_upload(forward, user_id)


# ── PYQ: syllabus-file (AI vision extraction) ─────────────────────

class UploadSyllabusFileRequest(BaseModel):
    course_name: str = Field(..., max_length=120)
    course_code: str = Field(default="", max_length=32)
    file_name: str = Field(..., max_length=200)
    content_type: str = Field(default="")
    data_base64: str

    @validator("course_name")
    def _name_not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("course_name is required")
        return v.strip()

    @validator("data_base64")
    def _data_not_empty(cls, v):
        if not v:
            raise ValueError("data_base64 is required")
        return v


def _parse_syllabus_text(text: str):
    import re
    topics = []
    for ln in text.splitlines():
        ln = ln.strip(" -•\t")
        if not ln:
            continue
        # split on commas or semicolons
        for part in re.split(r'[,;]', ln):
            part = part.strip()
            if part:
                topics.append({"name": part, "unit_order": 0})
    return topics


@app.post("/pyq/syllabus-file", response_model=UploadSyllabusResponse)
async def pyq_upload_syllabus_file(req: UploadSyllabusFileRequest, user_id: str = Depends(current_user)):
    raw, kind = _decode_upload(req.file_name, req.content_type, req.data_base64)

    if kind.startswith("image/"):
        # One vision-LLM call reads the syllabus image and returns structured topics.
        try:
            parsed = await asyncio.wait_for(
                asyncio.to_thread(extract_topics_from_image, raw, kind),
                timeout=_VISION_CALL_TIMEOUT,
            )
        except (VisionUnavailable, asyncio.TimeoutError) as exc:
            logger.warning("Vision extraction unavailable: %s", exc)
            raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
        except Exception as exc:
            logger.warning("Vision extraction failed: %s", exc)
            raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
    elif kind == "text/plain":
        extracted_text = raw.decode("utf-8", errors="replace")
        if not extracted_text.strip():
            raise HTTPException(status_code=422, detail="No text could be extracted from the file")
        parsed = _parse_syllabus_text(extracted_text)
    elif kind == "application/pdf":
        extracted_text = _extract_pdf_text(raw)
        if not extracted_text:
            raise HTTPException(
                status_code=422,
                detail="Could not extract text from this PDF — it has no embedded text (scanned image). Upload clear photos of the pages instead.",
            )
        parsed = _parse_syllabus_text(extracted_text)
    else:
        raise HTTPException(status_code=400, detail="unsupported file type")

    if not parsed:
        raise HTTPException(
            status_code=422,
            detail="No syllabus topics could be detected in that file. Try a clearer photo or comma-/line-separated topics.",
        )

    forward = UploadSyllabusRequest(
        course_name=req.course_name,
        course_code=req.course_code,
        topics=[
            SyllabusTopic(name=p["name"], unit_order=p["unit_order"])
            for p in parsed
        ],
    )
    return await pyq_upload_syllabus(forward, user_id)


# ── PYQ: batch-upload (syllabus + multiple papers, AI vision) ─────

class BatchPaper(BaseModel):
    file_name: str = Field(..., max_length=200)
    content_type: str = Field(default="")
    data_base64: str
    title: str = Field(default="", max_length=200)
    year: int = 0
    exam_type: str = Field(default="", max_length=40)

    @validator("file_name")
    def _file_not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("paper file_name is required")
        return v.strip()

    @validator("data_base64")
    def _data_not_empty(cls, v):
        if not v:
            raise ValueError("data_base64 is required")
        return v


class BatchUploadRequest(BaseModel):
    course_name: str = Field(..., max_length=120)
    course_code: str = Field(default="", max_length=32)
    papers: list[BatchPaper] = Field(..., min_length=1, max_length=10)
    year: int = 0
    exam_type: str = Field(default="", max_length=40)
    syllabus_file_name: str = Field(..., max_length=200)
    syllabus_content_type: str = Field(default="")
    syllabus_data_base64: str

    @validator("course_name")
    def _name_not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("course_name is required")
        return v.strip()

    @validator("syllabus_file_name")
    def _syllabus_file_not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("syllabus file_name is required")
        return v.strip()

    @validator("syllabus_data_base64")
    def _syllabus_data_not_empty(cls, v):
        if not v:
            raise ValueError("syllabus_data_base64 is required")
        return v


class BatchUploadResponse(BaseModel):
    course_id: str
    syllabus_id: str
    topics_created: int
    papers_created: int
    questions_added: int


@app.post("/pyq/batch-upload", response_model=BatchUploadResponse)
async def pyq_batch_upload(req: BatchUploadRequest, user_id: str = Depends(current_user)):
    """Unified syllabus + multiple papers upload flow.

    Finds/creates the course and syllabus, reads the syllabus file into topics
    (AI vision for images), then reads each paper (AI vision for images) and
    inserts it with its questions tagged against the syllabus topics.
    """
    course_name = req.course_name.strip()
    if not course_name:
        raise HTTPException(status_code=400, detail="course_name is required")
    if not req.papers:
        raise HTTPException(status_code=400, detail="at least one paper is required")

    year = req.year if 1950 <= req.year <= 2100 else datetime.now(timezone.utc).year

    # 1. Find or create the course
    row = fetch_one(
        "SELECT id FROM courses WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
        [user_id, course_name],
    )
    if row:
        course_id = row["id"]
    else:
        course_id = str(uuid.uuid4())
        execute(
            "INSERT INTO courses (id, user_id, code, name) VALUES (?, ?, ?, ?)",
            [course_id, user_id, req.course_code.strip(), course_name],
        )

    # 2. Find or create a syllabus for the course
    row = fetch_one("SELECT id FROM syllabi WHERE course_id = ? LIMIT 1", [course_id])
    if row:
        syllabus_id = row["id"]
    else:
        syllabus_id = str(uuid.uuid4())
        execute(
            "INSERT INTO syllabi (id, course_id, unit_name, unit_order) VALUES (?, ?, 'General', 0)",
            [syllabus_id, course_id],
        )

    # 3. Read the syllabus file into topics (AI vision for images)
    raw, kind = _decode_upload(req.syllabus_file_name, req.syllabus_content_type, req.syllabus_data_base64)
    if kind.startswith("image/"):
        try:
            parsed_topics = await asyncio.wait_for(
                asyncio.to_thread(extract_topics_from_image, raw, kind),
                timeout=_VISION_CALL_TIMEOUT,
            )
        except (VisionUnavailable, asyncio.TimeoutError) as exc:
            logger.warning("Vision extraction unavailable: %s", exc)
            raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
        except Exception as exc:
            logger.warning("Vision extraction failed: %s", exc)
            raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
    elif kind == "text/plain":
        extracted_text = raw.decode("utf-8", errors="replace")
        if not extracted_text.strip():
            raise HTTPException(status_code=422, detail="No text could be extracted from the file")
        parsed_topics = _parse_syllabus_text(extracted_text)
    elif kind == "application/pdf":
        extracted_text = _extract_pdf_text(raw)
        if not extracted_text:
            raise HTTPException(
                status_code=422,
                detail="Could not extract text from this PDF — it has no embedded text (scanned image). Upload clear photos of the pages instead.",
            )
        parsed_topics = _parse_syllabus_text(extracted_text)
    else:
        raise HTTPException(status_code=400, detail="unsupported file type")

    if not parsed_topics:
        raise HTTPException(status_code=422, detail="No syllabus topics could be detected in the syllabus file.")

    # Upsert topics (dedupe case-insensitively, preserve order).
    topic_names: list[str] = []
    seen_lower: set[str] = set()
    topics_created = 0
    for t in parsed_topics:
        name = t["name"].strip()
        if not name:
            continue
        key = name.lower()
        if key in seen_lower:
            continue
        seen_lower.add(key)
        row = fetch_one(
            "SELECT id FROM topics WHERE syllabus_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
            [syllabus_id, name],
        )
        if not row:
            execute(
                "INSERT INTO topics (id, syllabus_id, name, pyq_count) VALUES (?, ?, ?, 0)",
                [str(uuid.uuid4()), syllabus_id, name],
            )
            topics_created += 1
        topic_names.append(name)

    # 4. Process each paper sequentially (to stay within AI rate limits).
    papers_created = 0
    questions_added = 0
    for paper in req.papers:
        file_name = paper.file_name.strip()
        if not file_name:
            continue
        raw, kind = _decode_upload(file_name, paper.content_type, paper.data_base64)
        if kind.startswith("image/"):
            try:
                parsed = await asyncio.wait_for(
                    asyncio.to_thread(extract_questions_from_image, raw, kind, topic_names),
                    timeout=_VISION_CALL_TIMEOUT,
                )
            except (VisionUnavailable, asyncio.TimeoutError) as exc:
                logger.warning("Vision extraction unavailable: %s", exc)
                raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
            except Exception as exc:
                logger.warning("Vision extraction failed: %s", exc)
                raise HTTPException(status_code=503, detail=_AI_BUSY_DETAIL)
        elif kind == "text/plain":
            extracted_text = raw.decode("utf-8", errors="replace")
            if not extracted_text.strip():
                continue
            parsed = _parse_paper_text(extracted_text, topic_names)
        elif kind == "application/pdf":
            extracted_text = _extract_pdf_text(raw)
            if not extracted_text:
                continue  # scanned PDF with no embedded text — skip this paper
            parsed = _parse_paper_text(extracted_text, topic_names)
        else:
            raise HTTPException(status_code=400, detail="unsupported file type")

        if not parsed:
            continue  # skip papers with no detectable questions

        paper_title = paper.title.strip() if paper.title.strip() else file_name
        paper_year = paper.year if 1950 <= paper.year <= 2100 else year
        exam_type = paper.exam_type.strip() if paper.exam_type.strip() else (
            req.exam_type.strip() if req.exam_type.strip() else "final"
        )

        paper_id = str(uuid.uuid4())
        total_marks = sum(q["marks"] for q in parsed)
        execute(
            "INSERT INTO pyq_papers (id, course_id, title, year, exam_type, total_marks) VALUES (?, ?, ?, ?, ?, ?)",
            [paper_id, course_id, paper_title, paper_year, exam_type, total_marks],
        )
        papers_created += 1

        # Tag each question against the syllabus topics (create missing topics).
        for q in parsed:
            qid = str(uuid.uuid4())
            tname = (q.get("topic_name") or "").strip()
            topic_id = None
            if tname:
                row = fetch_one(
                    "SELECT id FROM topics WHERE syllabus_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
                    [syllabus_id, tname],
                )
                if row:
                    topic_id = row["id"]
                else:
                    topic_id = str(uuid.uuid4())
                    execute(
                        "INSERT INTO topics (id, syllabus_id, name, pyq_count) VALUES (?, ?, ?, 0)",
                        [topic_id, syllabus_id, tname],
                    )
            if topic_id:
                execute(
                    "INSERT INTO questions (id, pyq_paper_id, topic_id, question_text, marks, year_seen) VALUES (?, ?, ?, ?, ?, ?)",
                    [qid, paper_id, topic_id, q["question_text"].strip(), q["marks"], paper_year],
                )
            else:
                execute(
                    "INSERT INTO questions (id, pyq_paper_id, question_text, marks, year_seen) VALUES (?, ?, ?, ?, ?)",
                    [qid, paper_id, q["question_text"].strip(), q["marks"], paper_year],
                )
            questions_added += 1

    if papers_created == 0:
        raise HTTPException(status_code=422, detail="No papers with detectable questions were uploaded.")

    # Refresh topic counts.
    execute(
        "UPDATE topics SET pyq_count = (SELECT COUNT(*) FROM questions WHERE topic_id = topics.id) WHERE syllabus_id = ?",
        [syllabus_id],
    )

    return BatchUploadResponse(
        course_id=course_id,
        syllabus_id=syllabus_id,
        topics_created=topics_created,
        papers_created=papers_created,
        questions_added=questions_added,
    )


# ── PYQ: AI topic summary ─────────────────────────────────────────

class TopicSummaryRequest(BaseModel):
    topic_name: str = Field(..., max_length=2000)
    context: str = Field(..., max_length=5000)


class TopicSummaryResponse(BaseModel):
    summary: str


@app.post("/pyq/ai-topic-summary", response_model=TopicSummaryResponse)
async def pyq_ai_topic_summary(req: TopicSummaryRequest):
    topic_name = req.topic_name.strip()
    context = req.context.strip()
    if not topic_name or not context:
        raise HTTPException(status_code=400, detail="topic_name and context are required")

    or_key = openrouter_api_key()
    gm_key = gemini_api_key()

    if not or_key and not gm_key:
        return TopicSummaryResponse(
            summary="AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI topic summaries."
        )

    prompt = (
        f'Summarize the topic "{topic_name}" for a student exam prep context. '
        f"PYQ context: {context}. Keep it concise, exam-focused, and highlight key concepts. "
        'Return ONLY JSON: {"summary": "concise topic summary text"}'
    )

    summary = None
    if or_key:
        try:
            import requests as _requests
            resp = _requests.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={"Authorization": f"Bearer {or_key}", "Content-Type": "application/json"},
                json={
                    "model": "openrouter/free",
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0,
                    "max_tokens": 500,
                },
                timeout=30,
            )
            resp.raise_for_status()
            data = resp.json()
            content = data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
            import json as _json
            try:
                obj = _json.loads(content)
                summary = obj.get("summary")
            except Exception:
                summary = content
        except Exception as exc:
            logger.warning(f"OpenRouter topic summary failed: {exc}")

    if not summary and gm_key:
        try:
            content = generate_text(
                prompt, gm_key, temperature=0, max_output_tokens=500, json_mode=True
            ).strip()
            import json as _json
            try:
                obj = _json.loads(content)
                summary = obj.get("summary")
            except Exception:
                summary = content
        except Exception as exc:
            logger.warning(f"Gemini topic summary failed: {exc}")

    if not summary:
        summary = "Could not generate AI topic summary. Please try again later."

    return TopicSummaryResponse(summary=summary)


# ── PYQ: AI mock paper ────────────────────────────────────────────

class MockQuestion(BaseModel):
    question_text: str
    marks: int
    topic_name: str
    difficulty: str


class MockPaperRequest(BaseModel):
    course_name: str = Field(..., max_length=200)
    syllabus_topics: str = Field(..., max_length=5000)
    count: Optional[int] = 5


class MockPaperResponse(BaseModel):
    questions: list[MockQuestion]


@app.post("/pyq/ai-mock-paper", response_model=MockPaperResponse)
async def pyq_ai_mock_paper(req: MockPaperRequest):
    count = max(1, min(req.count or 5, 10))
    or_key = openrouter_api_key()
    gm_key = gemini_api_key()

    if not or_key and not gm_key:
        return MockPaperResponse(questions=[
            MockQuestion(
                question_text="AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI mock papers.",
                marks=0, topic_name="General", difficulty="easy",
            )
        ])

    prompt = (
        f"Generate {count} mock previous-year exam questions for the course \"{req.course_name.strip()}\". "
        f"Syllabus topics: {req.syllabus_topics.strip()}. "
        "Each question needs: question_text, marks (1-20), topic_name (from syllabus), difficulty (easy/medium/hard). "
        'Return ONLY JSON: {"questions": [{"question_text": "...", "marks": 10, "topic_name": "...", "difficulty": "..."}]}'
    )

    questions_out: list[MockQuestion] = []

    if or_key:
        try:
            import requests as _requests
            import json as _json
            resp = _requests.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={"Authorization": f"Bearer {or_key}", "Content-Type": "application/json"},
                json={
                    "model": "openrouter/free",
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0.7,
                    "max_tokens": 800,
                },
                timeout=30,
            )
            resp.raise_for_status()
            data = resp.json()
            content = data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
            try:
                obj = _json.loads(content)
                arr = obj.get("questions", [])
                for item in arr:
                    questions_out.append(MockQuestion(
                        question_text=item.get("question_text", ""),
                        marks=int(item.get("marks", 5)),
                        topic_name=item.get("topic_name", "General"),
                        difficulty=item.get("difficulty", "medium"),
                    ))
            except Exception:
                pass
        except Exception as exc:
            logger.warning(f"OpenRouter mock paper failed: {exc}")

    if not questions_out and gm_key:
        try:
            import json as _json
            content = generate_text(
                prompt, gm_key, temperature=0.7, max_output_tokens=800, json_mode=True
            ).strip()
            try:
                obj = _json.loads(content)
                arr = obj.get("questions", [])
                for item in arr:
                    questions_out.append(MockQuestion(
                        question_text=item.get("question_text", ""),
                        marks=int(item.get("marks", 5)),
                        topic_name=item.get("topic_name", "General"),
                        difficulty=item.get("difficulty", "medium"),
                    ))
            except Exception:
                pass
        except Exception as exc:
            logger.warning(f"Gemini mock paper failed: {exc}")

    return MockPaperResponse(questions=questions_out)


# ── Share links (minimal parity) ──────────────────────────────────

SHARE_TYPES = [
    "mock_paper", "gap_report", "streak_card", "resume", "portfolio",
    "opp_list", "campus_map", "guessr_challenge", "sprint_card",
    "viva_card", "toast_card", "quest_card", "pass_card", "gig_card",
    "cal_card", "portal_card",
]


class ShareCreateRequest(BaseModel):
    share_type: str
    payload: dict = {}
    expires_in_minutes: Optional[int] = None


class ShareCreateResponse(BaseModel):
    slug: str
    share_type: str


@app.post("/share", response_model=ShareCreateResponse)
async def share_create(req: ShareCreateRequest, user_id: str = Depends(current_user)):
    if req.share_type not in SHARE_TYPES:
        raise HTTPException(status_code=400, detail="invalid share_type")
    slug = str(uuid.uuid4())[:8]
    import json as _json
    execute(
        "INSERT INTO share_links (id, slug, user_id, share_type, payload, created_at, expires_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            str(uuid.uuid4()), slug, user_id, req.share_type,
            _json.dumps(req.payload),
            datetime.now(timezone.utc).isoformat(),
            None,
        ],
    )
    return ShareCreateResponse(slug=slug, share_type=req.share_type)


class ShareResponse(BaseModel):
    slug: str
    share_type: str
    payload: dict
    views: int


@app.get("/share/{slug}", response_model=ShareResponse)
async def share_get(slug: str):
    row = fetch_one(
        "SELECT slug, share_type, payload, views FROM share_links WHERE slug = ?",
        [slug],
    )
    if not row:
        raise HTTPException(status_code=404, detail="share not found")
    import json as _json
    payload = _json.loads(row["payload"]) if row["payload"] else {}
    return ShareResponse(
        slug=row["slug"], share_type=row["share_type"], payload=payload, views=row["views"] or 0,
    )


# ── Error handler ─────────────────────────────────────────────────

@app.exception_handler(Exception)
async def _unhandled(request, exc):
    logger.exception("Unhandled error")
    return JSONResponse(status_code=500, content={"error": "internal server error"})
