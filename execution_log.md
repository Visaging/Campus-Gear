# Execution Log — Campus Gear

## Workspace
- `c:\Users\aksha\OneDrive\Desktop\Idk\`
- Windows 11, PowerShell 5.1
- Rust 1.101.0 (GNU toolchain), Node 24.21.0, pnpm 12.31.0, Python 3.12.10

---

## Phase A1 — Git + Repo Init: COMPLETE
- Git installed and available
- Git commit `b6e454e` created (Cargo workspace scaffold, all 3 crates compile cleanly)

## Phase A2 — Cargo Workspace Scaffold: COMPLETE
- `crates/core` (idk_core) — User, ShareLink structs; CoreError enum; compiles cleanly
- `services/api` (api) — axum REST API; compiles cleanly
- `services/worker` (worker) — clap subcommands; stubs return "not yet implemented"

## Phase A3 — pnpm Workspace Scaffold: COMPLETE
- `package.json` (root), `pnpm-workspace.yaml`
- `apps/app/` (Expo RN + expo-router), `apps/site/` (Next.js)
- `pnpm install` succeeded (873 packages)

## Phase A4 — libSQL Schema: COMPLETE
- `services/api/migrations/001_initial.sql` — Full schema (users, devices, portal_accounts, portal_snapshots, courses, syllabi, pyq_papers, questions, topics, gap_reports, streaks, quests, mock_attempts, viva_sessions, speaking_sessions, quest_tracks, opportunities, opp_matches, passes, resumes, gig_profiles, sprints, campus_maps, guessr_photos, guessr_rounds, cal_events, share_links + indexes)
- `services/api/src/db.rs` — `DbPool = Arc<Connection>`; `connect()` uses libsql 0.10 API (`builder.build().await?`, `db.connect()?`)

## Phase A5 — JWT Auth: COMPLETE
- `services/api/src/auth.rs` — `POST /auth/register`, `POST /auth/login`, `GET /auth/me`
  - bcrypt password hashing, JWT encode/decode, Bearer header extraction
- `Cargo.toml` (root) — added `bcrypt = "0.15"`
- `services/api/Cargo.toml` — added `bcrypt = { workspace = true }`
- `services/api/src/routes.rs` — removed duplicate `me` stub
- `services/api/src/main.rs` — auth routes wired: `/auth/register`, `/auth/login`, `/auth/me`
- `cargo build --workspace` → Finished dev profile, clean

---

## Phase A5 Errors Encountered & Fixes

| # | Error | Fix |
|---|-------|-----|
| 1 | `rand = "0.8"` and `rand = "0.9"` duplicate key in workspace Cargo.toml | Removed `rand = "0.8"`, kept `rand = "0.9"` |
| 2 | `rand = { workspace = true }` duplicate in services/api/Cargo.toml | Removed duplicate entry |
| 3 | `TypedHeader` not found in `axum::extract` (axum 0.8) | Switched to `HeaderMap` + manual `header::AUTHORIZATION` extraction |
| 4 | `Authorization` not found in `http::header` | Used `header::AUTHORIZATION` instead |
| 5 | `row.get::<_, String>("id")` — libsql 0.10 `get` takes one type param + column index | Changed to `row.get::<String>(0)` |
| 6 | `timestamp() as usize` — `Claims.exp` is `i64`, not `usize` | Removed `as usize` cast |
| 7 | `params![user_id, &req.email, ...]` — libsql 0.10 moves values, can't take references | Cloned all values before passing to `params!` |
| 8 | `Ok(Json(...))` missing closing `}` | Added missing `)` |
| 9 | `hex` dependency added but unused (switched to `format!("{:02x}", b)`) | Removed `hex` from workspace and api Cargo.toml |

---

## Phase A6 — Share Engine: COMPLETE
- `services/api/src/share.rs` — `POST /share` (slug generation via `Uuid::new_v4()[..8]`, insert into `share_links`, return `slug` + `url`), `GET /share/:slug` (retrieve by slug, increment view count, return `ShareResponse`)
- `services/api/src/main.rs` — share routes already wired: `/share` (POST), `/share/:slug` (GET)
- `services/api/migrations/001_initial.sql` — `share_links` table already exists in schema
- `cargo build -p api` → Finished dev profile, clean

## Phase A6 Errors Encountered & Fixes

| # | Error | Fix |
|---|-------|-----|
| 1 | None — first attempt compiled cleanly | N/A |

## Phase A7 — Design System + Module Grid Shell (Expo app): COMPLETE
- `apps/app/app/components/design-system.tsx` — COLORS/SPACING/RADIUS tokens, useTheme() hook, CampusGearScreen, CampusGearCard, CampusGearText, CampusGearButton, CampusGearModuleTile, CampusGearEmptyState, CampusGearLoadingState
- `apps/app/app/(tabs)/index.tsx` — Module grid hub screen (15 modules: pyq-oracle, vivabot, streak, toasttech, gapmap, shellquest, opportunity-radar, studentpass, first-resume, gigstart, buildsprint, campusmap, campus-guessr, campuscal)
- `apps/app/app/modules/_layout.tsx` — Module stack layout with header + Stack navigator
- `apps/app/app/modules/pyq-oracle.tsx` + 14 module placeholder screens — all use CampusGearScreen + CampusGearCard + CampusGearEmptyState + CampusGearButton("Go back to Hub")
- `apps/app/app/(tabs)/_layout.tsx` — removed `@expo/vector-icons` import (not installed)
- `apps/app/tsconfig.json` — fixed duplicate compilerOptions blocks, removed invalid include/exclude
- `apps/site/tsconfig.json` — fixed duplicate compilerOptions blocks
- Expo app `tsc --noEmit` → PASSES cleanly (0 errors)
- Next.js site `tsc --noEmit` → PASSES cleanly (0 errors) after adding `apps/site/lib/db.ts` stub + `@/` paths config

## Phase A8 — CI: COMPLETE
- `.github/workflows/ci.yml` — GitHub Actions CI with:
  - `rust` job: cargo build --workspace, cargo clippy --workspace -D warnings, cargo test --workspace
  - `typescript` job: pnpm install --frozen-lockfile, tsc --noEmit for both `apps/site` and `apps/app`
- Matrix: push to main, pull requests to main

--- 

**Complete:** Phases A1–A8 all complete
- All 3 Rust crates compile cleanly (`cargo build --workspace`)
- Auth endpoints implemented and wired
- Share engine endpoints implemented and wired
- Frontend scaffolded (Expo + Next.js) with design system + 15 module screens
- Schema migration created
- CI workflow configured
- `tsc --noEmit` passes cleanly for both `apps/app` and `apps/site`

---

## Phase C — Oracle Cloud Deployment: BLOCKED / PAUSED (superseded by card-free Render + Turso + Cloudflare Pages prep at end of log)
- Oracle Cloud Free Tier signup blocked at card verification step
- Mumbai region VM capacity unavailable when last attempted
- Pivoted to local development (libSQL local file + Turso cloud target)
- No action until Mumbai VM capacity available or alternative free tier found

## Phase D — Worker Service (Rust cron): COMPLETE
- `services/worker` — 5 clap subcommands via `worker <command>`, shared libSQL connection + `tracing` logging (`RUST_LOG`, `LOG_FORMAT=json` default):
  - **D1 `portal-sync`** (`src/portal.rs`) — decrypts stored portal credentials (`PORTAL_CRED_KEY`), best-effort sync into `portal_snapshots`, records outcome on the connected account; CAPTCHA limitation means manual import stays primary
  - **D2 `scrape-opportunities`** (`src/scrapers.rs`) — placement-cell RSS (`PLACEMENT_RSS_URL`), Internshala (`INTERNSHALA_LISTINGS_URL`), LinkedIn public jobs (`LINKEDIN_JOBS_URL`) → `opportunities` rows with stable IDs, deadline parsing, type inference
  - **D3 `ocr-pipeline`** (`src/ocr.rs`) — pending `file_uploads` → download → local text extraction (PDFs via `pdf-extract`, images via `ocrs` + `rten`, models from `OCRS_MODEL_DIR`) → Gemini vision fallback when local OCR is unavailable → structuring via Gemini JSON (`GEMINI_API_KEY`, `GEMINI_MODEL` default `gemini-2.0-flash`) or deterministic heuristics → writes `courses` / `pyq_papers` / `questions` / `topics` or `syllabi` (`source_type='ocr'`) + `topics`, then updates `file_uploads` (`status`, `ocr_text`, `error`, `processed_at`)
  - **D4 `send-reminders`** (`src/reminders.rs`) — streaks, campus events, quests, application deadlines → Expo Push (`exp.host`), deduplicated via `reminder_log` (UNIQUE user_id + kind + ref_id); failed pushes are released for retry
  - **D5 `generate-pdfs`** (`src/pdf.rs`) — typst → mock papers, resumes, GapMap reports; written to `PDF_OUTPUT_DIR`, uploaded to Supabase Storage when configured (`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`/`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`), recorded in `generated_pdfs`
- `src/util.rs` — stable IDs, typst/string escaping, truncation helpers, env helpers
- `.github/workflows/worker.yml` — scheduled runs (`portal-sync` 01:00, `scrape-opportunities` 02:00/14:00, `ocr-pipeline` 02:30, `send-reminders` every 6 h, `generate-pdfs` 03:00 UTC) + `workflow_dispatch` with command choice (`all` or any single command); secrets `DATABASE_URL`, `TURSO_AUTH_TOKEN`, `LIBSQL_AUTH_TOKEN`, `PORTAL_CRED_KEY`, `GEMINI_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, vars `GEMINI_MODEL`, `OCRS_MODEL_DIR`, source URLs, `SUPABASE_BUCKET`
- 31 unit tests (portal crypto roundtrip, RSS/Internshala/LinkedIn parsers, OCR JSON + heuristic parsers, PDF typst rendering for all 3 document types, reminder windows/IDs/formatting, util helpers); `cargo clippy -p worker --all-targets -- -D warnings` clean

## Phase D Errors Encountered & Fixes

| # | Error | Fix |
|---|-------|-----|
| 1 | `Box<dyn Error>` Sized mismatch in worker | Added `type BoxError = Box<dyn Error + Send + Sync>;` |
| 2 | Unused imports `CoreResult`/`params` | Removed unused imports |
| 3 | `idk_core` dependency unused in worker | Removed from worker Cargo.toml |
| 4 | PDF test helper args mismatched after typst rework | Fixed test call + documented `generated_pdfs` metadata |
| 5 | `sanitize_filename` byte-slicing could panic on multibyte names | Char-based `.chars().take(64)` |
| 6 | Internshala title selector + clippy lints in `ocr`/`scrapers` | Adjusted selector + lint fixes |
| 7 | `worker.yml` run step swallowed failures with `|| echo` | Removed fallback so scheduled runs fail loudly |

---

## Phase E — Core Domain Logic (Rust, idk_core): COMPLETE
All 5 domain modules created + tested:

| Module | File | Purpose | Tests |
|--------|------|---------|-------|
| pyq_clustering | `crates/core/src/pyq_clustering.rs` | Cluster PYQs by topic with year-frequency weights; likelihood_score() 0-100 prediction | 4 tests |
| weightage | `crates/core/src/weightage.rs` | Topic weightage 0-100; sort_by_weightage(); Priority enum | 4 tests |
| streak | `crates/core/src/streak.rs` | Check-in continuity/reset, XP, level-up, boss-fight detection; streak_status() read-only | 8 tests |
| grading | `crates/core/src/grading.rs` | Weighted rubric grading (0-100); grade_mock_attempt(); letter_grade() | 7 tests |
| gap_analysis | `crates/core/src/gap_analysis.rs` (new) | Internal marks + syllabus coverage → weak/strong topics, priority, fix plan | 4 tests |

- `crates/core/src/lib.rs` — Added `pub mod` declarations for all 5 modules + module docs
- `cargo test -p idk_core` → **26/26 tests pass** (0 failures)

## Phase E Errors Encountered & Fixes

| # | Error | Fix |
|---|-------|-----|
| 1 | `gap_analysis.rs`: `Vec<FixStep>` vs iterator mismatch (missing `.collect()`) | Added `.collect()` to fix_plan iterator |
| 2 | `grading.rs`: `percentage` computed as 0-1 instead of 0-100 | Added `* 100.0` to weighted percentage calc |
| 3 | `streak.rs`: First check-in (`last_activity_date = None`) incorrectly set `streak_broken = true` | Added explicit `None` arm that starts streak at 1 without breaking |
| 4 | `grading.rs` test: expected 65% → "B" but thresholds map 65% → "B-" | Updated test assertion to match "B-" threshold |

**Warnings remaining (non-blocking):**
- `hex` unused workspace dependency
- `anyhow` unused dependency in core
- `serde_json` unused dependency in core
- `DateTime`, `Utc` unused imports in streak.rs
- `xp_gained` unused assignment in streak.rs

---


## Phase F — Next.js Share Pages `/s/[slug]`: COMPLETE
- `apps/site/lib/share.ts` (new) — `fetchShare(slug)` API client hitting `GET /share/:slug`; `SHARE_TYPES` map
- `apps/site/app/s/[slug]/components/ShareLayout.tsx` (new) — client component (`"use client"`) with copy-to-clipboard share link + open link actions, header badge/meta
- `apps/site/app/s/[slug]/components/ShareRenderer.tsx` (new) — dispatcher mapping `share_type` → renderer component
- `apps/site/app/s/[slug]/components/renderers/` (new, 8 renderers):
  - MockPaperRenderer, GapReportRenderer, StreakCardRenderer, ResumeRenderer,
  - PortfolioRenderer, OppListRenderer, CampusMapRenderer, GuessrChallengeRenderer, SprintCardRenderer
- `apps/site/app/s/[slug]/page.tsx` — rewritten: fetches share from API on server, 404s if missing, wraps with `ShareLayout` + `ShareRenderer`
- `apps/site/app/globals.css` — added share page styles (layout, header, renderer cards, placeholders, footer buttons)
- `npx tsc --noEmit` → 0 errors
- `npx next build` → compiled successfully, `/s/[slug]` prerendered (87.8 kB first load)

**Note:** API `POST /share` returns 500 on local dev because the local `data/app.db` may not have the `share_links` migration applied yet. This is a pre-existing DB migration issue, not a Phase F frontend blocker. The frontend share page builds and works once the API returns share data.

## Phase F Errors Encountered & Fixes

| # | Error | Fix |
|---|-------|-----|
| 1 | `ShareLayout` used `useState` but was a Server Component (`"use strict"`) | Changed to `"use client"` directive |
| 2 | `POST /share` returns 500 locally | Pre-existing: local `data/app.db` likely missing `share_links` migration; not a Phase F blocker |

---

## Post-Phase F Fixes — Next.js cache error + DB/share 500 + dynamic share pages: COMPLETE

### Bug 1 — Next.js "Server Error: Cannot find module './378.js'"
- Cause: stale/corrupted `apps/site/.next` webpack cache
- Fix: deleted `.next`, killed node processes, restarted via `pnpm --filter site dev` from repo root (note: running `pnpm dev` inside `apps/site` fails with ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL — always run from root with `--filter site`)
- Verified: localhost:3000 renders "Campus Gear — College Companion" cleanly

### Bug 2 — "fix the db issue": `POST /share` returned 500
- Root cause (NOT a missing migration — all 27 tables already existed):
  1. libSQL enforces foreign keys by default; `share_links.owner_id → users(id)` rejects unknown owners, and the error was swallowed by `.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)` with no logging → opaque 500
  2. `INSERT INTO share_links` omitted the `id` column → rows stored with `id = NULL` (SQLite TEXT PRIMARY KEY allows NULL)
- Fixes:
  - `services/api/src/db.rs` — auto-applies `migrations/001_initial.sql` (via `include_str!` + `conn.execute_batch`) on every startup (idempotent `CREATE ... IF NOT EXISTS`); creates parent dir for `file:` URLs; logs "database ready (schema ensured)"
  - `services/api/src/share.rs` — rewritten with `ApiError { status, message }` → JSON `{"error": ...}` responses + `tracing::error!` logs; validates `share_type` against the 9 known types (400 listing valid ones); checks owner exists via `SELECT 1 FROM users WHERE id = ?1` (400 with "register via POST /auth/register first" hint); INSERT now includes `id = Uuid::new_v4()`; unknown slug → 404 JSON `{"error":"share '...' not found"}`; view-increment failure is non-fatal (`tracing::warn!`)
  - `scripts/db-check.js` (new) — Node `node:sqlite` helper: lists tables + row counts; `--migrate` applies 001 via `db.exec`
- Rebuild note: `cargo build -p api` failed with "failed to remove target\debug\api.exe — Access is denied" because the old API process locked the exe → found owner via `Get-NetTCPConnection -LocalPort 8080 -State Listen`, killed PID, rebuilt
- Verification (curl with JSON body files — PowerShell mangles inline JSON and single quotes):
  - bad owner → `400` `{"error":"owner 'nonexistent-user' does not exist; register via POST /auth/register first"}`
  - bogus share_type → `400` `{"error":"unknown share_type 'bogus_type'; expected one of: mock_paper, gap_report, streak_card, resume, portfolio, opp_list, campus_map, guessr_challenge, sprint_card"}`
  - valid → `200` `{"slug":"7513fe97","url":"/s/7513fe97"}`
  - DB row has proper UUID `id`; `GET /share/7513fe97` → 200 with views incrementing; `GET /share/doesnotexist` → `404` JSON error

### Bug 3 — share page `/s/[slug]` could not render runtime slugs
- Cause: `apps/site/next.config.js` had `output: "export"` (static export), which requires every dynamic param to be pre-rendered by `generateStaticParams()` → "Page is missing param in generateStaticParams()" 500 for any runtime slug
- Fixes:
  - `apps/site/next.config.js` — removed `output: "export"` (site now runs as a Node server, matching the VM deployment plan); kept `images.unoptimized`
  - `apps/site/lib/share.ts` — `fetchShare` uses `{ cache: "no-store" }` so share data is always fresh
  - `apps/site/app/s/[slug]/components/ShareLayout.tsx` — `window.location.origin` was read during SSR → "ReferenceError: window is not defined"; origin now resolved in `useEffect` with a relative `/s/{slug}` fallback
- Verified in browser: `http://localhost:3000/s/7513fe97` renders (MOCK PAPER badge, slug, "3 views", renderer content, Copy link + Open link with full URL)
- Cleanup: removed tmp_*.json curl body files; deleted 3 test `share_links` rows (DB now 0 test shares); `tsc --noEmit`-level editor checks clean on edited files

---

## Phase G (part 1) — Study cluster: PYQ Oracle + GapMap + Streak: COMPLETE

Full vertical slice: Rust API endpoints + Expo app screens for the first 3 modules.

### Backend
- `services/api/migrations/002_module_data.sql` (new) — `internal_marks` (user/course/topic marks, id TEXT PK, FK CASCADE) and `gap_snapshots` (saved report_json per user/course) + indexes; auto-applied by `services/api/src/db.rs` via `MIGRATION_002` include_str + `execute_batch`
- `services/api/src/auth.rs` — new helper `user_id_from_headers(&HeaderMap) -> Result<String, StatusCode>` (Bearer → JWT decode → `claims.sub`, else 401); `me()` refactored to use it
- `services/api/src/share.rs` — added `ApiError::unauthorized(msg)` constructor
- `services/api/src/pyq.rs` (new):
  - `GET /pyq` → user's courses with paper/question counts
  - `POST /pyq/upload` → find-or-create course (case-insensitive) + syllabus unit + topics, insert paper + questions, recompute `topics.pyq_count`; returns `{course_id, paper_id, questions_added, topics_created}`
  - `GET /pyq/{course_id}` → papers, questions, and topic insights from `idk_core::pyq_clustering::cluster_pyqs` + `likelihood_score(.., current_year)`
- `services/api/src/gap.rs` (new):
  - `POST /gap/marks` → validates topics/marks, replaces `internal_marks` for user+course, maps topic names to syllabus topics (or `adhoc:<name>`), runs `idk_core::weightage::compute_weightage` → `idk_core::gap_analysis::analyze_gaps`, persists to `gap_reports` + `gap_snapshots`, returns report flattened with `report_id`
  - `GET /gap/report[?course_id=]` → latest snapshot (404 "no gap report yet — submit internal marks first")
- `services/api/src/streak.rs` (new): `GET /streak`, `POST /streak/checkin` using `idk_core::streak::{checkin, streak_status, StreakState}`; upserts `streaks` row (UPDATE then INSERT if 0 rows changed); detects `already_checked_in` before calling core checkin
- `services/api/src/main.rs` — registered the 7 new routes
- Verification (node fetch test script, all green): register/login → upload 2 papers same course (case-insensitive reuse: 2nd upload `topics_created:0`) → list (`{papers:2, questions:6}`) → detail (3 topics, `year_weights` per year, likelihood via recency decay) → marks → report (weak/strong topics, priorities, fix plan) → GET /gap/report identical → streak 0 → checkin (+10 XP, streak 1) → second checkin `already_checked_in:true` → 404 bad course, 401 no auth, 400 invalid marks all return JSON `{"error":...}`

### App (Expo)
- `apps/app/package.json` — added `@react-native-async-storage/async-storage@1.23.1`
- `apps/app/lib/api.ts` (new) — typed fetch wrapper (`api<T>`, `ApiError`) + `API_BASE`/`SITE_BASE`/`shareUrl`; auth (`register/login/me`), PYQ (`listPyqCourses/getPyqCourse/uploadPyq`), GapMap (`submitGapMarks/getGapReport`), Streak (`getStreak/streakCheckin`), Share (`createShare`)
- `apps/app/lib/auth.tsx` (new) — `AuthProvider` + `useAuth()`; persists token/user in AsyncStorage, restores on launch, `signIn/signUp/signOut`
- `apps/app/app/components/design-system.tsx` — added `CampusGearInput` (+ `styles.input`) and `disabled` prop on `CampusGearButton`
- `apps/app/app/account.tsx` (new) — sign in / sign up modal screen, signed-in view with sign out
- `apps/app/app/_layout.tsx` — wrapped in `AuthProvider`; fixed broken OTA check (was destructuring a non-existent `expoUpdates` named export from `require("expo-updates")` → now `import * as Updates` + `Updates.isEnabled` guard + try/catch); registered `account` modal screen
- `apps/app/app/(tabs)/index.tsx` — hub header now shows Sign in → `/account`, or `{name} · Sign out` when signed in
- `apps/app/app/modules/pyq-oracle.tsx` — full screen: auth gate, course list, add-paper form (dynamic question rows), course detail (topic likelihood %, papers, questions), "Share mock paper" → share URL
- `apps/app/app/modules/gapmap.tsx` — full screen: auth gate, course picker (prefills topics from course detail), marks entry rows, "Analyze my gaps" → report (coverage, weak/strong topics, fix plan), "Load latest report", "Share gap report" → share URL
- `apps/app/app/modules/streak.tsx` — full screen: auth gate, streak/XP/level cards, "Check in today" (already-checked / broken / level-up / boss-fight messages), "Share streak card" → share URL
- `apps/app/app/modules/streak.tsx` — added **XP Perks grid**: claims perks via `claimPerk(token, perkId)`, displays claimed/unclaimed state with ⬜/✅ icons, disabled while claiming, refreshes streak status on claim
- `apps/app/lib/api.ts` — added `Perk` type, `ClaimPerkResult`, `claimPerk(token, perkId)` function, `StreakStatus.perks` field
- `tsc --noEmit` on `@campusgear/app`: exit 0; editor diagnostics clean on all touched files

---

## Full-Stack Completion Pass (Slices 1–10 + Verification): COMPLETE

> Note: Design/legal/static-page Phases J–O are logged separately in `design_execution_log.md`. This section records the subsequent end-to-end feature slices, hardening, and verification across `services/api`, `apps/site`, and `apps/app`.

### Summary of Changes & Improvements

| Slice | Module / Area | Key Files | What Changed |
|---|---|---|---|
| **1** | **My Stuff Drawer & Header** | `apps/site/app/components/OpenMyStuffButton.tsx`, `PortalNavLink.tsx`, `MyStuffDrawer.tsx`, `apps/site/app/page.tsx`, `apps/site/app/globals.css` | Hero `My Stuff` / `Around School` dual-entry doors (`.door-card`, `.sticker-chip` / `.sticker-chip--alt`); `OPEN_MY_STUFF_EVENT` (`"cg:open-my-stuff"`) links hero button to sticky header drawer (`PortalNavLink`); `MyStuffDrawer` loads `getPortalSnapshot`, `getStreak`, `getSprints`, `listPyqCourses` via `Promise.allSettled`, supports pinned PYQ courses in `localStorage` (`cg_pinned_pyq_courses`), Escape close, and focus restore. |
| **2** | **PortalFeeder** | `services/api/src/portal.rs` | Expanded CUIMS scraper/parser and sync health reporting (`credential_health`, snapshot storage, diff summary). Live UI shows connected student ID, health pill, and stored snapshots. |
| **3** | **GapMap** | `services/api/src/gap.rs`, `services/api/src/lib.rs`, `apps/site/lib/api.ts`, `apps/site/app/components/modules/GapMap.tsx` | Added `build_summaries` (category + semester rollups), `gap_reports` + `gap_snapshots` persistence, and `POST /gap/from-portal` (`gap::from_portal`). Web UI auto-analyzes from CUIMS, loads latest report, silently catches empty-state `404` on mount, and preserves manual entry fallback. |
| **4** | **FirstResume** | `services/api/src/resume.rs`, `services/api/src/lib.rs`, `apps/site/lib/api.ts`, `apps/site/app/components/modules/FirstResume.tsx` | 4 built-in templates (`Classic`, `Modern`, `Minimal`, `Tech`), custom template upload (`.json` / `.txt` / `.md`), profile + CUIMS autofill, and versioned resume history. |
| **5** | **PYQ Oracle** | `services/api/Cargo.toml`, `services/api/src/pyq_extract.rs`, `services/api/src/pyq.rs`, `services/api/src/lib.rs`, `services/api/src/share.rs`, `apps/site/lib/api.ts`, `apps/site/app/components/modules/PyqOracle.tsx` | Base64 JSON syllabus & PYQ paper file upload routed through a dedicated 10 MB `DefaultBodyLimit` sub-router (global API limit remains 1 MB), extraction pipeline, and `+ Upload syllabus` / `+ Add PYQ paper` UI. |
| **6** | **Opportunity Radar** | `services/api/src/opportunities.rs`, `apps/site/lib/api.ts`, `apps/site/app/components/modules/OpportunityRadar.tsx` | Live scraping for `internshala.com`, `devpost.com`, and `unstop.com`; `infer_branch_from_portal` match scoring; SSRF hardening via `is_safe_live_url` (HTTPS-only allowlist, rejects IP literals including bracketed IPv6, `Policy::none()` redirects, 8 s timeout); web `Refresh`, type filters, match %, and eligibility badges. |
| **7** | **ShellQuest** | `services/api/src/quest.rs`, `apps/site/lib/api.ts`, `apps/site/app/components/modules/ShellQuest.tsx` | Track rotation + difficulty scaling across 6 tracks / 16 quests (Git & GitHub, Linux Essentials, Bash Scripting, Python Basics, SQL Starter, JavaScript Essentials). |
| **8** | **VivaBot** | `services/api/src/viva.rs`, `apps/site/lib/api.ts`, `apps/site/app/components/modules/VivaBot.tsx` | Added `generation_mode`, `follow_up_prompt`, `next_difficulty`, `recommend_next_difficulty`, `build_follow_up`, `parse_llm_questions_json`, and optional `try_generate_llm_questions` (`GEMINI_API_KEY`, `GEMINI_MODEL` default `gemini-2.0-flash`, 12 s timeout, `Policy::none()`, `x-goog-api-key` header) with deterministic template fallback (including a 4th easy template). Unit tests: `parses_strict_llm_question_json`, `adaptive_difficulty_and_followup_work`. |
| **9** | **CampusMap & CampusGuessr** | `apps/site/app/components/modules/CampusOsmMap.tsx` (new), `CampusMap.tsx`, `CampusGuessr.tsx`, `services/api/src/guessr.rs` | Zero-dependency embedded OpenStreetMap iframe (`pointerEvents: "none"` overlay) with clickable building markers, pin-drop interaction (`droppedPin` + `submitCoords`), dashed SVG distance line between `guessPin` and `actualPin`, and `Open in OSM ↗` link. Unit test: `haversine_and_scoring_match_campus_scale`. |
| **10** | **CampusCal (Mobile)** | `apps/app/app/modules/campuscal.tsx` | Persisted RSVPs in `AsyncStorage` scoped per user (`campuscal_rsvps_v1_${user?.id ?? "guest"}`). |

### Key Design Decisions & Trade-offs

1. **Base64 JSON uploads on a 10 MB sub-router instead of `multipart/form-data`** (`services/api/src/lib.rs`)
   - *Why:* `services/api` uses `axum 0.8` without the `multipart` feature. Keeping a dedicated 10 MB `DefaultBodyLimit` sub-router avoids an extra multipart dependency/parser while keeping the global body limit tight at 1 MB.
   - *Trade-off:* ~33% payload overhead from base64 encoding; acceptable for student syllabi/PYQ uploads.
2. **Strict outbound URL hardening on live opportunity scraping** (`services/api/src/opportunities.rs`)
   - *Why:* `is_safe_live_url` prevents SSRF by enforcing HTTPS, an explicit domain allowlist (`internshala.com`, `devpost.com`, `unstop.com`), IP-literal rejection (including bracketed IPv6), disabled redirects (`Policy::none()`), and an 8 s timeout.
3. **Optional Gemini integration with deterministic fallback** (`services/api/src/viva.rs`)
   - *Why:* Free-tier ₹0 constraint + unverified flash RPM/RPD limits. When `GEMINI_API_KEY` is absent or fails, VivaBot falls back transparently to local templates (`source !== "llm"`), keeping the module usable offline and under quota.
4. **Zero-dependency OSM embed overlay** (`apps/site/app/components/modules/CampusOsmMap.tsx`)
   - *Why:* Avoids heavyweight native/map SDK dependencies on web while supporting pin-drop guessing and building highlights. `pointerEvents: "none"` on the iframe prevents OSM tile drag/scroll from swallowing marker/pin-drop events.
   - *Trade-off:* Depends on external `openstreetmap.org` availability (navigating away aborts in-flight iframe requests, which is expected).
5. **Preserve `GET /gap/report` returning `404` when no report exists** (`services/api/src/gap.rs`)
   - *Why:* Explicit empty-state API contract (`"no gap report yet — submit internal marks first"`). The web client catches `404` quietly; dev console shows 2 expected `404` network logs under React StrictMode until a report is saved.
6. **User-scoped `AsyncStorage` key for mobile CampusCal RSVPs** (`apps/app/app/modules/campuscal.tsx`)
   - *Why:* `campuscal_rsvps_v1_${user?.id ?? "guest"}` prevents RSVP state from leaking across accounts on a shared device.

### Verification Results

- `cargo test --workspace`: **96/96 passed** (0 failed) — `api` unit: 28, `api` integration: 11, `idk_core`: 26, `worker`: 31.
- `npx tsc --noEmit`: `apps/site` exit **0**, `apps/app` exit **0**.
- `cargo build -p api`: exit **0**; live `api.exe` verified on `http://0.0.0.0:8080`.
- Playwright sweep across `/` and all 15 `/modules/<slug>` routes: **16/16 HTTP 200**, non-empty, zero error boundaries.
  - Verified `MyStuffDrawer` open/close via DOM click, `cg:open-my-stuff`, Escape, and Close button.
  - Confirmed `campusmap` OSM `<iframe>`, `opportunity-radar` (`All (24)`, `↻ Refresh`), `first-resume` (4 templates, custom upload, CUIMS autofill), `pyq-oracle`, `vivabot`, `shellquest`, `gapmap`, `campus-guessr`, and `portal-feeder` controls render cleanly.
  - *Gotcha recorded:* In VS Code's integrated Chromium browser at `window.devicePixelRatio === 1.25`, Playwright synthesized mouse clicks offset onto overlapping header/card elements even though `document.elementFromPoint` hit the buttons cleanly. No CSS workaround was added.
  - *Gotcha recorded:* `campusmap` blocks `waitUntil: "networkidle"` due to external OSM tiles; use `domcontentloaded` + short settle wait.

### Documentation Drift & Known Issues

- **Crate rename (resolved):** Earlier sections of this log (Phases A2, D, E) were corrected from `campusgear_core` to the actual crate name `idk_core` (`crates/core/Cargo.toml`).
- **Git PATH note:** `git.exe` is installed at `C:\Program Files\Git\cmd\git.exe`, not on the default PowerShell `PATH` (3 modified plan docs + untracked workspace directories awaiting commit).
- **PortalFeeder snapshot rows:** Existing stored snapshots render empty `<p className="mod-item-text">` elements when `field_a` / `field_b` are empty in `data/app.db`.
- **Stale text/comments:** `services/api/src/portal.rs:466` still says `"Automated CUIMS sync is coming soon."`; `apps/app/app/modules/{gapmap,pyq-oracle,streak}.tsx` line-1 comments still say `// ... — placeholder screen`.
- **Mobile parity gaps (`apps/app`):** `first-resume.tsx` (custom template upload & CUIMS autofill), `vivabot.tsx` (`follow_up_prompt`, `generation_mode`, `next_difficulty`), `pyq-oracle.tsx` (base64 file upload), `campusmap.tsx` & `campus-guessr.tsx` (external OSM link only — no embedded map/pin-drop widget).
- **Pending external/infra work:** Production `JWT_SECRET` / `PORTAL_CRED_KEY` (replacing dev fallback warnings), optional `GEMINI_API_KEY` / `SUPABASE_URL` / `SUPABASE_SERVICE_KEY`, live CUIMS CAPTCHA login/sync test, Expo Go / EAS build test, Phase C deployment (Oracle Cloud blocked on card verification & Mumbai capacity; card-free Render + Turso + GitHub Actions + Cloudflare Pages path prepared — see the Phase C prep entry at the end of this log), and unverified `VERIFICATION.md` items (Groq chat limits, R2 card-at-checkout rule, Gemini flash exact free quotas, OSM Overpass CU campus coverage).


### Errors hit & fixed
- `CampusGearButton` does not accept `size` prop → removed `size="small"` from perk claim buttons
- `create_file` refuses existing files (`_layout.tsx`, `(tabs)/index.tsx`) → switched to `replace_string_in_file`
- Corrupted `design-system.tsx` from an earlier edit (split `export function LoadingState`, left `input:` style outside the stylesheet) → noticed on read, repaired both spots; editor diagnostics clean
- PowerShell `cargo build` piped to `Select-Object` can report exit code 1 while the build actually finished — check for "Finished" text instead
- Stale `api.exe` locks `target\debug\api.exe` — kill PID on port 8080 (`Get-NetTCPConnection -LocalPort 8080 -State Listen`) before rebuild, then restart `.\target\debug\api.exe` from repo root
- Cleanup: deleted `tmp_phaseg_test.js` / `tmp_cleanup.js`; deleted phaseg_% test user via node:sqlite (cascade wiped courses/papers/questions/marks/reports/snapshots/streaks/shares); `GET /health` → `{"status":"ok"}`

---

## Phase G (part 2) — Speaking & skills cluster: VivaBot + ToastTech + ShellQuest: COMPLETE

Full vertical slice: Rust API endpoints + Expo app screens + site share renderers for modules #2, #4 and #6.

### Backend
- `services/api/migrations/003_module_data2.sql` (new) — `toast_metrics` (per-session word count, duration, toast score, filler breakdown JSON; FK → `speaking_sessions` CASCADE) and `quest_completions` (per-user quest rows, `UNIQUE(user_id, quest_id)`) + indexes; auto-applied by `services/api/src/db.rs` via `MIGRATION_003` include_str + `execute_batch`
- `services/api/src/viva.rs` (new):
  - `POST /viva/session` — body `{course_id?, topic_name?, mode?, count?}` (count clamped 1–8, default 3); pulls questions from the PYQ bank (course and/or topic match) and tops up from 6 built-in templates; questions JSON stored in `viva_sessions.feedback`; returns `{session_id, topic_name, mode, questions:[{question_text, marks, source: "pyq"|"generated"}]}`
  - `POST /viva/grade` — body `{session_id, answers[]}` (count must match); keyword-based rubric per answer (Relevance 40% / Depth 35% / Clarity 25%) graded with `idk_core::grading::grade`; overall via `grade_mock_attempt`; persists score + transcript + results JSON; returns overall `GradeResult` + per-answer `{question_text, answer_text, result, key_terms, matched_terms}`
  - `GET /viva/sessions` — last 20 sessions `{id, topic_name, mode, score, letter_grade, created_at}`
- `services/api/src/toast.rs` (new):
  - `POST /toast/record` — body `{title?, duration_seconds, transcript}`; computes words, WPM, single + phrase filler counts (`um, uh, like, basically, actually, literally…`, `you know, i mean, sort of…`), toast score (50% pace 120–160 wpm + 50% filler-rate penalty) and coaching tips; writes `speaking_sessions` + `toast_metrics`; returns full breakdown
  - `GET /toast/metrics` — aggregates `{sessions_count, avg_wpm, avg_filler_rate_pct, best_toast_score, total_speaking_seconds}` + last 50 sessions
- `services/api/src/quest.rs` (new):
  - static catalog: 5 tracks (git, linux, bash, python, sql) × 3 quests = 15 quests, 10–15 XP each, 30 XP per level; answers normalized (trim/lowercase/collapse spaces/strip punctuation)
  - `GET /quests` — per-track progress (`current_level`, `xp`, `xp_to_next_level`, completed flags) + totals; answers never exposed
  - `POST /quest/complete` — `{quest_id, answer}` → `{correct, already_completed, xp_gained, level_up, message, hint, track}`; wrong answers return the hint; completion idempotent; `quest_tracks` kept in sync (update-then-insert)
- `services/api/src/share.rs` — `SHARE_TYPES` extended 9 → 12: `viva_card`, `toast_card`, `quest_card`
- `services/api/src/main.rs` — registered the 7 new routes
- Verification (node fetch test script, 48 checks all green): viva generated + PYQ-bank sessions, grading differentiation (good answer ~73% vs blank F), answer-count/404/400/401 errors, history persistence; toast filler breakdown (`um ×N`, `you know`), wpm, score 63.9 for filler-heavy vs 100 for clean speech, metrics aggregates; quests wrong→hint, correct→+XP, repeat→`already_completed`, level-up at 30 XP, totals updated; new share types create + fetch

### App (Expo)
- `apps/app/lib/api.ts` — added VivaBot (`startVivaSession/gradeViva/listVivaSessions` + `GradeResult` types), ToastTech (`recordToast/getToastMetrics`), ShellQuest (`listQuests/completeQuest`), extended `ShareType` union with the 3 new card types
- `apps/app/app/modules/vivabot.tsx` — full screen: topic input or PYQ course chips, start viva, questions with "Read aloud" (expo-speech) + multiline answers, graded results (overall %, letter, per-criterion feedback, key/matched terms), "Share viva card", past sessions list
- `apps/app/app/modules/toasttech.tsx` — full screen: title/duration/transcript form, analysis result (toast score, wpm, fillers + per-word breakdown, coaching tips), progress metrics (averages, best score, recent sessions), "Share toast card"
- `apps/app/app/modules/shellquest.tsx` — full screen: total XP card, per-track cards with level + progress bar, inline quest solving (input, hint reveal, wrong→hint, correct→XP/level-up), "Share quest card"
- `tsc --noEmit` on `@campusgear/app` and site: exit 0; editor diagnostics clean on all touched files

### Site (Next.js)
- `apps/site/lib/share.ts` — `SHARE_TYPES` labels += `viva_card: "VivaBot Card"`, `toast_card: "ToastTech Card"`, `quest_card: "ShellQuest Card"`
- `apps/site/app/s/[slug]/components/renderers/{VivaCard,ToastCard,QuestCard}Renderer.tsx` (new, placeholder cards matching existing stubs) + registered in `ShareRenderer.tsx`

### Errors hit & fixed
- Test-script issues only (no server bugs): 422-before-401 when a no-token request was missing a required JSON field (axum extractor runs before the handler), and a stray test line that pre-completed a quest with the right answer — both fixed in the test script
- Cleanup: deleted `tmp_phaseg2_test.js` + `tmp_cleanup_g2.js`; deleted phaseg2% test users via node:sqlite (cascade wiped courses/papers/questions/viva_sessions/speaking_sessions/toast_metrics/quest_completions/quest_tracks/shares); `GET /health` → `{"status":"ok"}`

---

## Phase G (part 3) — Final 9 modules: Opportunity Radar, StudentPass, FirstResume, GigStart, BuildSprint, CampusMap, Campus Guessr, CampusCal, Portal feeder: COMPLETE — Phase G DONE

Full vertical slice for all 9 remaining module tiles: Rust API endpoints + Expo app screens + site share renderers + hub tiles.

### Backend
- `services/api/migrations/004_module_data3.sql` (new) — `resume_docs` (generated resume content JSON + version + ats_score, FK → users CASCADE) and `sprint_logs` (per-day notes/proof URL, FK → sprints CASCADE) + 10 indexes; wired in `services/api/src/db.rs` via `MIGRATION_004` include_str + `execute_batch` (also seeds `opportunities` ×8 and `guessr_photos` ×8)
- `services/api/src/opportunities.rs` (new): `GET /opportunities` — profile-aware matching (branch, year, cgpa) → per-opportunity `match_score` (0–100, eligible flags, `days_left`), sorted by score desc; `POST /opportunities/apply` — save/apply toggle (`opp_matches`); 400 empty / 404 unknown
- `services/api/src/pass.rs` (new): `GET /pass` — 7 seeded student benefits (GitHub Student Pack, JetBrains, Figma, Notion, Azure, Canva, Autodesk) with claimed state + counts; `POST /pass/generate` — idempotent generation; `POST /pass/claim` — claim a benefit (400/404 errors)
- `services/api/src/resume.rs` (new): `POST /resume/generate` — builds ATS-friendly resume content from profile + optional education/skills/projects/experience, returns `ats_score` + `ats_tips`; `GET /resumes` (latest 20 summaries); `GET /resume/{id}`
- `services/api/src/gig.rs` (new): `GET /gigs` — saved gig profiles + 8 seeded earning ideas (category, price range, first steps, platforms); `POST /gig/profile` — create micro-gig profile (`skill` required → 400)
- `services/api/src/sprint.rs` (new): `GET /sprints` — active sprints with full daily logs + 5 seeded 30-day challenges; `POST /sprint/join` (total_days clamped 7–120); `POST /sprint/day` — log next day, marks completion (`just_completed`), 400 already completed / 404 unknown
- `services/api/src/campusmap.rs` (new): `GET /campus/buildings` (public, no auth) — 9 campus buildings for Chandigarh University with categories, tips, lat/lng + map center
- `services/api/src/guessr.rs` (new): `POST /guessr/round` (auth) — deal mode (`{photo}`) / grade mode (`{result}`) using haversine distance against 8 seeded campus photos; score bands 1000/800/600/400/200/100 with messages; `GET /guessr/leaderboard` — top-10 + personal stats/rank
- `services/api/src/cal.rs` (new): `GET /cal/events` (public) — public events ordered by start time; `POST /cal/events` (auth) — add club event (title/club_name/starts_at required)
- `services/api/src/portal.rs` (new): `POST /portal/sync` (auth) — manual CUIMS snapshot (attendance/marks/timetable/results JSON payload), creates/updates `portal_accounts`; `GET /portal/snapshot` — account status + latest 20 snapshots
- `services/api/src/share.rs` — `SHARE_TYPES` extended 12 → 15: `pass_card`, `gig_card`, `cal_card`
- `services/api/src/main.rs` — registered 9 new modules + 19 new routes
- Verification: node fetch test script — **68/68 API checks green** (all 9 modules: happy paths, auth/400/404 errors, idempotency, clamping, scoring bands, leaderboard, snapshot lifecycle, new share types)

### App (Expo)
- `apps/app/lib/api.ts` — typed client sections for all 9 modules (Opportunity/Pause/Resume/Gig/Sprint/CampusMap/Guessr/Cal/Portal types + functions), `ShareType` union extended with the 3 new card types
- Screens (all placeholder screens replaced with functional UIs; public read screens work without login where API allows):
  - `apps/app/app/modules/opportunity-radar.tsx` — profile card, matched opportunities with deadline/time-left/CGPA/eligibility rows, save toggle, `opp_list` share
  - `apps/app/app/modules/studentpass.tsx` — generate + claim benefits, claimed counts, `pass_card` share
  - `apps/app/app/modules/first-resume.tsx` — resume form (title/skills/education/projects/experience), ATS score + tips, saved resumes list, resume share
  - `apps/app/app/modules/gigstart.tsx` — gig profile builder, profiles with packages/pricing, earning-ideas catalog, `gig_card` share
  - `apps/app/app/modules/buildsprint.tsx` — join challenges, day-by-day logging with notes/proof URL, progress + completion, daily logs, `sprint_card` share
  - `apps/app/app/modules/campusmap.tsx` — public building guide with category filter, tips, coordinates, `campus_map` share when signed in
  - `apps/app/app/modules/campus-guessr.tsx` — play round (emoji + hint → pick building), score/distance result card, personal stats, leaderboard, `guessr_challenge` share
  - `apps/app/app/modules/campuscal.tsx` — public event list + signed-in add-event form, `cal_card` share
  - `apps/app/app/modules/portal-feeder.tsx` (new) — manual CUIMS snapshots (attendance/marks/timetable/results), portal account status, saved snapshot history
- `apps/app/app/(tabs)/index.tsx` — added `portal-feeder` tile (15 modules total on hub)
- `tsc --noEmit` on `@campusgear/app`: exit 0; editor diagnostics clean on all 9 screens + hub

### Site (Next.js)
- `apps/site/lib/share.ts` — labels += `pass_card: "StudentPass Card"`, `gig_card: "GigStart Card"`, `cal_card: "CampusCal Card"`
- `apps/site/app/s/[slug]/components/renderers/{PassCard,GigCard,CalCard}Renderer.tsx` (new) + registered in `ShareRenderer.tsx`
- `pnpm --filter site exec tsc --noEmit`: exit 0

### Errors hit & fixed
- Minor: share-link card in GigStart/BuildSprint initially rendered under the first card rather than the shared one — fixed by tracking `shareForId`
- Cleanup: deleted `tmp_phaseg3_test.js`, removed phaseg3 test users + their data (resumes, opp_matches, passes, gig_profiles, sprints, guessr_rounds, portal accounts/snapshots, share_links, test cal event) via node:sqlite; seeded opportunities + guessr_photos kept; `GET /health` → `{"status":"ok"}`

---


## Phase H — Portal feeder v2 (encrypted creds + manual paste import): COMPLETE

MVP: CUIMS blocks automated logins with CAPTCHA, so credentials are stored once (encrypted) + manual CAPTCHA solve on refresh + paste import fallback.

### Backend (Rust axum)
- `services/api/src/portal.rs` — Phase H additions:
  - `POST /portal/connect` — stores (or updates) encrypted portal credentials (password) via chacha20poly1305 AEAD (hex(nonce || ciphertext)); returns `portal_account_id` + `synced`
  - `POST /portal/disconnect` — clears `encrypted_creds`, keeps account + snapshots; returns `cleared`
  - `GET /portal/status` — adapter info: `adapter:"CUIMS"`, `automated:false`, message explaining CAPTCHA blocker + manual paste fallback
  - `POST /portal/attempt-sync` — best-effort sync; always `sync_status:"captcha_required"`, `automated:false`
  - `POST /portal/import` — paste raw CUIMS text (`raw_text`) + `snapshot_type`; best-effort `parse_pasted()` (tab/pipe/comma split) → structured records; persists to `portal_snapshots`; returns `snapshot_id` + `parsed_count` + `preview`
  - `encrypt_cred()` / `decrypt_cred()` — chacha20poly1305, dev fallback key exactly 32 bytes
  - `parse_pasted()` — handles "attendance", "marks", "timetable", "results" snapshot types; splits on tab/pipe/comma
- Error fix: dev fallback key was 33 bytes → ChaCha20Poly1305 panicked on `Key::from_slice`; fixed to exactly 32 bytes
- `cargo build -p api` → Finished (12 pre-existing warnings, binary produced)

### Worker (Rust)
- `services/worker/src/main.rs` — already had `get_portal_account()`, `insert_portal_snapshot()`, `decrypt_cred()` from prior session
- `cargo build -p worker` → Finished (6 pre-existing warnings, binary produced)

### Frontend (Expo app)
- `apps/app/app/modules/portal-feeder.tsx` — Phase H UI upgrade:
  - Connect card: user ID + password inputs + "Stay logged in" toggle + Connect/Disconnect/Attempt sync buttons
  - Paste import card: snapshot-type selector + multi-line paste text area + Import button
  - CAPTCHA notice banner + sync status display (adapter, automated, last sync, snapshots)
  - Uses `portalConnect`, `portalDisconnect`, `portalStatus`, `portalAttemptSync`, `portalImport` handlers
  - `TYPE_PLACEHOLDERS` constant for import type hints; `theme.accent` fix (was `theme.primary`)
- `apps/app/lib/api.ts` — already had portalConnect, portalDisconnect, portalStatus, portalAttemptSync, portalImport functions + types (ConnectRequest, ImportRequest, etc.) from Phase G
- `tsc --noEmit` on `@campusgear/app` → PASSES cleanly (0 errors)

### Site (Next.js)
- `apps/site/lib/share.ts` — added `portal_card: "Portal Card"` to `SHARE_TYPES` (16th entry)
- `apps/site/app/s/[slug]/components/renderers/PortalCardRenderer.tsx` (new) — placeholder renderer for `portal_card` share type
- `apps/site/app/s/[slug]/components/ShareRenderer.tsx` — imported + registered `PortalCardRenderer` in `RENDERERS` map
- `tsc --noEmit` on site → PASSES cleanly (0 errors)

### Functional testing (Node.js fetch script, all green)
Registered/login user → GET /portal/status → POST /portal/connect (creds stored, synced:true) → POST /portal/attempt-sync (captcha_required) → POST /portal/import (3 attendance records parsed) → GET /portal/snapshot (account + snapshots) → POST /portal/disconnect (cleared:true) → GET /portal/snapshot (status:idle). All 10 steps returned 200 with expected JSON.

### Errors hit & fixed
- `cargo build` pipe to `Select-Object` reports exit code 1 while build finished — check for "Finished" text instead
- Stale `api.exe` locks `target\debug\api.exe` — kill PID on port 8080 before rebuild
- Windows PowerShell inline JSON mangling → use temp .js + node for API testing
- Dev fallback ChaCha20 key must be exactly 32 bytes (not 33)

---


## Phase I — Production hardening: COMPLETE

### Backend (Rust axum)
- `services/api/src/config.rs` (new) — env-based secrets with fail-fast production mode:
  - `JWT_SECRET` — dev fallback `dev-secret-change-in-production` + warning log; production (`IDK_ENV` / `APP_ENV` / `ENVIRONMENT` = `production`) refuses to start without it
  - `PORTAL_CRED_KEY` — 64 hex chars or raw 32 bytes (optional `0x` prefix); dev fallback (32-byte key) + warning; production refuses missing/malformed values
  - `is_production()`, `validate()` — called from `main.rs` before the server binds; startup error lists every config problem
- `services/api/src/lib.rs` (new) — API moved from `main.rs` into a library (`build_app` / `build_app_with_limits`) so integration tests drive the real router:
  - CORS via `tower-http` (any origin/methods/headers — unblocks web/dev cross-origin calls)
  - Body limit `DefaultBodyLimit::max(1 MiB)` → oversized requests get 413 before handlers run
  - JSON 404 fallback: unknown routes return `{"error":"not found"}` instead of an empty 404
- `services/api/src/ratelimit.rs` (new) — in-process fixed-window rate limiter middleware:
  - Global: 240 req/60 s per client; auth routes (`/auth/register`, `/auth/login`, `/auth/me`): 20 req/60 s
  - 429 responses are JSON `{"error":"too many requests…"}` with a `Retry-After` header
  - Client key: `ConnectInfo<SocketAddr>` → `x-forwarded-for` → `x-real-ip` → "unknown"; stale buckets pruned; disabled config passes through (tests)
  - 3 unit tests (limit + block, window reset, disabled never blocks)
- `services/api/src/main.rs` — thin binary: tracing init, `config::validate()`, `db::connect()`, `build_app()`, `PORT` env (default 8080), serving with `ConnectInfo`
- `services/api/src/auth.rs` — input validation + leak-free errors: register validates email / password ≥ 6 / name (specific 400 messages), duplicate email → 409, bad login → identical 401 for unknown user and wrong password (no user enumeration), missing/invalid token → 401 JSON; JWT signing uses `config::jwt_secret()`
- `services/api/src/portal.rs` — credential encryption key comes from `config::portal_cred_key()` (env overridable)
- `services/api/src/db.rs` — `connect_url()` split out so tests can point at isolated temp DBs; `connect()` still reads `DATABASE_URL`
- `services/api/src/share.rs` — `SHARE_TYPES` now 16 (added `portal_card`), owner FK validated (400), unknown type → 400 listing valid types, missing slug → JSON 404
- Clippy cleanup across `sprint.rs`, `gap.rs`, `opportunities.rs`, `crates/core/src/{grading,pyq_clustering,streak}.rs` (clamp, `Reverse` sort keys, NaN guard, full struct literals in tests)
- `services/worker/src/main.rs` — fixed decrypt: dev fallback key was the wrong length; now exactly 32 bytes + `PORTAL_CRED_KEY` env override matching the API; removed unused deps (`rand`, plus unused deps in `crates/core`)
- `services/api/tests/api.rs` (new) — 10 HTTP integration tests over the real router, each with its own temp SQLite DB: health, JSON 404, register validation, full auth flow (register/409/wrong-pw 401/login/me/401s), share create + view increments + 16 types, portal auth guards, full portal manual flow (connect → attempt-sync → import → snapshot → disconnect), CORS header, 413 oversized body, 429 + `Retry-After` with non-auth routes unaffected
- `cargo clippy --workspace -- -D warnings` clean (also with `--all-targets`)

### Ops
- `scripts/backup.js` (new) — consistent backup via `VACUUM INTO` (safe while the API is writing; raw copy fallback), timestamped `data/backups/app-<ts>.db`, keeps last 7 (`DB_BACKUP_KEEP` / `DB_BACKUP_DIR` overrides), verifies the backup opens and counts tables; `--restore <file>` validates the file, saves `app.db.pre-restore`, clears stale `-wal`/`-shm`; wired as `pnpm backup`
- `infra/scripts/.env.example` — documents `IDK_ENV`, `JWT_SECRET`, `PORTAL_CRED_KEY` (hex 64 or raw 32), `DATABASE_URL`, `PORT`

### Verification (all green)
- `cargo build --workspace` → Finished
- `cargo clippy --workspace -- -D warnings` → exit 0 (also `--all-targets`)
- `cargo test --workspace` → **39 passed / 0 failed** (core 26, ratelimit 3, API integration 10)
- `pnpm --filter site exec tsc --noEmit` → exit 0; `pnpm --filter app exec tsc --noEmit` → exit 0
- Live smoke test against `api.exe` on :8080 → **16/16 checks**: health, CORS header, JSON 404, register/409/401/login/me, portal status/connect/import/snapshot, 429 JSON + `Retry-After` on auth burst, `/health` still 200 after; dev-mode fallback warnings logged as designed
- Backup + restore roundtrip tested on `data/app.db` (33 tables intact)

### Errors hit & fixed
- Parallel edits to the same file corrupted three files (worker `main.rs`, `portal.rs`, `share.rs`) → repaired with sequential edits + `cargo check` loop
- `config::validate()` returns `Result<(), String>` (not a Vec) — `main.rs` initially treated it as a problem list
- Worker dev fallback key was 36 bytes (would panic at runtime) → exact 32-byte key matching the API
- `get_share` returns views before incrementing → test asserts relative `first + 1`
- PowerShell inline `node -e` quote mangling → write a temp script file instead

### Phase I follow-up — hardening round 2
- **Validator adoption** — `validator` crate wired into every API request body module (`auth`, `share`, `uploads`, `cal`, `gap`, `gig`, `guessr`, `opportunities`, `pass`, `portal`, `pyq`, `quest`, `resume`, `sprint`, `toast`, `viva`) via shared `share::validate_body<T: Validate>` (joins field messages with `"; "`, 400 `invalid request body` fallback); existing manual checks + clamps preserved (e.g. sprint days 7–120, viva answer count, toast duration > 0, portal whitespace `raw_text`)
- **Structured logging default** — `services/api/src/main.rs` `init_tracing()`: `tracing-subscriber` JSON layer by default, `LOG_FORMAT=pretty` switches to human-readable; `RUST_LOG` still filters (default `info`)
- **Offsite backup upload** — `scripts/backup.js` PUTs the backup after the local copy:
  - Supabase Storage: `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) → `/storage/v1/object/<SUPABASE_BACKUP_BUCKET|backups>/<file>` with `x-upsert: true`
  - Generic presigned URL: `BACKUP_UPLOAD_URL` (optional `{filename}` placeholder, else appended) + optional `BACKUP_UPLOAD_TOKEN` Bearer header (R2 / Oracle Object Storage)
  - No cloud env set → logs `offsite upload: skipped (...)` and exits 0; upload failure logs error and sets exit code 1
- **Ops docs + wrappers** — `infra/scripts/.env.example` rewritten (runtime, auth/crypto, DB, worker, backups, HTTPS/reverse-proxy notes); `infra/scripts/backup-cron.sh` (loads `.env`, runs `node scripts/backup.js`, documented crontab line); `infra/scripts/DEPLOYMENT.md` (GitHub Secrets table, HTTPS, backup/offsite upload)
- **Tests** — `services/api/tests/api.rs` gains `uploads_queue_and_fetch_flow` (auth guard, validator URL/course_name errors, unknown upload_type/status, create/list/detail, owner scoping → 404 for another user)
- **Verification** — `cargo build --workspace` OK; `cargo clippy --workspace -- -D warnings` and `--all-targets` clean; `cargo test --workspace` → **71 passed / 0 failed** (core 26, api 3 unit + 11 integration, worker 31); `tsc --noEmit` clean for both apps; `node --check scripts/backup.js` OK; backup.js upload path verified against a local mock HTTP server (PUT + `Authorization: Bearer <BACKUP_UPLOAD_TOKEN>` + `{filename}` substitution + 409,600-byte body) and skip path exits 0; local backup/restore roundtrip (33 tables)

---

**Complete:** Phases A1–A8, D–I
- All Rust services compile (`cargo build --workspace`) and clippy passes with `-D warnings` (also `--all-targets`)
- Worker v2 populates portal snapshots, opportunities, OCR-queued uploads, reminders, and generated PDFs; scheduled via `.github/workflows/worker.yml`
- Portal feeder v2: encrypted creds stored once + manual paste import + CAPTCHA blocker clearly communicated
- Phase I hardening: env-based secrets (fail-fast in production), CORS, 1 MiB body limit, JSON 404, rate limiting (240/min global, 20/min auth), validator on all request bodies, JSON logging default, 71 Rust tests passing, backup/restore + offsite upload (`pnpm backup`), env/deployment docs
- `tsc --noEmit` passes cleanly for both `apps/app` and `apps/site`
- Live smoke test: 16/16 checks green against the running API

**Remaining:** Phase C (Oracle Cloud blocked on card verification + Mumbai region capacity; card-free Render + Turso + GitHub Actions + Cloudflare Pages path prepared — see the Phase C prep entry at the end of this log); no code blockers elsewhere.

---

## Pre-Phase-C Completion Pass — Mobile Parity + Residual Bug Fixes: COMPLETE

### Mobile parity (`apps/app`)
- `apps/app/app/components/CampusOsmMap.tsx` (new) — cross-platform map: web embedded OSM iframe + click layer for pin drops; native percentage-coordinate campus canvas with building markers, guess/actual pins, dashed distance line, and `Open in OSM ↗` fallback. No native map SDK added (Expo Go compatible).
- `apps/app/app/modules/campusmap.tsx` — embedded `CampusOsmMap`, selected-building highlight + "Highlight on map", category chips, OSM link/share.
- `apps/app/app/modules/campus-guessr.tsx` — map-based pin-drop guessing (`submitCoords` / `submitGuess`), building-select pins, round result map with guess vs actual pins + distance line.
- `apps/app/app/modules/first-resume.tsx` — 4 built-in templates, custom template upload (web file input / native paste-base64), profile + CUIMS autofill, version history parity.
- `apps/app/app/modules/vivabot.tsx` — adaptive difficulty (`next_difficulty`, `generation_mode`, `follow_up_prompt`) UI parity.
- `apps/app/app/modules/pyq-oracle.tsx` — base64 syllabus / PYQ paper file upload parity.
- `apps/app/lib/api.ts` — matching types/client functions for the above.

### Backend / web fixes
- `services/api/src/portal.rs` — removed dangling `captcha_status` fragment left from a partial edit; restored `extract_viewstate` helper (matches worker implementation); `GET /portal/status` still reports `adapter: "CUIMS"`, `automated: false`.
- `services/api/src/pyq.rs` — removed `as i32` casts on `chrono::Utc::now().year()`; `GET /pyq` now filters out synthetic `portal-sync-*` courses.
- `services/api/src/pyq_extract.rs`, `services/api/src/streak.rs` — clippy lint fixes (`trim_start_matches` char array, `contains`).
- `services/api/src/gap.rs` — fixed `POST /gap/from-portal` `FOREIGN KEY constraint failed`: now inserts (idempotently) the per-user synthetic course row `portal-sync-{user_id}` (`code: "CUIMS"`) before persisting `gap_reports` / `gap_snapshots`, satisfying their FK to `courses(id)`.
- `apps/site/app/components/modules/PortalFeeder.tsx` — only render `<p className="mod-item-text">` when `field_a` or `field_b` is present (no empty rows).

### Repo hygiene
- `.gitignore` — added `node_modules/`, `.next/`, `.expo/`, `dist/`, `web-build/`, `data/`, `graphify-out/`.
- `execution_log.md` — corrected stale `campusgear_core` mentions to `idk_core`.

### Verification
- `cargo clippy --workspace --all-targets -- -D warnings` → clean.
- `cargo test --workspace` → **96/96 passed** (api unit 28, api integration 11, idk_core 26, worker 31).
- `npx tsc --noEmit` → `apps/site` clean, `apps/app` clean.
- `cargo build -p api` → Finished; rebuilt `api.exe` restarted on `http://0.0.0.0:8080`.
- Runtime smoke test (live API): register → login → `POST /portal/connect` → `POST /portal/import` → `POST /gap/from-portal` → **200** (`report_id`, `overall_coverage_pct: 85.0`); `GET /pyq` → `{"courses":[]}` (synthetic `portal-sync-*` hidden).

**Status:** All residual pre-Phase-C items complete.

---

## Phase C — Card-Free Deployment Preparation (Render + Turso + GitHub Actions + Cloudflare Pages): CONFIGS READY (live deploy pending accounts/secrets)

### API runtime compatibility
- `services/api/src/db.rs` — `connect_url()` now detects remote libSQL URLs (`libsql://`, `http(s)://`, `ws(s)://`) and connects via `Builder::new_remote` with `TURSO_AUTH_TOKEN` (falling back to `LIBSQL_AUTH_TOKEN`); local `file:` URLs still use `Builder::new_local` and create parent directories. Added `is_remote_url`, `redact_db_url`, startup log with `kind = remote|local` and redacted URL, plus unit tests `detects_remote_libsql_urls` / `redacts_credentials_in_database_url`.
- `services/api/src/ratelimit.rs` — client key prefers the first `X-Forwarded-For` IP, then `X-Real-IP`, then peer `ConnectInfo` address, so Render/Caddy/nginx proxies are handled correctly; added unit tests for proxy precedence and fallback.
- `services/api/src/config.rs` — production `validate()` now fails fast when `DATABASE_URL` is unset/empty or points at a remote libSQL URL without `TURSO_AUTH_TOKEN`/`LIBSQL_AUTH_TOKEN` (prevents silently using ephemeral local SQLite on Render); pure helper `database_problems()` with unit tests `production_database_requires_explicit_url` / `production_remote_database_requires_auth_token`.
- `infra/docker/Dockerfile.api`, `Dockerfile.worker` — runtime image now installs `libssl3` explicitly (reqwest links native-tls/OpenSSL on Linux; runtime is `debian:bookworm-slim` + `ca-certificates`).
- `cargo tree -p api --target x86_64-unknown-linux-gnu` confirms libsql uses rustls while reqwest uses native-tls; verified `rust:1.101-bookworm` base tag exists (matches local rustc 1.101.0).

### Site static export for Cloudflare Pages
- Dropped `@cloudflare/next-on-pages` after Windows adapter failures (`spawn bash/pnpm ENOENT`, Next peer version mismatch, missing Vercel lambda) and switched to true static export:
  - `apps/site/next.config.js` — `output: "export"`, `trailingSlash: true`, `images.unoptimized: true`; dev-only rewrites keep `/s/<slug>` working in `next dev`.
  - `apps/site/app/s/page.tsx` — new `"use client"` static `/s/` shell; reads slug from `?slug=` or `/s/<slug>/` pathname, fetches `GET /share/<slug>`, renders loading/missing/error/ready states using existing `ShareLayout` + `ShareRenderer`.
  - `apps/site/app/s/[slug]/components/` → `apps/site/app/s/components/` (16 renderer files moved); old `app/s/[slug]/` deleted.
  - `apps/site/public/_redirects` — `/s/* /s/index.html 200` for runtime share links on Cloudflare Pages.
  - `apps/site/package.json` / `pnpm-lock.yaml` — removed `@cloudflare/next-on-pages` and `pages:build`/`start` scripts; `pnpm-workspace.yaml` keeps `allowBuilds: sharp: true`.

### Deployment config / CI / docs
- `render.yaml` (new) — Render Blueprint: free Docker web service `campusgear-api`, Singapore, `dockerfilePath: ./infra/docker/Dockerfile.api`, context `.`, health check `/health`, `IDK_ENV=production`, `LOG_FORMAT=json`, `RUST_LOG=info`, `sync: false` secrets `DATABASE_URL`, `TURSO_AUTH_TOKEN`, `JWT_SECRET`, `PORTAL_CRED_KEY`.
- `.dockerignore` (new) — excludes `target`, `node_modules`, `.git`, `.github`, `data`, apps, docs, env files from Docker build context.
- `.gitignore` — added `out/`, `.vercel/`, `.wrangler/`; removed stale `apps/site/.vercel`.
- `.github/workflows/ci.yml` — triggers on `master` and `main`; fixed package filters to `@campusgear/site` / `@campusgear/app`; added `pnpm --filter @campusgear/site build` (static export check).
- `.github/workflows/worker.yml` — added `Validate worker secrets` step before running the worker (fails fast if `DATABASE_URL`, remote auth token, or `PORTAL_CRED_KEY` is missing instead of silently using ephemeral local SQLite); maps `SUPABASE_SERVICE_ROLE_KEY`.
- `scripts/smoke-deploy.js` (new) + root `package.json` `smoke:deploy` script; root `app`/`site` scripts now use `@campusgear/*` filters. Smoke checks `/health`, register (or `SMOKE_EMAIL` login), login, `/auth/me`, `POST /share` + `GET /share/<slug>`, site `/s/` shell, and `/s/<slug>` rewrite; never prints tokens/passwords.
- `infra/scripts/DEPLOYMENT.md` — added full Phase C runbook (Turso Mumbai `aws-ap-south-1`, secret generation, Render Blueprint/manual setup, GitHub Actions secrets, Cloudflare Pages build command/output/`NEXT_PUBLIC_API_BASE`, Expo env, verification, troubleshooting); updated secrets table, HTTPS notes, and backups note (Turso exports vs local `scripts/backup.js`).
- `infra/scripts/.env.example` — added Phase C header (Turso Mumbai, Render env, GitHub Actions secrets, Cloudflare Pages env, Expo env, secret generation command); clarified `PORT` is injected by Render.
- `EXECUTION_PLAN.md` — Phase C marked IN PROGRESS (configs ready; live deploy pending external accounts/secrets), added prepared-in-code list, updated current state + decision log.

### Verification
- `cargo clippy --workspace --all-targets -- -D warnings` → clean.
- `cargo test --workspace` → **102 passed / 0 failed** (api unit 34, api integration 11, idk_core 26, worker 31).
- `pnpm --filter @campusgear/site exec tsc --noEmit` and `pnpm --filter @campusgear/app exec tsc --noEmit` → clean.
- `pnpm --filter @campusgear/site build` → success; **25/25 static pages** generated; `out/_redirects`, `out/s/index.html` verified.
- Python `yaml.safe_load` → OK for `render.yaml`, `.github/workflows/ci.yml`, `.github/workflows/worker.yml`, `infra/docker-compose.yml`.
- `node scripts/smoke-deploy.js http://localhost:8080` → **6 passed, 0 failed** (health, register, login, `/auth/me`, share create/read).

**Status:** Phase C local preparation complete. Live deployment not performed — no GitHub remote, Render/Turso/Cloudflare accounts or credentials, Docker, or deployment CLIs exist in this environment. Remaining steps are external account creation, secrets, and deploys per `infra/scripts/DEPLOYMENT.md`.
