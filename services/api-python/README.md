# Campus Gear API — FastAPI

`app.main:app` is the HTTP service for Next.js and Expo. The independent Rust worker handles scheduled jobs. Keep the repository layout: `app/db.py` reads shared SQL from `services/api/migrations` during startup, checks existing columns before adding missing ones and preserves existing records. Do not replay unguarded `ALTER` statements manually.

## Local development

Use an isolated Python 3.12 environment, a local file database and no production credentials. From the repository root:

```bash
cd services/api-python
python -m pip install -r requirements-test.txt
python -m pip check
python -m unittest discover -s tests -t .
python -m uvicorn app.main:app --host 127.0.0.1 --port 8080
```

Development defaults to `file:./data/app.db` relative to the working directory. For custom settings, export environment variables or copy `.env.example` to `.env` locally and pass `--env-file .env` to Uvicorn. Never commit `.env`. Browse `http://localhost:8080/docs` for interactive documentation.

## Production configuration

Set `IDK_ENV=production`. Startup requires `DATABASE_URL`, a remote database token (`TURSO_AUTH_TOKEN` or `LIBSQL_AUTH_TOKEN` for Turso), `JWT_SECRET` and `PORTAL_CRED_KEY` (32 raw UTF-8 bytes or 64 hex digits). Retain the existing keys so signed tokens and encrypted credentials remain usable. Never switch Render to a local file database.

Passwords use bcrypt directly; new passwords must fit within 72 UTF-8 bytes. Send the seven-day HS256 access token in `Authorization: Bearer <token>`. Browser origins allowed by `app/http_policy.py` are `https://campus-gear.pages.dev`, `http://localhost:3000` and `http://localhost:3001`.

## Selected API endpoints

`/openapi.json` lists the registered operations. CUIMS login requires interactive verification; no scheduled job signs users in. Sharing a personal item requires an authenticated owner and a reference to a stored record.

### Health

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Check `status: ok`, `service: campusgear-api`, `runtime: fastapi`, `env` and `commit` (when `RENDER_GIT_COMMIT` is set). |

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

## PYQ uploads and AI

- `app/pyq_extract.py` parses UTF-8 text and embedded PDF text locally. Photos and content-bearing scanned PDFs go to providers. There is no local OCR engine in the API.
- `app/ai.py` tries OpenRouter (`OPENROUTER_API_KEY`) for both text and vision: `particle-ai/particle-1:free`, then `openrouter/free`. Override via `OPENROUTER_MODEL` and `OPENROUTER_FALLBACK_MODEL`. Gemini (`GEMINI_API_KEY`, optional `GEMINI_MODEL`) is the fallback. Provider availability and quotas vary. Keep keys server-side.
- `app/pyq_match.py` can fall back to keyword matching. This cannot replace vision for scans. If no papers are readable, check for HTTP 422 (content) or 503 (provider unavailable).
- File routes accept up to 25 MiB of JSON including base64 overhead, 7 MiB decoded per file and up to ten papers per batch. On partial success, retry only the indexed entries in `failures`; the successful papers are already stored.
- `PYQ_VISION_CONCURRENCY` defaults to 3 (max 4); `PYQ_MATCH_CONCURRENCY` defaults to 4 (max 8). Parallel work shares a deadline rather than starting a new timeout per question.

## Deployment and verification

Render builds `infra/docker/Dockerfile.api` on pushes to `master`. Both that file and `services/api-python/Dockerfile` require the **repository root** as build context. Both run non-root Uvicorn on Render's `PORT` (8080 by default). Do not override the startup command.

CI runs the production image with a disposable database. `scripts/smoke-deploy.js` is read-only by default; use `SMOKE_WRITES=1` only with disposable data. See the [deployment guide](../../infra/scripts/DEPLOYMENT.md) for automatic builds, live SHA verification and rollback.

## License

Internal project — Campus Gear.