# Execution Plan — Project Idk (Phase 0 → Phase 1)

**Status:** Awaiting Oracle confirmation  
**Workspace:** `c:\Users\aksha\OneDrive\Desktop\Idk\`  
**Machine:** Windows, PowerShell 5.1, Node 24.21, Rust 1.101 (GNU), Python 3.12, **no git installed**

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
Idk/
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
Idk/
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

## Phase D — Phase 1 (after platform core is done)
1. PYQ Oracle (upload → ocrs → Gemini vision → cluster → syllabus match → mock PDF → share)
2. GapMap (manual results entry first, portal later)
3. Streak (quests, XP, boss-fight mocks)
4. Portal feeder v1 — CUIMS adapter (Chandigarh University)

Each module ships only when it works on Android + web + share page.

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
| 7 | Hosting: Oracle VM (primary) | 28 Dec 2026 | Pending your confirmation |
| 8 | Storage: Oracle Object Storage 20 GB | 28 Dec 2026 | Pending your confirmation |
| 9 | Site: Cloudflare Pages static export | 28 Dec 2026 | Done |
| 10 | iOS deferred | 28 Dec 2026 | Done |

---

## What I need from you

1. **Confirm:** go ahead with Phase A scaffolding (git, Cargo workspace, pnpm workspaces, schema, JWT, share engine, module grid, CI)?
2. **Report back** after you try Oracle signup (success/failure, region, VM details) so I know which deployment path to configure in Phase C.

Reply "yes" to start Phase A, or ask me to adjust anything first.
