# PLAN.md — Technical Plan (working title: "Campus Gear")

> Goal: build **all 13 saved ideas + CampusCal + portal feeder** as **one platform** with **full feature parity on mobile app and website**, written **Rust-first**, running on **free tiers only**.
> Status: draft for review · 28 Dec 2026

---

## 1. Scope

- **13 modules** (from `IDEAS.md`): PYQ Oracle, VivaBot, Streak, ToastTech, GapMap, ShellQuest, Opportunity Radar, StudentPass, FirstResume, GigStart, BuildSprint, CampusMap (3D), Campus Guessr, plus **CampusCal** (side feature) and the **portal login feeder ★** (shared service).
- **Both clients get everything**: the mobile app and the website expose all modules with identical features.
- **Constraints**:
  - Solo student, Windows dev machine, **₹0 budget** → free tiers only.
  - **Rust wherever possible** (API, workers, domain logic, PDF, OCR, scraping).
  - Portal credentials are the *only* sign-in. Connecting CUIMS IS signing into Campus Gear. (Like Collegia — no separate email/password Campus Gear account.)
  - No in-class phone use required; every module must be solo-usable instantly.

---

## 2. Architecture

```mermaid
flowchart TB
    subgraph clients[Clients]
        APP["apps/app — Expo (React Native + Web)\nall 13 modules · Android / iOS / web"]
        SITE["apps/site — Next.js\nlanding + public share pages (SEO)"]
    end
    subgraph rust[Rust services]
        API["services/api — axum\nREST · auth · all domain logic"]
        WORKER["services/worker — cron jobs\nportal sync · scrapers · OCR · reminders"]
        CORE["crates/core — shared domain\nmodels · clustering · scheduling · grading"]
    end
    subgraph infra[Free-tier infra]
        DB["libSQL (SQLite) — Turso free / VM file"]
        R2["Cloudflare R2 — 10 GB free"]
        AI["Gemini free tier (+ Groq fallback)\n+ local Rust OCR (ocrs)"]
    end
    APP --> API
    SITE --> API
    API --> CORE
    WORKER --> CORE
    API --> DB
    WORKER --> DB
    API --> R2
    WORKER --> R2
    WORKER --> AI
    API --> AI
```

### Why this shape
- **One codebase → app + web parity**: `apps/app` is an Expo project with web output enabled (expo-router). Every module is written once and runs on Android, iOS, and the browser. That is how "both app and website have everything" is guaranteed by construction, not by duplicating work.
- **`apps/site` (Next.js)** exists only for what needs real URLs + SEO: landing page and the **public share pages** (mock paper links, GapMap reports, resume links, 3D campus links, Guessr challenges). Server-rendered, fast, shareable on WhatsApp.
- **Rust owns everything server-side**: HTTP API, auth, all business logic, background jobs, scrapers, OCR pipeline, PDF generation, `.ics` generation, push fan-out, LLM orchestration.

### What is *not* Rust, and why
- **UI shells (app + web)**: TypeScript — Expo React Native. Rust mobile UI (Dioxus) is still experimental; Expo gives real Android/iOS + web parity today and runs on this Windows machine without Android Studio (Expo Go).
- **3D viewer**: three.js / react-three-fiber on the client (standard, free, runs on web + Expo).
- Everything that computes (geometry prep, clustering, scheduling, grading math, PDFs) stays in Rust on the server and is sent to clients as data.

---

## 3. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Mobile + web app | **Expo (React Native + expo-router, TypeScript)** | Android/iOS/web from one codebase; test with Expo Go on your phone |
| Public website | **Next.js (TypeScript)** | Landing + share pages; deployed on Cloudflare Pages/Vercel free |
| API | **Rust — axum + tokio** | REST JSON; JWT auth; tower middleware |
| Background jobs | **Rust binaries** (`services/worker`) | portal sync, opportunity scrapers, OCR pipeline, reminder pushes |
| Domain logic | **Rust — `crates/core`** | pure functions, unit-testable: PYQ clustering, weightage, attendance math, grading, scheduling |
| Database | **libSQL (SQLite dialect) — `libsql` crate** | local file in dev/VM; **Turso free** in cloud (**Mumbai region** — `aws-ap-south-1`), no card required (same code path both ways) |
| File storage | **Cloudflare R2 (S3-compatible)** | PDFs, syllabus/paper screenshots, campus photos, 3D assets — `aws-sdk-s3` crate. **Card-at-checkout rule unverified.** Fallback: Oracle Object Storage 20 GB on VM / Supabase Storage 1 GB. |
| OCR | **`ocrs` crate (pure Rust OCR)** first pass → **Gemini vision** for structuring | Zero-cost local extraction; LLM only for understanding |
| LLM / AI | **Gemini API free tier** primary; **Groq free tier** fallback (chat-model free limits **not yet verified** — fallback role only) | PYQ structuring, VivaBot grading, FirstResume interview, GapMap analysis |
| Speech | Device STT/TTS (`expo-speech`, `expo-speech-recognition`) + Groq Whisper free tier fallback | VivaBot voice mode, ToastTech metrics |
| PDF generation | **`typst` crate (Rust)** | Mock papers, resumes, GapMap reports — beautiful templates, zero cost |
| 3D map | **MapLibre GL + three.js** on client; **Rust worker** builds extruded buildings from **OSM Overpass API** footprints | 3D viewer/editor on web; WebView embed on native v1 → expo-gl later. OSMF policy: attribution, no bulk/scrape, no offline use. CU campus coverage not yet verified. |
| Push notifications | **Expo Push** (free) | Streak reminders, deadlines, opportunity alerts |
| Auth | Own JWT auth in Rust | No third-party cost |

---

## 4. Free-tier budget (₹0/month)

| Service | Free quota | Used for | Card? | India OK? | Fallback |
|---|---|---|---|---|---|
| **Oracle Cloud Always Free** | Ampere A1 Arm VM: 1,500 OCPU-h + 9,000 GB-h/mo ≈ **2 vCPU / 12 GB RAM continuous**; Block Volume 200 GB; Object Storage 20 GB + 50K API req/mo; outbound 10 TB/mo | **Primary host**: API + worker + cron + local SQLite; DB + storage (optional Turso) | **YES — verification only** ($0 charge, temp hold removed in 3–5 days) | Yes (Mumbai/Hyderabad regions) | Render free + GitHub Actions cron |
| **Render (free web service)** | 0.1 CPU, 512 MB RAM, 750 instance-h/mo, sleeps after 15 min idle, ephemeral disk | Fallback API host (needs Turso for DB) | NO | Yes (Singapore nearest) | Hugging Face Spaces (free CPU) |
| **Turso (libSQL)** | 100 DBs, **5 GB storage**, 500M rows read, 10M rows written/mo, 3 GB syncs/mo, PITR 1 day | Cloud DB (required if API is on Render; optional on VM) | NO | Yes — **Mumbai (`aws-ap-south-1`)** | SQLite file on VM |
| **Cloudflare R2** | **10 GB storage**, 1M Class A ops, 10M Class B ops/mo, free egress | All uploaded files + generated PDFs | **UNVERIFIED** (card-at-checkout rule not confirmed) | Yes | Oracle Object Storage 20 GB / Supabase Storage 1 GB |
| **Cloudflare Pages** | Unlimited static requests, **500 builds/mo**, 20-min build timeout, 25 MiB max asset | Next.js site + share pages (static export) | NO | Yes | Vercel Hobby |
| **Vercel Hobby** | 100 GB transfer/mo, 1M CDN reqs, 1M function invocations, 4 hours CPU/mo, 10 GB deploy storage, 200 CPU min CI | Next.js site fallback | NO | Yes | Cloudflare Pages |
| **GitHub Actions** | $12/mo compute for private repos (public runners free); 20 concurrent jobs; max 6 h/run; artifacts 500 MB; cache 10 GB/repo | CI + scheduled scrapers/workers (cron via `schedule:`) | NO within free limits | Yes | cron-job.org |
| **Gemini API free tier** | Free usage tier; rate limits per model (RPM/TPM/RPD); spend-based N/A; **standard flash text/vision exact rates not captured** | Vision structuring, grading, interview | NO | Yes | Groq (unverified) + local `ocrs` |
| **Groq free tier** | **Chat-model limits NOT captured** (CSP-blocked); Whisper/TTS partial: e.g. whisper-large-v3 10 RPM/100 RPD/1.8K TPD | Whisper STT, fast LLM fallback | **UNVERIFIED** | **UNVERIFIED** | Device STT + local `ocrs` |
| **Expo + EAS** | 15 Android + 15 iOS builds/mo; 60 min CI/CD/mo; 1K MAUs Expo Update; 100 GiB edge bandwidth; 20 GiB storage | Mobile dev + APK builds | NO | Yes | Local Gradle build |
| **Expo Push** | Free | Notifications | NO | Yes | — |
| **OSM Overpass / MapLibre** | Free (respect OSMF tile policy + Nominatim policy) | 3D map footprints + rendering | NO | Yes (CU campus coverage **unverified**) | MapTiler free 100k sessions/mo |

> Rule: **no service on this list may require a card to run.** Oracle is the only one with card *verification* (not charge) — if that's not possible, the Render + Turso + GitHub Actions path is fully card-free. Groq chat-model free limits are unverified; do not rely on Groq for core budget math.

## 4a. Verification evidence & gaps

**Verified (official docs, 28 Dec 2026):**
- Oracle Always Free — docs.oracle.com + oracle.com/cloud/free/faq (card required, Indian cards accepted with 3D Secure, idle compute reclamation after 7 days)
- Turso pricing + locations — turso.tech/pricing; docs.turso.tech/api-reference/locations/list.md (Mumbai `aws-ap-south-1` confirmed; no card)
- Cloudflare billing/payment — developers.cloudflare.com/billing/get-started/update-billing-info (Visa/MC/Amex/Discover/UnionPay/PayPal/Apple Pay/Google Pay/Link; 3D Secure for India; max 2 payment methods)
- GitHub Actions free — docs.github.com (no card within limits; scheduled cron supported)
- Expo/EAS — expo.dev/pricing (no card; 15 builds/mo; iOS physical device needs $99/yr)
- Cloudflare Pages/Workers + Next.js vinext — developers.cloudflare.com (Pages static export free; Workers free 10 ms CPU/req)
- Vercel Hobby — vercel.com/pricing (no card; generous bandwidth)
- OSMF tile/Nominatim policies — operations.osmfoundation.org (attribution, no bulk/scrape, 1 req/sec Nominatim)
- MapTiler free — maptiler.com/cloud/pricing (no card; 5k sessions/mo)
- Gemini rate-limit structure — ai.google.dev/gemini-api/docs/rate-limits (usage tiers Free→Tier 1/2/3; specialized model limits captured; standard flash text/vision NOT captured; data-use = Yes on most free models)

**Not yet verified:**
- Groq exact free chat-model RPM/RPD/TPM/TPD (console.groq.com CSP-blocked)
- Cloudflare R2 card-at-checkout rule (conflicting signals)
- Gemini standard flash text/vision exact free rates; what "some projects need verification" means for India
- OSM Overpass building-footprint coverage for Chandigarh University campus
- DPDP Act 2023 obligations for storing portal credentials + sending data to Gemini Free tier


---

## 5. Monorepo layout

```
Campus Gear/
├─ IDEAS.md                  # idea shelf (source of truth for features)
├─ PLAN.md                   # this document
├─ apps/
│  ├─ app/                   # Expo — Android + iOS + web (ALL modules)
│  │  ├─ app/                # expo-router routes: /(modules)/pyq-oracle, /viva-bot, ...
│  │  ├─ components/         # design system
│  │  └─ lib/                # api client, auth store, share helpers
│  └─ site/                  # Next.js — landing + public share pages
│     └─ app/s/[slug]/       # share links: mock paper, report, resume, map, challenge
├─ services/
│  ├─ api/                   # Rust axum — REST API (all modules)
│  └─ worker/                # Rust cron binaries (portal sync, scrapers, OCR, reminders)
├─ crates/
│  └─ core/                  # Rust domain logic + shared models (used by api + worker)
├─ infra/
│  ├─ docker/                # Dockerfile(s), docker-compose (VM deploy)
│  └─ scripts/               # deploy, backup, seed
└─ .github/workflows/        # CI + scheduled jobs
```

---

## 6. Shared core (built in Phase 0, used by every module)

1. **Account + Profile** — email/OTP or password auth; profile holds branch, year, CGPA, skills, links. Entered once (or fetched from portal); reused by FirstResume, Opportunity Radar, GigStart, Campus Guessr leaderboards.
2. **Portal feeder ★** — adapter-based (one Rust trait per college portal). **First adapter: CUIMS (Chandigarh University).** Stores **encrypted** credentials, syncs attendance/timetable/results/exam dates on schedule, writes normalized snapshots. Feeds: PYQ Oracle (exam dates), Streak (exams + timetable), GapMap (results), Opportunity Radar (CGPA), FirstResume (auto-fill). **Manual entry / screenshot import is the always-available fallback** when a portal breaks.
3. **Share engine** — every module registers a shareable artifact: `POST /share` → `{slug}` → public page `site/s/[slug]` + generated card image. Types: `mock_paper`, `gap_report`, `streak_card`, `resume`, `portfolio`, `opp_list`, `campus_map`, `guessr_challenge`, `sprint_card`.
4. **AI layer (Rust)** — one internal client with queue, caching, retry: `extract_questions`, `match_topics`, `grade_answer`, `interview_step`, `analyze_gaps`. Local OCR pre-pass via `ocrs`; Gemini vision/text; Groq fallback.
5. **Notifications** — Expo Push tokens per device; schedule = cron in worker (reminders, deadlines, streak nudges).
6. **Design system** — one component library in `apps/app/components` used by all modules (cards, buttons, module grid, empty states, share sheets).

---

## 7. Data model sketch (libSQL)

```
users(id, email, name, branch, year, cgpa, created_at)
devices(id, user_id, expo_push_token, platform)
portal_accounts(id, user_id, college, creds_enc, last_sync_at, status)
portal_snapshots(id, user_id, kind, payload_json, fetched_at)   -- attendance|timetable|results|exams

-- PYQ Oracle + GapMap
courses(id, college, code, name)
syllabi(id, course_id, year, source_file, topics_json)           -- from syllabus screenshots
pyq_papers(id, course_id, year, exam_type, file, question_count)
questions(id, paper_id, text, marks, topic_id, in_syllabus, raw_json)
topics(id, syllabus_id, unit, name, pyq_count, weight)
gap_reports(id, user_id, course_id, weaknesses_json, plan_json)

-- Streak
streaks(user_id, subject, xp, level, current_days, best_days)
quests(id, user_id, date, subject, kind, xp, done)
mock_attempts(id, user_id, subject, score, total, duration_s)

-- VivaBot / ToastTech / ShellQuest
viva_sessions(id, user_id, subject, mode, questions_json, scores_json)   -- mode: voice|text|mixed
speaking_sessions(id, user_id, kind, duration_s, wpm, fillers_json, pauses_json)
quest_tracks(id, user_id, track, day, state)                             -- track: git|linux|python|sql|...

-- Career
opportunities(id, source, title, org, url, type, deadline, eligibility_json, fetched_at)
opp_matches(id, user_id, opportunity_id, eligible, reason)
passes(id, user_id, item_id, status, claimed_at)                          -- StudentPass
resumes(id, user_id, data_json, version, pdf_key, updated_at)
gig_profiles(id, user_id, skill, packages_json, scripts_json)
sprints(id, user_id, challenge, day, checkins_json)

-- Campus
campus_maps(id, college, buildings_geojson, rooms_json, published, updated_at)
guessr_photos(id, map_id, r2_key, lat, lng, heading)
guessr_rounds(id, user_id, map_id, score, details_json)
cal_events(id, college, title, start, end, venue, ics_uid)

share_links(slug, type, ref_id, owner_id, views, created_at)
```

---

## 8. Module-by-module breakdown

| # | Module | Client flow (app + web, identical) | Rust backend work | Reuses |
|---|---|---|---|---|
| 1 | **PYQ Oracle** | Upload PYQ PDFs/photos + syllabus screenshots → processing → weightage chart, "due" topics, topic list, **mock paper** → share link | `ocrs`/Gemini extract questions → cluster by topic → match against syllabus topics (flag out-of-syllabus) → weightage → typst mock-paper PDF → share | AI layer, share, portal exams |
| 2 | **VivaBot** | Pick subject/notes → viva session → answer by **voice or text (per question)** → scores, weak spots → drill again | question generation from notes/syllabus, answer grading (LLM), session scoring | AI layer |
| 3 | **Streak** | Daily quests, XP, streaks, leaderboards, timed boss-fight mocks, push reminders | XP rules, leaderboard, mock grading, cron nudges | portal exams/timetable, share cards |
| 4 | **ToastTech** | Record practice → filler count, WPM, pause map, trend | (metrics computed on device; server stores history only) | — |
| 5 | **GapMap** | Results view → weakness map per topic/unit → 2-week fix list → share report | join portal results × PYQ weightage × syllabus topics → weakness scoring → plan | portal results, PYQ data |
| 6 | **ShellQuest** | Pick track (Git, Linux, Python, SQL, …) → 30 days of quests in a simulated shell | track definitions, progress API (terminal engine on device) | — |
| 7 | **Opportunity Radar** | Feed filtered by branch/year/CGPA + deadline reminders | **scrapers** (Devpost, Devfolio, Unstop, HackerEarth, Internshala, scholarship portals) → normalize → eligibility match | portal CGPA, notifications, share |
| 8 | **StudentPass** | Sorted checklist of ID/email unlocks → how to claim → claimed state | seed dataset, claim tracking | profile |
| 9 | **FirstResume** | Conversational interview (unlimited questions) → live preview → PDF → share | interview state machine (LLM), ATS-safe typst PDF, variants | portal auto-fill, share |
| 10 | **GigStart** | Pick skill → 3 packages, pricing, blurb, where to find clients, DM scripts | template/LLM generation, save profile | profile, share |
| 11 | **BuildSprint** | Pick 30-day challenge → daily path → check-ins → day-30 project card | challenge definitions, progress, share card | share |
| 12 | **CampusMap 3D** | Web editor: auto-generate 3D buildings from OSM footprints → label rooms → publish → 3D viewer with search "LH-204", "you are here", offline cache | worker pulls Overpass footprints → GeoJSON; publish to R2; search index | share, R2 |
| 13 | **Campus Guessr** | Round: show campus photo → drop pin on 3D/2D map → distance score → streaks, class leaderboards | scoring, leaderboard, challenge links | CampusMap, R2, share |
| — | **CampusCal** | Clubs submit event via one form → college subscribes to one `.ics` | `ics` generation (Rust), event store | share |
| ★ | **Portal feeder** | Connect portal (college, credentials) → sync status → disconnect/delete | encrypted creds, adapter scraping, snapshots, schedule | everything ★ |

---

## 9. Security & privacy (portal credentials especially)

- Portal credentials: **encrypted at rest** (Rust `chacha20poly1305`, key from server secret), never logged, used only by the sync worker, deleted instantly on "disconnect".
- All traffic over HTTPS; JWT sessions; rate limiting on auth + AI endpoints.
- Uploaded files private by default; share pages expose only what the user explicitly shares (read-only slug).
- Consent screen before portal connect, explaining exactly what is fetched and why.
- Public share pages are opt-in per artifact; owner can revoke (slug deleted).

---

## 10. Build phases

### Phase 0 — Platform core
Monorepo scaffold (Cargo workspace + pnpm workspaces), CI (GitHub Actions: cargo test/clippy, tsc), Dockerfile for API+worker, deploy pipeline (Oracle VM primary / Render fallback), Turso/SQLite migrations, JWT auth, profile, app shell (module grid hub + navigation), site landing, **share engine**, design system, push registration.
**Done when:** sign up on app (Android via Expo Go) and on web, edit profile, hit a shared link page.

### Phase 1 — Study cluster (flagship)
1. **PYQ Oracle** (upload → OCR → cluster → syllabus match → weightage → mock PDF → share) ← biggest technical lift, start here.
2. **GapMap** (needs results: manual entry first, portal later).
3. **Streak** (quests, XP, boss-fight mocks built on PYQ data, push).
4. **Portal feeder v1** — **CUIMS (Chandigarh University) adapter**; manual fallback everywhere.
**Done when:** a classmate can upload a paper + syllabus, get a mock, share it, and their friend opens the link.

### Phase 2 — Career cluster
FirstResume → Opportunity Radar (scrapers + cron) → StudentPass → GigStart.

### Phase 3 — Learn cluster
VivaBot → ToastTech → ShellQuest → BuildSprint.

### Phase 4 — Campus cluster
CampusMap 3D (Overpass generator → editor → viewer) → Campus Guessr → CampusCal.

Each module ships only when it works on **Android + web + share page**.

---

## 11. Development workflow on this machine

Current machine state: ✅ Node 24.21 + npm 12 · ✅ Rust 1.101 (x86_64-pc-windows-gnu) · ✅ Python 3.12 · ❌ git (must install).

Setup checklist:
1. **Install git** → `git init` → push to a GitHub repo (private, free).
2. **Accounts (all free):** GitHub, Turso, Cloudflare (R2 + Pages), Google AI Studio (Gemini key), Expo (free).
3. **Card-required decision (host):** Oracle Cloud Always Free VM needs card **verification** (not charge). If the student's Indian Visa/Mastercard debit functions as credit → use Oracle as primary host. If not → Render + Turso + GitHub Actions (fully card-free).
4. **Accounts (optional/conditional):** Render (fallback host), Cloudflare R2 (card rule unverified), Groq (chat limits unverified — fallback only).
5. **Phone:** install **Expo Go** from Play Store → scan QR from `npx expo start` → app runs instantly, no Android Studio needed.
6. Local dev: `cargo run -p api` + `pnpm --filter app start` + `pnpm --filter site dev`.
7. Secrets in `.env` (gitignored) locally, GitHub Secrets in CI.
8. Note: Rust GNU toolchain is fine for pure-Rust crates; if a crate needs a C compiler we either add MSYS2/MinGW or build in Docker/CI (Linux).
9. **India DPDP Act 2023:** consent screen before portal connect; never send portal credentials to Gemini (data-use = Yes on free tier); public share pages are opt-in per artifact.

---

## 12. Risks & mitigations

| Risk | Mitigation |
|---|---|
| College portal scraping breaks (CAPTCHA/OTP/changes) | Adapter pattern + manual entry/screenshot import always available; sync failures never block a feature |
| Gemini free-tier daily caps | Local `ocrs` first pass; queue + cache results; Groq fallback; batch jobs off-peak |
| Free host sleeps (Render) | Prefer Oracle VM; cron pings; app handles cold start gracefully |
| 13 modules = huge scope | Phases; each module independently shippable; shared core prevents rebuilds |
| Play Store publishing costs ($25 one-time) | Distribute APK directly + web app until ready to pay; Expo Go for dev |
| iOS App Store ($99/yr) | Android + web first; iOS via Expo Go/EAS free builds for personal testing |
| Quotas change | All infra abstracted (libSQL ↔ SQLite, S3-compatible R2, adapter for hosts) |
| **Oracle card verification blocked for Indian card** | Fully card-free fallback: Render free + Turso + GitHub Actions cron (no card anywhere) |
| **Cloudflare R2 card-at-checkout rule unverified** | Fallback: Oracle Object Storage 20 GB on VM / Supabase Storage 1 GB |
| **Groq chat-model free limits unverified** | Treat Groq as fallback only; device STT + local `ocrs` are the true free fallbacks |
| **Gemini free-tier daily caps / data-use = Yes** | Local `ocrs` first pass; queue + cache results; never send portal credentials; consent screen (DPDP Act 2023) |
| OSM Overpass / Nominatim rate limits & no-bulk policy | Respect attribution + caching; avoid bulk download/offline use; MapTiler free fallback |
| CU campus OSM coverage unverified | Verify building footprints before promising 3D CampusMap; proceed with 2D map first |
| iOS App Store ($99/yr) not ₹0 | Android + web first; iOS via Expo Go/EAS free builds for personal testing until ready |

---

## 13. Confirmed decisions (28 Dec 2026)

| Decision | Choice | Notes |
|---|---|---|
| **Platform name** | Campus Gear | Formerly "Project Idk" |
| **Your college's portal** | CUIMS (Chandigarh University) | First adapter target |
| **Hosting** | Oracle Always Free VM (2 vCPU / 12 GB) | Card verification needed; Indian Visa/MC debit OK; fallback: Render + GitHub Actions |
| **Object storage** | Oracle Object Storage 20 GB (on VM) | No extra card; R2 as backup if Oracle storage insufficient |
| **Site host** | Cloudflare Pages static export + client-side fetch | One provider with R2; Vercel Hobby as fallback |
| **Groq** | Dropped from budget | Device STT + local `ocrs` are the only free fallbacks |
| **iOS** | Deferred | Android + web first; revisit if needed |

## 14. Decision log

| # | Decision | Date | Rationale | Status |
|---|---|---|---|---|
| 1 | Build all 13 as one platform (app + web parity) | 28 Dec 2026 | User directive | Done |
| 2 | Rust-first for API/worker/core; TypeScript only for UI shells | 28 Dec 2026 | Dioxus experimental; Expo gives real parity today | Done |
| 3 | libSQL local dev / Turso cloud DB | 28 Dec 2026 | Same code path both ways; Mumbai region; no card | Done |
| 4 | Gemini primary LLM; Groq dropped | 28 Dec 2026 | Groq chat limits unverified; Gemini no-card free tier | Done |
| 5 | OSMF OSM + MapLibre; no bulk/scrape; attribution | 28 Dec 2026 | OSMF tile policy | Done |
| 6 | Oracle card verification = blocker for fully card-free stack | 28 Dec 2026 | Indian cards accepted if Visa/MC functioning as credit; RuPay/prepaid/virtual NOT accepted | Done |
| 7 | Hosting: Oracle Always Free VM (primary) | 28 Dec 2026 | Best spec (2 vCPU / 12 GB), Mumbai region | Done |
| 8 | Object storage: Oracle Object Storage 20 GB on VM | 28 Dec 2026 | No extra card; R2 as backup | Done |
| 9 | Site host: Cloudflare Pages static export | 28 Dec 2026 | One provider with R2; Vercel Hobby fallback | Done |
| 10 | iOS deferred; Android + web first | 28 Dec 2026 | $99/yr Apple Developer not ₹0 | Done |

