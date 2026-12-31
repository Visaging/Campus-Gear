# Campus Gear API — FastAPI (Python port)

FastAPI-based Python API that replaces the Rust axum backend for Campus Gear. Serves the Next.js frontend (`apps/site`) with full route parity, JWT auth, PYQ (previous-year question) management, AI-vision paper/syllabus uploads via OpenRouter (particle-1 → openrouter/free) → Gemini fallback, and LLM topic matching via OpenRouter → Gemini → keyword fallback.

Designed to deploy on **Render free tier** with Docker, backed by **libSQL** (local SQLite file in dev; Turso remote in prod).

---

## Project structure

```
services/api-python/
├── Dockerfile                  # python:3.11-slim + uvicorn CMD (no OCR engine)
├── requirements.txt            # pinned Python dependencies
├── .env.example                # copy to .env and fill in
├── render.yaml                 # Render service definition (optional)
└── app/
    ├── __init__.py
    ├── main.py                 # FastAPI app, all routes, startup table creation
    ├── config.py               # env-based config with prod fail-fast
    ├── db.py                   # libSQL sync client wrapper (execute/query/fetch_one)
    ├── auth.py                 # bcrypt hashing, JWT HS256, auth dependencies
    ├── vision.py               # vision-LLM extraction: particle-1 → openrouter/free → Gemini
    └── llm.py                  # OpenRouter → Gemini → keyword topic matching
```

---

## Quick start (local dev)

```bash
cd services/api-python
cp .env.example .env
# edit .env — set IDK_ENV=development for local fallbacks
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8080
```

Visit `http://localhost:8080/docs` for the interactive Swagger UI and `http://localhost:8080/health` for a health check.

### Required `.env` for local dev

| Variable | Example (dev) | Notes |
|---|---|---|
| `IDK_ENV` | `development` | `production` enables fail-fast on missing secrets |
| `PORT` | `8080` | Render expects this port |
| `DATABASE_URL` | `file:local.db` | libSQL local file path for dev |
| `JWT_SECRET` | `dev-secret-change-me` | HS256 signing key |
| `PORTAL_CRED_KEY` | `dev-portal-key` | Portal credential encryption key |
| `OPENROUTER_API_KEY` | `` | LLM topic matching + primary vision extraction |
| `OPENROUTER_MODEL` | `particle-ai/particle-1` | Vision model for paper/syllabus photos (must accept image input; `particle-ai/particle-1:free` also works) |
| `OPENROUTER_FALLBACK_MODEL` | `openrouter/free` | Second OpenRouter attempt when the primary model fails (free-models router) |
| `GEMINI_API_KEY` | `` | fallback vision + LLM |
| `GEMINI_MODEL` | (optional) | Model override, tried first; built-in fallback chain `gemini-3.5-flash-lite → gemini-3.8-flash → gemini-3.6-flash → gemini-flash-latest` |

**Production:** `IDK_ENV=production` panics at startup if `JWT_SECRET`, `PORTAL_CRED_KEY`, or `DATABASE_URL` are missing.

---

## Database

On startup the app runs idempotent `CREATE TABLE IF NOT EXISTS` statements for:

- `users` — id, email, password_hash, name, branch, year, cgpa, skills, links, timestamps
- `courses` — id, user_id, code, name, branch, semester
- `syllabi` — id, course_id, unit_name, unit_order, topics, source_type
- `topics` — id, syllabus_id, name, pyq_count, weightage
- `pyq_papers` — id, course_id, title, year, semester, exam_type, file_path, ocr_text, total_marks
- `questions` — id, pyq_paper_id, topic_id, question_text, marks, year_seen, out_of_syllabus
- `share_links` — id, slug, user_id, share_type, payload, views, created_at, expires_at

Existing Rust SQL migrations (`services/api/migrations/001_*.sql` … `010_*.sql`) remain the source of truth for the Rust service; the Python app creates the same core tables idempotently on startup so both can coexist against the same libSQL database.

---

## API endpoints

### Health

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Returns `{"status": "ok", "service": "campusgear-api", "env": "..."}` |

### Auth

| Method | Path | Body | Description |
|---|---|---|---|
| `POST` | `/auth/register` | `{email, name, password}` | Create user, bcrypt hash password |
| `POST` | `/auth/login` | `{email, password}` | Verify password, return JWT access token |
| `GET` | `/auth/me` | `Authorization: Bearer <token>` | Return current user profile |

### PYQ (previous-year questions)

| Method | Path | Description |
|---|---|---|
| `GET` | `/pyq` | List user's courses with paper/question counts |
| `POST` | `/pyq/upload` | Manual paper + questions upload (JSON body) |
| `POST` | `/pyq/syllabus` | Syllabus topics upload (JSON body) |
| `GET` | `/pyq/topics/{course_id}` | Topic likelihood with PYQ counts & year weights |
| `GET` | `/pyq/{course_id}` | Course detail (papers, questions, topics) |
| `POST` | `/pyq/upload-file` | AI-vision paper upload from image (base64 JSON) |
| `POST` | `/pyq/upload-files` | AI-vision paper upload from multiple images in parallel |
| `POST` | `/pyq/syllabus-file` | AI-vision syllabus upload from image (base64 JSON) |
| `POST` | `/pyq/batch-upload` | Unified syllabus + multiple papers upload in one flow |
| `POST` | `/pyq/ai-topic-summary` | AI-generated topic summary |
| `POST` | `/pyq/ai-mock-paper` | AI-generated mock paper |

### Share links

| Method | Path | Description |
|---|---|---|
| `POST` | `/share` | Create a shareable link (slug → payload) |
| `GET` | `/share/{slug}` | Resolve a share link by slug |

Full request/response schemas are defined via Pydantic models in `app/main.py` and exposed in the Swagger UI at `/docs`.

---

## Vision extraction (particle-1 → openrouter/free → Gemini, no local OCR)

The upload pipeline lives in `app/vision.py`. There is **no local OCR engine** — a single vision-LLM call looks at the image and returns structured JSON directly:

1. **OpenRouter primary** — default model `particle-ai/particle-1` (accepts image input, override with `OPENROUTER_MODEL`). Asked for `{"questions": [{"question_text", "marks", "topic_name"}]}` for papers or `{"topics": [...]}` for syllabi.
2. **OpenRouter free router** — second attempt with `openrouter/free` (override with `OPENROUTER_FALLBACK_MODEL`), which routes the request to an available free model.
3. **Gemini vision** — fallback when both OpenRouter attempts fail, error, or return unparseable JSON. Walks the model chain (`GEMINI_MODEL` env if set → `gemini-3.5-flash-lite` → `gemini-3.8-flash` → `gemini-3.6-flash` → `gemini-flash-latest`) via direct REST (`x-goog-api-key` header): retired models (404) and rate limits fall through to the next model, auth errors (401/403) stop immediately. No SDK — plain `requests`.
4. **All failed** — endpoints return `503` with `detail: "High demand — the AI reader is overloaded right now. Please try again in a minute."`

```python
from app.vision import extract_questions_from_image, extract_topics_from_image

questions = extract_questions_from_image(image_bytes, "image/jpeg", known_topics)
topics = extract_topics_from_image(image_bytes, "image/png")
```

Known syllabus topics are passed into the prompt so questions are tagged straight onto the user's syllabus topics. Text files (`.txt`/`.md`) go through the lightweight regex parser. Text-based PDFs have their embedded text extracted with `pypdf` and go through the same regex parser; scanned PDFs (no embedded text) return a 422 asking for photos of the pages instead — there is no local OCR.

---

## LLM chain (OpenRouter → Gemini → keyword)

Topic matching lives in `app/llm.py`:

1. **OpenRouter** — primary LLM for matching syllabus topics to PYQ questions
2. **Gemini** — fallback if OpenRouter is unavailable or rate-limited
3. **Keyword fallback** — deterministic regex/keyword matching when both LLMs fail

Set `OPENROUTER_API_KEY` and `GEMINI_API_KEY` in `.env`. If neither is set, the keyword fallback handles topic matching gracefully.

---

## Authentication

- Passwords hashed with **bcrypt** via `passlib[bcrypt]`.
- JWTs signed **HS256** with `JWT_SECRET`, 7-day expiry.
- Clients send `Authorization: Bearer <token>` on protected routes.
- `current_user` dependency extracts `user_id` from the token; `current_user_full` fetches the full user row from the DB.

---

## Deployment to Render (free tier, Docker)

1. **Push this folder to GitHub** (`services/api-python/`).
2. **Create a new Web Service** on Render, connect the repo.
3. **Runtime:** Docker. Render will use `Dockerfile` in `services/api-python/`.
4. **Build command:** (none needed — Dockerfile handles it)
5. **Start command:** `uvicorn app.main:app --host 0.0.0.0 --port 8080` (already in Dockerfile CMD)
6. **Port:** `8080` (Render requirement)
7. **Environment variables** (add in Render dashboard):
   - `IDK_ENV=production`
   - `PORT=8080`
   - `DATABASE_URL` — libSQL/Turso remote URL (e.g. `libsql://<db>.turso.io`)
   - `JWT_SECRET` — strong random string
   - `PORTAL_CRED_KEY` — strong random string
   - `OPENROUTER_API_KEY` (optional)
   - `GEMINI_API_KEY` (optional)
   - `GEMINI_MODEL` (optional — tried before the built-in fallback chain `gemini-3.5-flash-lite → gemini-3.8-flash → gemini-3.6-flash → gemini-flash-latest`)

Render free tier: 512 MB RAM, 0.5 vCPU shared, sleeps after 15 min idle. Cold start on first request after sleep is expected.

### render.yaml (optional)

A `render.yaml` can be added at the repo root to define the service declaratively. See Render docs for the `webService` spec with `docker` runtime and env var bindings.

---

## Frontend integration

The Next.js frontend (`apps/site/lib/api.ts`) reads `NEXT_PUBLIC_API_BASE` and points to `https://campusgear-api.onrender.com`. After deploying, update that env var on Cloudflare Pages if the Render URL changes.

CORS is configured to allow all origins (`allow_origins=["*"]`) with credentials, since the JWT travels in the `Authorization` header.

---

## Verification checklist

- [ ] `pip install -r requirements.txt` succeeds
- [ ] `python -c "import app.main"` imports cleanly
- [ ] `GET /health` returns `{"status": "ok", ...}`
- [ ] Register → login → `/auth/me` round-trip works
- [ ] PYQ upload (`/pyq/upload`) persists course/paper/questions
- [ ] OCR upload (`/pyq/upload-file`) returns extracted text
- [ ] Topic likelihood (`/pyq/topics/{id}`) returns computed likelihoods
- [ ] Deploy to Render free tier; health check responds after cold start

---

## Parity with Rust axum API

All routes, request/response shapes, and DB tables mirror the existing Rust service (`services/api/src/`):

- `lib.rs` → `main.py` (route surface)
- `auth.rs` → `auth.py` (bcrypt + JWT)
- `config.rs` → `config.py` (env config)
- `pyq.rs` → `main.py` PYQ handlers
- `pyq_extract.rs` → `ocr.py` (OCR chain)
- `pyq_match.rs` → `llm.py` (topic matching)
- `share.rs` → `main.py` share-link handlers
- Migrations `001`–`010` → idempotent startup `CREATE TABLE IF NOT EXISTS`

No existing frontend or Rust functionality is broken by this port; the Python service is an additional deployment target.

---

## License

Internal project — Campus Gear.