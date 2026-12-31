# Deployment & operations notes

Companion to `infra/scripts/.env.example`. Never commit `.env` or real secrets.

## Phase C — card-free deployment (Render + Turso + GitHub Actions + Cloudflare Pages)

Oracle Cloud is paused on card verification / Mumbai capacity, so this is the active
deployment path. It needs no credit card and no local Docker/CLI tools — everything below
is done from the Render, Turso, GitHub and Cloudflare dashboards.

| Component | Service | Notes |
|---|---|---|
| API | Render free Web Service (Docker) | 750 h/mo, sleeps after 15 min idle; HTTPS automatic |
| Database | Turso free, Mumbai `aws-ap-south-1` | Remote libSQL; API and worker share it |
| Scheduled jobs | GitHub Actions `worker.yml` | Existing cron + manual `workflow_dispatch` |
| Site | Cloudflare Pages static export | 500 builds/mo; output `apps/site/out` |
| File storage | Supabase Storage 1 GB fallback | Optional; metadata stays in Turso |

Configs already in the repo: `render.yaml` (Render Blueprint), `.dockerignore`
(Docker build context), `apps/site/next.config.js` (`output: "export"`),
`apps/site/public/_redirects` (`/s/*` rewrite), `.github/workflows/worker.yml`,
and `scripts/smoke-deploy.js`.

### 1. Create the Turso database (Mumbai)

1. Sign up at turso.tech (GitHub login works; no card required).
2. Create a database in region **`aws-ap-south-1` (Mumbai)**. In the dashboard choose
   Mumbai; with the CLI: `turso db create campusgear --location aws-ap-south-1`.
3. Copy the connection URL (`turso db show campusgear --url`), which looks like
   `libsql://<db>-<org>.turso.io`.
4. Create a database token (`turso db tokens create campusgear`) — this is
   `TURSO_AUTH_TOKEN`.

The API applies its embedded schema migrations + column backfills on startup, so the
first API boot creates all tables. The worker also applies its idempotent migrations
(001–005), but deploy/start the API once before the first worker run so profile/perk
columns exist.

### 2. Generate production secrets

Run this twice locally and keep the two values distinct:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

- First value → `JWT_SECRET` (any strong random string; API only).
- Second value → `PORTAL_CRED_KEY` (must decode to exactly 32 bytes / 64 hex chars).
  **The Render API and the GitHub Actions worker must have the same value**, otherwise
  portal credential encryption/decryption fails.

Never commit these values. In production (`IDK_ENV=production`) the API refuses to start
if `JWT_SECRET` or a valid `PORTAL_CRED_KEY` is missing, if `DATABASE_URL` is unset/empty,
or if `DATABASE_URL` points at a remote libSQL server without `TURSO_AUTH_TOKEN` (or
`LIBSQL_AUTH_TOKEN`). This prevents a misconfigured Render service from silently falling
back to ephemeral local SQLite and losing data on restart.

### 3. Deploy the API on Render (free)

1. Push this repository to GitHub first (next section), with the default branch matching
   what Render should deploy (`master` locally; CI accepts `master` or `main`).
2. In Render: **New + → Blueprint → select the repo**. `render.yaml` creates the
   `campusgear-api` Docker web service on the free plan in Singapore (closest Render
   region to Mumbai) with health check `/health`.
3. Render prompts for the `sync: false` secrets — enter:
   - `DATABASE_URL` = `libsql://<db>-<org>.turso.io`
   - `TURSO_AUTH_TOKEN` = Turso token
   - `JWT_SECRET` = first generated value
   - `PORTAL_CRED_KEY` = second generated value
4. Optional dashboard env vars after creation: `OPENROUTER_API_KEY` (free-tier AI
   provider, preferred when set; model chain fixed in code: `particle-ai/particle-1:free`
   → `openrouter/free`),
   `GEMINI_API_KEY` (Gemini fallback + last-resort PYQ OCR vision; local OCR runs first),
   `GEMINI_MODEL` (optional override; defaults to a model fallback chain:
   `gemini-3.5-flash-lite` → `gemini-3.8-flash` → `gemini-3.6-flash` →
   `gemini-flash-latest` — retired model names are skipped automatically, and the
   upload error message now reports the real per-engine failure reasons).
5. Deploy and wait for the Docker build (the Rust release build can take a while on the
   first deploy). Render injects `PORT`; do not set it yourself. No persistent disk is
   needed because data lives in Turso.

Manual service setup (equivalent to the Blueprint): Runtime **Docker**, plan **Free**,
region **Singapore**, Dockerfile path `./infra/docker/Dockerfile.api`, Docker context
repository root, health check path `/health`, and the env vars above plus `IDK_ENV=production`,
`LOG_FORMAT=json`, `RUST_LOG=info`.

The API is exposed at `https://<service>.onrender.com` (for the Blueprint,
`https://campusgear-api.onrender.com` unless the name is taken) with automatic HTTPS.
Free instances sleep after 15 minutes of inactivity; the first request afterwards can
take ~30–60 s to cold-start. Startup logs should include `database ready (schema ensured)`
with `kind = remote` and the redacted Turso host — never the token.

### 4. Configure GitHub Actions (worker)

1. Create a private GitHub repo and push the repo (`master` or `main`).
2. **Settings → Secrets and variables → Actions → Secrets**: add
   `DATABASE_URL`, `TURSO_AUTH_TOKEN`, `PORTAL_CRED_KEY` (same values as Render).
   Optional: `GEMINI_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (or
   `SUPABASE_SERVICE_ROLE_KEY`).
3. **Variables** (optional): `GEMINI_MODEL`, `OCRS_MODEL_DIR`, `PLACEMENT_RSS_URL`,
   `INTERNSHALA_LISTINGS_URL`, `LINKEDIN_JOBS_URL`, `SUPABASE_BUCKET`.
4. Trigger **Actions → Worker → Run workflow** once to verify the worker connects to Turso.
   The workflow now fails fast if `DATABASE_URL`, the remote auth token, or
   `PORTAL_CRED_KEY` is missing instead of silently creating an empty local SQLite file.

Schedules are unchanged: portal-sync 01:00 UTC, scrapers 02:00/14:00, OCR 02:30,
reminders every 6 h, PDFs 03:00 UTC. GitHub Actions output is ephemeral — configure
Supabase Storage (`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_BUCKET`) if generated
PDFs must persist beyond a run.

### 5. Deploy the site on Cloudflare Pages

The site is a true static export (`output: "export"`, `trailingSlash: true`,
`images.unoptimized: true`). Runtime share links `/s/<slug>` are rewritten by
`_redirects` to the static `/s/` shell, which reads the slug from the browser URL and
fetches `GET /share/<slug>` from the API.

1. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git** and
   select the repo.
2. Framework preset: **None** (or Next.js static — build settings below override it).
3. Root directory: leave empty (repository root).
4. Build command:
   ```bash
   npm install -g pnpm@12.31.0 && pnpm install --frozen-lockfile && pnpm --filter @campusgear/site build
   ```
   (The repo uses pnpm 12.31.0; installing it explicitly avoids depending on the build
   image's bundled pnpm version.)
5. Build output directory: `apps/site/out`.
6. Environment variables (production, **build-time**):
   - `NEXT_PUBLIC_API_BASE` = `https://<service>.onrender.com` (the actual Render URL)
   - `NODE_VERSION` = `24` (Node 20+ is required; local development uses Node 24)
   Changing `NEXT_PUBLIC_API_BASE` requires a new deployment because Next.js inlines
   `NEXT_PUBLIC_*` at build time.
7. Deploy. The output includes `out/_redirects` (from `apps/site/public/_redirects`):
   ```
   /s/* /s/index.html 200
   ```
   Site URL: `https://<project>.pages.dev` (custom domain optional).

`next start` is no longer supported after static export. For a local production preview
use any static server over `apps/site/out` (for example `npx serve apps/site/out`);
`pnpm site` keeps `/s/<slug>` working in dev via the `rewrites` in `next.config.js`.

### 6. Point the Expo app at the deployment

In `apps/app/.env` (or the EAS/Expo environment):

```bash
EXPO_PUBLIC_API_URL=https://<service>.onrender.com
EXPO_PUBLIC_SITE_URL=https://<project>.pages.dev
```

Restart Expo (`pnpm app` / `pnpm --filter @campusgear/app dev`). Without these, the app
falls back to localhost (or `10.0.2.2` on Android) and local site links.

### 7. Verify the deployment

```bash
curl https://<service>.onrender.com/health
# {"status":"ok"}  (first request may wait for a Render cold start)

node scripts/smoke-deploy.js https://<service>.onrender.com https://<project>.pages.dev
# or: pnpm smoke:deploy -- https://<service>.onrender.com https://<project>.pages.dev
```

`scripts/smoke-deploy.js` checks `/health`, registers a throwaway
`smoke-<timestamp>@example.com` user (or logs in with `SMOKE_EMAIL` / `SMOKE_PASSWORD`),
logs in, calls `/auth/me`, creates a `mock_paper` share and reads it back (proving Turso
write + read), then checks the site's `/s/` shell and `/s/<slug>` rewrite. It never
prints tokens or passwords.

Also verify manually:
- Render logs show `database ready` / `kind = remote` and no config errors.
- Cloudflare build log shows all static pages generated and `out/_redirects` present.
- Open `https://<project>.pages.dev/s/<slug>` in a browser — the share card renders from
  the live API.
- Run the Worker workflow manually and confirm it completes against Turso.

### Phase C notes / troubleshooting

- **Render cold start:** free services sleep after 15 min; the smoke script allows up to
  90 s per request (`SMOKE_TIMEOUT_MS` to change). Warm the API with `/health` before a demo.
- **Build duration:** the Rust release image compiles the full API; if Render's free build
  times out, retry, or build/deploy from a machine with Docker using
  `infra/docker/Dockerfile.api`.
- **Portal sync decryption errors:** `PORTAL_CRED_KEY` differs between Render and GitHub
  Actions. Re-set both to the same 64-hex value and redeploy/re-run.
- **Turso auth errors:** confirm `DATABASE_URL` uses `libsql://` and `TURSO_AUTH_TOKEN`
  is a token for that database. API logs redact credentials in the URL.
- **Share links 404 on the site:** confirm `_redirects` is in the deployed output and
  that `NEXT_PUBLIC_API_BASE` was set at build time.
- **Rate limiting:** Render terminates TLS and sets `X-Forwarded-For`, which the API
  prefers over the peer socket address. Do not expose the API port directly.
- **Local backups vs Turso:** `scripts/backup.js` snapshots the local `data/app.db` only.
  For the Phase C database use Turso's dashboard/CLI export or dump facilities.

## GitHub Secrets (CI / scheduled worker)

`.github/workflows/worker.yml` runs the Phase D worker commands on a schedule and can be
triggered manually (Actions → Worker → Run workflow). It reads these repository secrets
(Settings → Secrets and variables → Actions):

| Secret | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | API + worker | Required. `libsql://<db>-<org>.turso.io` for Phase C (or `file:./data/app.db` locally) |
| `TURSO_AUTH_TOKEN` | API + worker | Required for remote libSQL (Turso token) |
| `LIBSQL_AUTH_TOKEN` | worker | Alternative token name accepted by the worker |
| `JWT_SECRET` | API (Render env only) | Required in production; generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `PORTAL_CRED_KEY` | API + worker | Required; 64 hex chars or raw 32-char key; must match between Render and GitHub Actions |
| `OPENROUTER_API_KEY` | API | Optional; free-tier AI provider for all AI module endpoints — preferred over Gemini when both are set |
| `GEMINI_API_KEY` | API + worker (AI fallback / OCR fallback) | Optional; local OCR (PaddleOCR via RapidOCR → Tesseract → ocrs) or heuristics are used when unset |
| `SUPABASE_URL` | worker (PDF upload), backup | Optional; Supabase project URL |
| `SUPABASE_SERVICE_KEY` | worker (PDF upload), backup | Optional; service-role key (or `SUPABASE_SERVICE_ROLE_KEY`) |
| `SUPABASE_SERVICE_ROLE_KEY` | worker (PDF upload), backup | Alternative name accepted by the worker/backup script |

Optional repository **variables** (`vars.*`): `GEMINI_MODEL`, `OCRS_MODEL_DIR`,
`PLACEMENT_RSS_URL`, `INTERNSHALA_LISTINGS_URL`, `LINKEDIN_JOBS_URL`, `SUPABASE_BUCKET`.
The worker workflow installs the PaddleOCR runtime (`rapidocr-onnxruntime`) for
`ocr-pipeline` / `all` runs, so the local OCR chain is PaddleOCR PP-OCR models →
`ocrs` → Gemini vision. In the API Docker image the chain additionally includes the
`tesseract` CLI between RapidOCR and `ocrs` (PaddleOCR runs from the `/opt/ocr`
Python venv via `infra/ocr/rapidocr_cli.py`; override with `OCR_PYTHON` / `OCR_SCRIPT`).

The API is deployed as the Render web service above (not by a workflow) with the same
`DATABASE_URL`, `TURSO_AUTH_TOKEN`, `JWT_SECRET`, and `PORTAL_CRED_KEY` values set as
environment variables. The Oracle VM path below remains a paused alternative.

## HTTPS

The API serves plain HTTP on `PORT` (default 8080) and expects TLS to terminate upstream.

- **Render**: HTTPS is automatic — point clients at `https://<service>.onrender.com`.
  Render also sets `PORT` and `X-Forwarded-For`.
- **Oracle Cloud / self-hosted VM** (paused): put Caddy or nginx with Let's Encrypt in front of
  `127.0.0.1:8080` (e.g. Caddy reverse proxy for `https://<vm-ip>`), keep the VCN security
  list closed on 8080 except SSH, and make the proxy set `X-Forwarded-For` (used for rate
  limiting) and preserve `Host`.
- Clients: `EXPO_PUBLIC_API_URL` (Expo app) and `NEXT_PUBLIC_API_BASE` (Next.js site).

## Daily database backups

> On Phase C the database lives in Turso; `scripts/backup.js` below only handles the
> local `data/app.db` file. Use Turso's dashboard/CLI dump/export for cloud backups.

Local backup + restore (works on any host with the repo checked out and Node 24):

```bash
node scripts/backup.js                  # VACUUM INTO data/backups/app-<ts>.db, keeps last 7
node scripts/backup.js --restore <file> # stop the API first; clears stale -wal/-shm
```

Offsite copy is automatic when one of these is set in the environment:

- `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) → uploads to
  Supabase Storage bucket `SUPABASE_BACKUP_BUCKET` (default `backups`).
- `BACKUP_UPLOAD_URL` (presigned S3 / Cloudflare R2 / Oracle Object Storage PUT URL; use a
  `{filename}` placeholder or the object name is appended) and optional `BACKUP_UPLOAD_TOKEN`.

If no upload target is configured the local backup still runs and the offsite step is
skipped; if a configured upload fails the process exits non-zero so cron surfaces it.

On the Oracle VM, install the daily cron job:

```cron
15 3 * * * bash /opt/idk/infra/scripts/backup-cron.sh >> /var/log/idk-backup.log 2>&1
```

`infra/scripts/backup-cron.sh` loads `.env` and runs `scripts/backup.js`.
