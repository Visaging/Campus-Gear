# Execution Plan — Campus Gear (Phase 0 → Phase 1)

**Status:** Phases A–I complete; Phase C card-free deployment is prepared (Render Blueprint, Turso remote libSQL support, Cloudflare Pages static export, worker/CI fixes, smoke test, docs) — live deploy still requires the external accounts and secrets listed in `infra/scripts/DEPLOYMENT.md`  
**Workspace:** `c:\Users\aksha\OneDrive\Desktop\Idk\`  
**Machine:** Windows, PowerShell 5.1, Node 24.21, Rust 1.101 (GNU), Python 3.12, git installed (`C:\Program Files\Git\cmd\git.exe`, not on default PATH)

---

## Phase A — Pre-Oracle confirmation (do now, no card needed)

All of this works on your local machine with zero infrastructure spend.

### A1. Install git + init repo
| Step | Command | Purpose |
|---|---|---|
| Install git | Download from git-scm.com, install for Windows | Version control |
| `git init` | In `Idk/` | Initialize local repo |
| `git add .` + `git commit` | Commit IDEAS.md, PLAN.md, VERIFICATION.md | Save plan docs |
| Create GitHub repo (private, free) | github.com | Remote host |
| `git remote add origin ...` + `git push -u origin main` | Push | Offsite backup |

### A2. Scaffold Cargo workspace (Rust backend)
```
Campus Gear/
├─ Cargo.toml              # workspace root
├─ crates/
│  └─ core/
│     ├─ Cargo.toml
│     └─ src/lib.rs        # shared domain models + pure functions
├─ services/
│  ├─ api/
│  │  ├─ Cargo.toml        # axum + tokio + serde + jsonwebtoken + libsql
│  │  └─ src/main.rs       # REST entry point
│  └─ worker/
│     ├─ Cargo.toml
│     └─ src/main.rs       # cron binaries (placeholder)
└─ infra/
   ├─ docker/
   │  ├─ Dockerfile.api
   │  └─ Dockerfile.worker
   └─ docker-compose.yml
```

**Key crates (verify Windows GNU compatibility):**
- `axum`, `tokio`, `serde`, `serde_json`, `tower` — pure Rust, fine
- `jsonwebtoken` — pure Rust, fine
- `libsql` (with `remote` feature) — pure Rust, no C compiler needed ✅
- `chacha20poly1305` — pure Rust, fine
- `typst` — check Windows GNU build; fallback to Docker/CI if it fails

**Deliverable:** `cargo build` and `cargo test` pass locally. API has health endpoint `GET /health`.

### A3. Scaffold pnpm workspaces (TypeScript frontend)
```
Campus Gear/
├─ package.json            # pnpm workspace root
├─ pnpm-workspace.yaml
├─ apps/
│  ├─ app/
│  │  ├─ package.json      # expo, expo-router, react-native, typescript
│  │  ├─ app/              # expo-router routes
│  │  │  ├─ _layout.tsx
│  │  │  ├─ index.tsx      # module grid hub
│  │  │  └─ modules/       # placeholder routes per module
│  │  ├─ components/       # design system (buttons, cards, module grid)
│  │  └─ lib/              # api client, auth store
│  └─ site/
│     ├─ package.json      # next.js, typescript
│     ├─ app/
│     │  ├─ layout.tsx
│     │  ├─ page.tsx       # landing
│     │  └─ s/[slug]/      # share page stub
│     └─ ...
└─ turbo.json (optional)
```

**Deliverable:** `pnpm --filter app start` runs Expo; `pnpm --filter site dev` runs Next.js. App shows module grid hub on Android via Expo Go.

### A4. libSQL / SQLite schema + migrations
Single source of truth — works locally as a file, same code path to Turso later.

Tables (from PLAN §7):
- users, devices, portal_accounts, portal_snapshots
- courses, syllabi, pyq_papers, questions, topics, gap_reports
- streaks, quests, mock_attempts
- viva_sessions, speaking_sessions, quest_tracks
- opportunities, opp_matches, passes, resumes, gig_profiles, sprints
- campus_maps, guessr_photos, guessr_rounds, cal_events
- share_links

Migration format: SQL files in `services/api/migrations/` or embedded in Rust.

**Deliverable:** Schema SQL committed; API can open local SQLite file and run migrations.

### A5. JWT auth + profile (Rust API)
- `POST /auth/register` — email/password, hash with bcrypt/argon2
- `POST /auth/login` — returns JWT access token + refresh token
- `GET /auth/me` — validate JWT, return user profile
- Profile fields: email, name, branch, year, cgpa, skills, links
- Middleware: extract JWT from `Authorization: Bearer` header

**Deliverable:** Register → login → get profile works with local SQLite.

### A6. Share engine (Rust API + Next.js site)
- `POST /share` — `{type, ref_id, owner_id}` → generate slug → store in `share_links`
- `GET /share/:slug` — return artifact metadata + redirect/fetch URL
- Next.js `apps/site/app/s/[slug]/page.tsx` — server component that fetches share metadata and renders a public card page
- Share types: mock_paper, gap_report, streak_card, resume, portfolio, opp_list, campus_map, guessr_challenge, sprint_card

**Deliverable:** Create a share on the app, open `site/s/<slug>` on web browser, see the artifact.

### A7. Design system + module grid shell (Expo app)
One component library used by all 13 modules:
- Cards, buttons, module grid (13 tiles + CampusCal + portal feeder)
- Empty states, share sheets, loading states
- Navigation: bottom tabs or drawer for module switching

**Deliverable:** App opens → module grid → tap any module → "coming soon" placeholder screen.

### A8. CI (GitHub Actions)
`.github/workflows/ci.yml`:
- `cargo build`, `cargo test`, `cargo clippy` on push/PR
- `tsc --noEmit` for both apps
- pnpm install + expo typecheck

Scheduled scrapers/reminders can live here later (cron triggers) — no Render worker needed.

---

## Phase B — Oracle confirmation (you decide)

You said: "i'll try oracle."

**What you do:**
1. Sign up at oracle.com/cloud/free
2. Enter Indian Visa/Mastercard debit card (must function as credit card, 3D Secure)
3. Complete temporary auth hold (removed 3–5 days, $0 charge)
4. Provision an Ampere A1 VM in Mumbai or Hyderabad region (2 vCPU / 12 GB)
5. Note: if "out of host capacity" in home region, try different AD or wait
6. Record VM public IP + SSH key

**Report back to me:** success/failure, region, VM details.

---

## Phase C — Post-Oracle confirmation (depends on your result)

### If Oracle succeeds:
- Deploy Docker Compose (API + worker) to the Oracle VM
- Set up local SQLite on VM (no Turso needed yet, or add Turso later)
- Configure systemd or Docker restart policy
- Set up reverse proxy (nginx or Caddy) with HTTPS (Let's Encrypt)
- API reachable at `https://<vm-ip>` — Expo app points to it

### If Oracle fails (card rejected / no capacity):
Switch to fully card-free fallback:
- **API host:** Render free web service (750 h/mo, sleeps after 15 min idle) — Docker deploy
- **Database:** Turso free (Mumbai region, no card) — `libsql` remote feature
- **Cron/scrapers:** GitHub Actions `schedule:` triggers (no card)
- **Storage:** Oracle Object Storage not available → use Turso for file metadata + store files as base64 in DB (small files) or use Supabase Storage 1 GB
- API reachable at `https://<service>.onrender.com`

---

## Phase C — Card-free deployment fallback: IN PROGRESS (configs ready; live deploy pending accounts/secrets)

When you're ready to deploy without Oracle, use this path:

| Component | Choice | Notes |
|---|---|---|
| API host | Render free web service | Docker deploy, sleeps after 15 min idle; `render.yaml` Blueprint |
| Database | Turso free (Mumbai `aws-ap-south-1`) | `libsql` remote feature, no card; API + worker both support `TURSO_AUTH_TOKEN` |
| Cron/scrapers | GitHub Actions `schedule:` | No card, replaces worker cron; `worker.yml` validates secrets |
| Storage | Turso for metadata + Supabase Storage 1 GB fallback | R2 card-at-checkout unverified |
| Site | Cloudflare Pages static export | No card, 500 builds/mo; output `apps/site/out`, `_redirects` rewrites `/s/*` to static `/s/` shell |

**Prepared in code:**
- `services/api/src/db.rs` — detects remote `libsql://` URLs and connects with `TURSO_AUTH_TOKEN`/`LIBSQL_AUTH_TOKEN`; redacts credentials in logs; unit tests.
- `services/api/src/ratelimit.rs` — prefers `X-Forwarded-For`/`X-Real-IP` behind Render's proxy; unit tests.
- `services/api/src/config.rs` — production startup fails fast if `DATABASE_URL` is missing or a remote libSQL URL has no auth token; unit tests.
- `apps/site/` — true static export (`output: "export"`, `trailingSlash: true`, `images.unoptimized: true`); `app/s/page.tsx` static `/s/` client shell reads the slug from the URL; `public/_redirects` rewrites `/s/*`; `@cloudflare/next-on-pages` removed.
- `render.yaml` — Render Blueprint (free Docker web service, Singapore, `/health`, production env vars, `sync: false` secrets).
- `.dockerignore`, `.gitignore` (`out/`, `.vercel/`, `.wrangler/`).
- `.github/workflows/ci.yml` — triggers on `master`/`main`, correct `@campusgear/*` filters, builds static site.
- `.github/workflows/worker.yml` — fails fast if `DATABASE_URL`, remote auth token, or `PORTAL_CRED_KEY` is missing; maps `SUPABASE_SERVICE_ROLE_KEY`.
- `scripts/smoke-deploy.js` (`pnpm smoke:deploy`) — verifies `/health`, auth, Turso share roundtrip, and site `/s/` + `/s/<slug>`.
- `infra/scripts/DEPLOYMENT.md` / `.env.example` — Phase C runbook.

**Remaining (external):** create Turso DB (Mumbai) + token; generate `JWT_SECRET` + `PORTAL_CRED_KEY`; push repo to GitHub; create Render Blueprint and set secrets; set GitHub Actions secrets; create Cloudflare Pages project with `NEXT_PUBLIC_API_BASE`; set Expo `EXPO_PUBLIC_API_URL`/`EXPO_PUBLIC_SITE_URL`; run smoke test.

**Deliverable:** API reachable at `https://<service>.onrender.com`; Expo app points to it; site deployed on Cloudflare Pages.

---

## Phase D — Worker service (`services/worker`): COMPLETE

**Done:** Rust worker binary with 5 clap subcommands — `portal-sync`, `scrape-opportunities`, `ocr-pipeline`, `send-reminders`, `generate-pdfs` — backed by 31 unit tests and a scheduled GitHub Actions workflow (`.github/workflows/worker.yml`, daily/2x-daily/6-hourly cron + `workflow_dispatch`).

Currently stubs returning "not yet implemented". Implement as Rust cron binaries:

### D1. Portal sync scraper
- Target: CUIMS (Chandigarh University) — Chandigarh University only
- Input: user portal credentials (stored encrypted)
- Output: `portal_snapshots` table rows (internal marks, attendance, results)
- Constraint: CAPTCHA blocks full automation → manual credential entry + best-effort scrape
- Schedule: daily via GitHub Actions `schedule:` or worker cron

### D2. Opportunity scrapers
- Sources: Internshala, LinkedIn (public), college placement cell RSS
- Output: `opportunities` table (title, company, role, location, stipend, deadline, apply_url)
- Schedule: 2x daily

### D3. OCR pipeline (`ocrs` crate → Gemini vision)
- Input: PYQ paper photos / syllabus PDFs uploaded by user
- Output: structured text → `questions` table, `syllabi` table
- Cost: local `ocrs` first pass (free), Gemini only for structuring

### D4. Reminder cron
- Read `streaks` + `cal_events` + upcoming deadlines
- Send Expo Push notifications
- Schedule: every 6 hours

### D5. PDF generation (`typst` crate)
- Mock papers → `resumes` → GapMap reports
- Output stored as files (R2/Oracle Object Storage/Supabase)

**Deliverable:** Worker binary runs on schedule, populates DB tables, sends push notifications.

---

## Phase E — `crates/core` domain logic: NOT STARTED

Currently only `User`, `ShareLink`, `CoreError`. Add pure, unit-testable functions:

### E1. PYQ clustering (`pyq_clustering.rs`)
- Input: list of `Question` rows with topic tags + year
- Output: clusters by topic + year frequency weight
- Used by PYQ Oracle to predict likely questions

### E2. Weightage math (`weightage.rs`)
- Input: syllabus topics + PYQ frequency
- Output: topic weightage score (0–100)
- Used by GapMap to show what to prioritize

### E3. Attendance/streak scheduling (`streak.rs`)
- Input: user's class schedule + quest completions
- Output: streak status, XP, next boss-fight mock
- Used by Streak module

### E4. Grading (`grading.rs`)
- Input: viva answers / mock attempt answers + rubric
- Output: score + feedback
- Used by VivaBot and mock attempts

### E5. Gap analysis (`gap_analysis.rs`)
- Input: user's internal marks + syllabus coverage
- Output: gap report (weak topics + recommended resources)
- Used by GapMap

**Deliverable:** `cargo test -p idk_core` passes for all domain functions.

---

## Phase F — Next.js share pages (`/s/[slug]`): NOT STARTED

Currently `apps/site/app/page.tsx` is just a landing page. Add dynamic share pages:

### F1. Share page route
- File: `apps/site/app/s/[slug]/page.tsx`
- Server component that calls `GET http://localhost:8080/share/{slug}`
- Renders a public card page based on `share_type`

### F2. Share type renderers
| Share type | Rendered content |
|---|---|
| `mock_paper` | Question list + download PDF link |
| `gap_report` | Weak topics + recommendations |
| `streak_card` | XP, streak days, badges |
| `resume` | Resume preview + download |
| `portfolio` | Projects + skills |
| `opp_list` | Opportunity listings |
| `campus_map` | 3D campus embed |
| `guessr_challenge` | Photo guessing game |

**Deliverable:** Create a share on the app → open `site/s/<slug>` on browser → see public artifact card.

---

## Phase G — Module implementations (15 modules): NOT STARTED

All 15 modules in `apps/app/app/modules/` are placeholder screens (`EmptyState` + "Go back to Hub"). Each needs full UI + API integration:

### Module list
| # | Module | File | API endpoints needed |
|---|---|---|---|
| 1 | PYQ Oracle | `pyq-oracle.tsx` | `GET /pyq`, `POST /pyq/upload` |
| 2 | VivaBot | `vivabot.tsx` | `POST /viva/session`, `POST /viva/grade` |
| 3 | Streak | `streak.tsx` | `GET /streak`, `POST /streak/checkin` |
| 4 | ToastTech | `toasttech.tsx` | `POST /toast/record`, `GET /toast/metrics` |
| 5 | GapMap | `gapmap.tsx` | `GET /gap/report`, `POST /gap/marks` |
| 6 | ShellQuest | `shellquest.tsx` | `GET /quests`, `POST /quest/complete` |
| 7 | Opportunity Radar | `opportunity-radar.tsx` | `GET /opportunities`, `POST /opportunities/apply` |
| 8 | StudentPass | `studentpass.tsx` | `GET /pass`, `POST /pass/generate` |
| 9 | FirstResume | `first-resume.tsx` | `POST /resume/generate`, `GET /resume/:id` |
| 10 | GigStart | `gigstart.tsx` | `GET /gigs`, `POST /gig/profile` |
| 11 | BuildSprint | `buildsprint.tsx` | `GET /sprints`, `POST /sprint/join` |
| 12 | CampusMap (3D) | `campusmap.tsx` | `GET /campus/buildings` |
| 13 | Campus Guessr | `campus-guessr.tsx` | `POST /guessr/round`, `GET /guessr/leaderboard` |
| 14 | CampusCal | `campuscal.tsx` | `GET /cal/events`, `POST /cal/events` |
| 15 | Portal feeder | `portal-feeder.tsx` | `POST /portal/sync`, `GET /portal/snapshot` |

### Per-module work items
1. **UI**: Replace `EmptyState` with real form/lists using `CampusGearCard`, `CampusGearText`, `CampusGearButton`
2. **API client**: Add typed fetch calls in `apps/app/lib/api.ts` pointing to `http://localhost:8080`
3. **Auth**: Attach Bearer token from `AsyncStorage` on every request
4. **Share**: Add "Share" button → `POST /share` → show slug URL
5. **Parity**: Same screen must also render on Next.js site (or have a web equivalent)

**Deliverable:** All 15 modules functional on Android via Expo Go + web via `expo start --web`.

---

## Phase H — Portal feeder v1: BLOCKED (CAPTCHA)

### Current blocker
CUIMS portal uses CAPTCHA that prevents full automation of login + data extraction.

### Partial approach (MVP)
1. User manually logs into CUIMS in browser
2. User copies/pastes internal marks/attendance into Campus Gear form
3. Campus Gear stores in `portal_snapshots` + `gap_reports`
4. Later: attempt Puppeteer/Playwright scrape if CAPTCHA bypass becomes viable

### Future (post-MVP)
- Explore CUIMS API endpoints (if any are public)
- Consider OCR of screenshot uploads as alternative

**Deliverable:** Manual marks entry works; automated sync marked as "coming soon".

---

## Phase I — Production hardening: COMPLETE

**Done:** env-based secrets with production fail-fast, CORS, 1 MiB body limit, JSON errors/404, fixed-window rate limiting, `validator` adoption across all API request modules, structured JSON logging by default (`LOG_FORMAT=pretty` for dev), 71 Rust tests, `VACUUM INTO` backup/restore script with offsite upload (Supabase Storage / presigned URL), env docs + deployment notes + backup cron wrapper, and a scheduled worker workflow using GitHub Secrets.

| Item | Description |
|---|---|
| JWT secret | Replace `dev-secret-change-in-production` with env var `JWT_SECRET` |
| HTTPS | Render provides TLS automatically; Oracle VM needs Let's Encrypt via Caddy/nginx |
| Rate limiting | Add `tower-governor` or axum middleware on `/auth/*` |
| Input validation | Add `validator` crate for all request bodies |
| Error handling | Structured error responses (not just status codes) |
| Logging | Structured JSON logging via `tracing` + `tracing-subscriber` |
| Tests | `cargo test --workspace` coverage for auth, share, core domain |
| DB backups | Daily `data/app.db` copy to R2/Oracle Object Storage |
| Secrets | Never commit `.env`; use GitHub Secrets for CI |

---

## Recommended execution order (excluding Oracle)

```
Phase C (deploy fallback) → Phase E (core domain) → Phase F (share pages)
    ↓
Phase D (worker) → Phase G (modules, start with PYQ Oracle + GapMap + Streak)
    ↓
Phase H (portal feeder manual MVP) → Phase I (production hardening)
```

**Current state:** Phases A–I are complete. Phase C (card-free fallback) is prepared locally — Render Blueprint, Turso remote libSQL support, Cloudflare Pages static export, worker/CI fixes, smoke test, and deployment runbook are in the repo. Oracle Cloud remains paused on card verification/Mumbai capacity; the live Phase C deploy still requires the external accounts/secrets listed in `infra/scripts/DEPLOYMENT.md`.

---

## Decision log (current)

| # | Decision | Date | Status |
|---|---|---|---|
| 1 | All 13 as one platform | 28 Dec 2026 | Done |
| 2 | Rust-first, TS UI shells | 28 Dec 2026 | Done |
| 3 | libSQL / Turso Mumbai | 28 Dec 2026 | Done |
| 4 | Gemini primary, Groq dropped | 28 Dec 2026 | Done |
| 5 | OSM + MapLibre | 28 Dec 2026 | Done |
| 6 | Oracle card verification blocker noted | 28 Dec 2026 | Done |
| 7 | Hosting: Oracle VM (primary) | 28 Dec 2026 | Paused — card/capacity blocked |
| 8 | Hosting fallback: Render + Turso + GitHub Actions | 28 Dec 2026 | In progress — configs ready; live deploy pending external accounts/secrets |
| 9 | Storage: Oracle Object Storage 20 GB | 28 Dec 2026 | Pending Oracle confirmation |
| 10 | Storage fallback: Supabase Storage 1 GB | 28 Dec 2026 | Ready when needed |
| 11 | Site: Cloudflare Pages static export | 28 Dec 2026 | Done — static export + `/s/` shell + `_redirects` `/s/*` rewrite |
| 12 | iOS deferred | 28 Dec 2026 | Done |
