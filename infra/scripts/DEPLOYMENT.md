# Deployment & operations notes

See [API settings](../../services/api-python/.env.example). Never commit `.env` or real secrets.

## Phase C — Render + Turso + GitHub Actions + Cloudflare Pages

Push to `master` to trigger Render and CI. Site changes also trigger Pages. They run
independently; verify each applicable deployment by commit. Do not dispatch duplicate
builds. The Oracle Cloud alternative is paused.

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

### 1. Turso database (Mumbai)

**Existing service:** retain the current URL, database token, JWT secret and portal
key. Check the Turso restore point or take a protected export before schema changes.
Skip provisioning and key generation below. Do not reset data during the cutover.

For a new installation only:

1. Sign up at turso.tech (GitHub login works; no card required).
2. Create a database in region **`aws-ap-south-1` (Mumbai)**. In the dashboard choose
   Mumbai; with the CLI: `turso db create campusgear --location aws-ap-south-1`.
3. Copy the connection URL (`turso db show campusgear --url`), which looks like
   `libsql://<db>-<org>.turso.io`.
4. Create a database token (`turso db tokens create campusgear`) — this is
   `TURSO_AUTH_TOKEN`.

FastAPI runs `services/api-python/app/db.py` at startup, using SQL files from
`services/api/migrations` and guarded column additions. Start the API before the first
worker run. Retain the shared migrations even though the Rust HTTP binary is retired.

### 2. Generate production secrets (new installations only)

Run this twice locally and keep the two values distinct:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

- First value → `JWT_SECRET` (any strong random string; API only).
- Second value → `PORTAL_CRED_KEY` (64 hex digits or 32 raw UTF-8 bytes; API only).
  Changing the key would make previously saved portal credentials unreadable.

Never commit these values. In production (`IDK_ENV=production`) the API refuses to start
if `JWT_SECRET` or a valid `PORTAL_CRED_KEY` is missing, if `DATABASE_URL` is unset/empty,
or if `DATABASE_URL` points at a remote libSQL server without `TURSO_AUTH_TOKEN` (or
`LIBSQL_AUTH_TOKEN`). This prevents a misconfigured Render service from silently falling
back to ephemeral local SQLite and losing data on restart.

### 3. Render API

The existing `campusgear-api` web service in Singapore builds from the repository
root with `./infra/docker/Dockerfile.api`, as specified in `render.yaml`. Keep the
Docker command empty. The image runs Python 3.12 and non-root Uvicorn on Render's
injected `PORT`. Health check: `/health`. Public URL: `https://campusgear-api.onrender.com`.

Use `IDK_ENV=production` and the four database/key settings above. For text and
vision configure `OPENROUTER_API_KEY` and fallback `GEMINI_API_KEY`. OpenRouter
defaults to `particle-ai/particle-1:free` then `openrouter/free`. See the
[API guide](../../services/api-python/README.md) for overrides and upload limits.
Scanned PDFs and images use providers, not local OCR.

For local Compose, supply `infra/.env` with development settings and make
`infra/data` writable by `LOCAL_UID:LOCAL_GID` (defaults to `1000:1000`). The
worker is an explicit one-shot service under the `jobs` profile.

### 4. GitHub Actions worker

Set `DATABASE_URL` and `TURSO_AUTH_TOKEN` in Actions secrets for the same Turso
database as the API. See the table below for optional settings. Scheduled jobs
are independent of the web service. CUIMS requires interactive CAPTCHA verification;
`portal-sync` is a compatibility command only, never scheduled. No portal key is needed.

UTC: scrape at 02:00 and 14:00, OCR at 02:30, PDFs at 03:00 and reminders every six
hours. Reminders look ahead 375 minutes; `reminder_log` deduplicates overlaps.
Generated files on Actions runners are ephemeral unless uploaded to storage.

### 5. Deploy the site on Cloudflare Pages

The site is a true static export (`output: "export"`, `trailingSlash: true`,
`images.unoptimized: true`). Runtime share links `/s/<slug>` are rewritten by
`_redirects` to the static `/s/` shell, which reads the slug from the browser URL and
fetches `GET /share/<slug>` from the API.

`.github/workflows/deploy-site.yml` uses `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` from Actions secrets to upload `apps/site/out` to the
existing Direct Upload project `campus-gear`. No Cloudflare Git integration is needed.
The workflow builds with Node 24, pnpm 12.31.0 and build-time
`NEXT_PUBLIC_API_BASE=https://campusgear-api.onrender.com`. Changing the URL needs a rebuild.
The path filter covers site files, root dependency configuration and the workflow
itself. API-only changes do not trigger a site release. The URL is
`https://campus-gear.pages.dev`. Preserve `/s/* /s/ 200` in `out/_redirects`;
targeting `/s/index.html` instead can redirect away from the slug.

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

1. Match the pushed SHA to the CI run (`fastapi`, `rust`, `typescript`), the Pages
   deployment when triggered, and Render's live deployment. Check Uvicorn startup
   completed. CI uses the production image with an isolated SQLite database, not Turso.
2. Run the read-only check below from the repository root on the release commit.
   It checks `/health` for `campusgear-api`, `runtime: fastapi`, environment and
   commit, checks OpenAPI routes and anonymous 401s, and verifies the site and share shell.

```bash
SMOKE_ENV=production SMOKE_COMMIT="$(git rev-parse HEAD)" SMOKE_WRITES=0 \
  node scripts/smoke-deploy.js https://campusgear-api.onrender.com https://campus-gear.pages.dev
```

3. Only on a **disposable database**, `SMOKE_WRITES=1` tests registration, login,
   portal status, manual PYQ storage, authenticated publication, public content
   and partial batch persistence. Records persist even after the link expires.
4. Check a permitted test share in a browser and verify synthetic text and image
   requests separately. A successful static shell does not prove a share rendered,
   and offline CI tests cannot establish live provider availability.

### Rollback and troubleshooting

- **Failed release:** retain the prior healthy Render deployment. If necessary,
  restore that revision and the matching Pages release, or revert the coordinated
  release in Git and verify automatic builds. The pre-cutover Rust revision is
  `8ba4bca`. Review compatibility with any newer records first. Do not drop tables,
  restore stale backups over live writes or rotate keys as part of app rollback.
- **Render cold start:** the smoke script allows 90 s per request (`SMOKE_TIMEOUT_MS`).
- **Startup failure:** confirm the Docker context includes both service directories,
  the existing portal key still resolves to 32 bytes, and the Turso URL and token
  belong to the same database. Do not print secrets in diagnostics.
- **Share links 404 on the site:** confirm `_redirects` is in the deployed output and
  that `NEXT_PUBLIC_API_BASE` was set at build time.
- **Rate limiting:** the API uses the client address supplied by Uvicorn, not raw
  forwarding headers. If users share a proxy's rate limit, verify the ingress addresses
  before configuring Uvicorn's `FORWARDED_ALLOW_IPS`. Never trust arbitrary peers.
- **Local backups vs Turso:** `scripts/backup.js` snapshots the local `data/app.db` only.
  For the Phase C database use Turso's dashboard/CLI export or dump facilities.

## Secret ownership

Configure API secrets on Render and scheduled worker secrets in GitHub Actions.
CI uses synthetic secrets. Do not put API credentials in frontend builds.

| Secret | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | API + worker | Required. `libsql://<db>-<org>.turso.io` for Phase C (or `file:./data/app.db` locally) |
| `TURSO_AUTH_TOKEN` | API + worker | Required for remote libSQL (Turso token) |
| `LIBSQL_AUTH_TOKEN` | API + worker | Alternative token name |
| `JWT_SECRET` | API | Required in production; preserve the existing signing secret |
| `PORTAL_CRED_KEY` | API | Required in production; 64 hex digits or 32 raw UTF-8 bytes |
| `OPENROUTER_API_KEY` | API | Primary text and vision provider |
| `GEMINI_API_KEY` | API + worker | Fallback for API inference and worker OCR |
| `SUPABASE_URL` | worker (PDF upload), backup | Optional; Supabase project URL |
| `SUPABASE_SERVICE_KEY` | worker (PDF upload), backup | Optional; service-role key (or `SUPABASE_SERVICE_ROLE_KEY`) |
| `SUPABASE_SERVICE_ROLE_KEY` | worker (PDF upload), backup | Alternative name accepted by the worker/backup script |

Optional repository **variables** (`vars.*`): `GEMINI_MODEL`, `OCRS_MODEL_DIR`,
`PLACEMENT_RSS_URL`, `INTERNSHALA_LISTINGS_URL`, `LINKEDIN_JOBS_URL`, `SUPABASE_BUCKET`.
Only the worker workflow installs `rapidocr-onnxruntime` for `ocr-pipeline` / `all` runs.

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
