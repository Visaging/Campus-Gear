# Design Plan — Campus Gear (Remaining Pages + Connected Module Access, Phases J–O)

**Status:** COMPLETE — every remaining page (legal pages, module directory, real share artifact pages) and all 15 portal-connected module screens are built, styled, verified and logged in `design_execution_log.md`
**Completed:** 29 December 2026 — Phases J, K, L, M, N and O are all done; every checklist item is satisfied except the small deviations listed under "Completion summary" below.
**Workspace:** `c:\Users\aksha\OneDrive\Desktop\Idk\`
**Machine:** Windows 10/11, PowerShell 5.1, Node 24.21, Rust 1.101 (GNU toolchain), Python 3.12, no git installed
**Spec:** `PROMPT_CAMPUS_GEAR.md` (§3, §4, §5, §8) · `PLAN.md` · `EXECUTION_PLAN.md`
**Execution log:** `design_execution_log.md`

---

## Completion summary (29 Dec 2026)

- **Phase J — Legal pages:** `/privacy` (6 sections) and `/terms` (7 sections) built, token-styled (`.legal-*`), linked from the footer; both return 200 with dark + light parity.
- **Phase K — Module directory:** shared metadata in `lib/modules.ts`; `/modules` renders 15 detail cards across 3 categories with the shape legend and one primary CTA ("Connect CUIMS" → `/portal`); header nav and the landing CTAs point to `/modules`; landing keeps the `/#gear` anchor.
- **Phase L — Share payload API:** `GET /share/{slug}` now returns `title`, `owner_name` and a public-safe `payload` for all 16 share types (best-effort — never 500s, omits `payload` on failure); `cargo test -p api` 11/11 pass; API rebuilt and live on `:8080`.
- **Phase M — Share page UI:** themed `ShareLayout` keeps every spec §4.7 class, shows owner name in the meta line and adds a "Made with Campus Gear" block; all 16 renderers show real artifacts or the honest fallback card; unknown types get a friendly panel; unused `createClient` import removed; `.artifact-*` CSS added using tokens only.
- **Phase N — Verification:** `npx tsc --noEmit` exit 0; Playwright DOM checks on `/`, `/modules`, `/privacy`, `/terms`, `/s/0be2bb0c`, `/s/dedc8ac6`, `/s/72aebbf9`, `/s/5013a88f`, `/s/de36a44c` and `/s/nope0000` (404); dark + light parity verified; no placeholder strings remain; temp files removed.
- **Phase O — Connected module access:** all 15 modules are now usable on the site once the portal is connected — `/modules/[id]` routes with a signed-out gate, "Connected as …" header and 15 live module screens; signed-in header "My portal" link; `/portal` Step 4 toolkit links; `/portal-connect` redirects signed-in users to `/portal`; landing tiles link to modules; 429-resilient session cache; Expo parity fixes (stray tab removed, server-side disconnect).

**Intentional deviations from the plan below:**
- Legal page h1s are "Privacy" / "Terms" under a `LEGAL` eyebrow (not "Privacy Policy" / "Terms of Service") — matches the footer labels and uppercase Gear-Verse headings; metadata titles are "Privacy — Campus Gear" / "Terms — Campus Gear".
- `StreakCardRenderer` shows Current streak / Best streak / Level / Total XP stats (no badge grid — the payload has no badge data).
- `GuessrChallengeRenderer` shows the stats plus a plain note ("Think you can beat it? Play Campus Guessr in the Campus Gear app.") instead of an extra CTA link, so "Copy link" stays the only primary action on the share page.
- Temp cleanup removed `.tmp_report.txt`, `.tmp_inspect.py` and `.tmp_schema.py` (the extra schema probe added during Phase L).

---

## Why this phase exists

Everything that existed before this pass was either the landing page, the portal
connect flow, or a placeholder. Three public pages were linked from the footer /
nav but returned 404 (`/privacy`, `/terms`) or did not exist (`/modules`), and the
16 share artifact renderers on `/s/[slug]` were honest-but-empty stubs that said
"Renderer not yet implemented" / "requires dedicated API endpoints (Phase G)".
The share API also only returned link metadata (slug, type, ref id, owner, views),
so no renderer could ever show real content.

This pass finishes **every remaining page** on the site and makes the share page
actually display the shared artifact for all 16 share types, using only public-safe
data resolved server-side.

---

## Route & Component Inventory (before → after)

| Route / Component | Before | Problem | Action | Phase |
|---|---|---|---|---|
| `/` (landing) | Built | "Explore Around School" CTA goes to `/#gear` | Point CTA to `/modules` (spec §4.3) while keeping `/#gear` anchor in nav | K |
| `/portal-connect` | Built | — | No change | — |
| `/portal` | Built | — | No change | — |
| `/privacy` | **Missing (404)** | Footer link dead; DPDP/privacy statements required by `PLAN.md` | Build static page | J |
| `/terms` | **Missing (404)** | Footer link dead | Build static page | J |
| `/modules` | **Missing** | Nav "Modules" only anchored to landing grid; no detail page for the 15 modules | Build full directory page + shared metadata module | K |
| `/s/[slug]` | Skeleton + placeholder renderers | 16 renderers all placeholder; layout not themed; payload missing | API payload + themed layout + 16 real renderers | L, M |
| `not-found.tsx` | Built | — | No change | — |

### Share API fields (before → after)

| Field | Before | After |
|---|---|---|
| `slug`, `share_type`, `ref_id`, `owner_id`, `views` | Present | Present (unchanged — existing tests keep passing) |
| `title` | — | `Option<String>` — `share_links.title` if non-empty; skipped when absent |
| `owner_name` | — | `Option<String>` — `users.name` of the link owner; skipped when absent |
| `payload` | — | `Option<serde_json::Value>` — public-safe artifact data resolved per share type; skipped when unavailable |

Payload resolution is **best-effort**: a missing row, unknown ref, or SQL error
must never fail `GET /share/{slug}` — the link always resolves, and the renderer
shows an honest fallback card instead.

---

## Phase J — Legal pages (`/privacy`, `/terms`)

**Goal:** Every footer link resolves to a real, plain-language Campus Gear page
with the same header/footer, theme parity (dark + light), and honest content that
matches what the code actually does.

### J1 — Privacy policy (`apps/site/app/privacy/page.tsx`)
- [ ] Static server component, `export const metadata` (title "Privacy Policy — Campus Gear")
- [ ] `SiteHeader` / `SiteFooter`, `.container`, `.section`, `label-caps` "LEGAL", h1 "Privacy Policy"
- [ ] Plain-language sections matching the real system:
  - What we collect: CUIMS portal user ID + password (only after you connect), synced
    attendance/marks snapshots, uploaded files (PYQ papers, resume inputs), module activity
    (streaks, quiz results, gig profiles, events), share links you create
  - How portal credentials are stored: encrypted at rest (ChaCha20-Poly1305), never
    returned by the API, never sent to Gemini / third-party AI; disconnect clears them
  - What the AI features process: pasted syllabus / PYQ text, answers, transcripts — not passwords
  - Uploaded files: private by default
  - Public share pages: opt-in per artifact, read-only slug, show only the artifact + your
    display name; they never expose password, portal credentials, or other modules' data
  - What we never do: sell data, show ads, share with third parties beyond infrastructure
  - Your choices: disconnect portal, delete uploads, create/avoid share links; India DPDP
    Act 2023 rights; contact `hello@campusgear.app`
- [ ] Last-updated line ("Last updated: <static date string>")

### J2 — Terms of service (`apps/site/app/terms/page.tsx`)
- [ ] Same shell, `label-caps` "LEGAL", h1 "Terms of Service"
- [ ] Plain-language sections: what Campus Gear is (student companion, not an official
      Chandigarh University / CUIMS product), acceptable use, your content, share links
      (you are responsible for what you share), AI output is study help not a guarantee,
      availability / no warranty, changes to terms, contact

### J — Styles
- [ ] Small set of legal-page classes in `globals.css` using tokens only (`--card`, `--text`,
      `--muted`, `--accent`, `--border`), dark + light parity, ≥44px tap targets, no new colors
- [ ] Reuse `.panel-print`, `.label-caps`, `.section-rule`, `.card`

### J — Verification
- [ ] Footer links from `/` open `/privacy` and `/terms` without 404
- [ ] Headings present in browser DOM; dark/light toggle flips correctly
- [ ] `npx tsc --noEmit` clean

---

## Phase K — Module directory (`/modules`)

**Goal:** A real directory page for all 15 Gear-Verse modules, reusing one shared
metadata source so the landing grid and `/modules` can never drift apart.

### K1 — Shared module metadata (`apps/site/lib/modules.ts`)
- [ ] Extract the 15 entries from `components/ModuleGrid.tsx` into typed
      `ModuleInfo` records: `n`, `title`, `subtitle`, `category` (`study | life | deals`),
      `shape` (`triangle | circle | square`), `description` (2–3 plain sentences),
      `points` (3 short bullets of what you get), `cta` (portal-only modules → `/portal`)
- [ ] Export `MODULES`, `CATEGORIES` (label + shape + plain label for Study/Life/Deals)
- [ ] Refactor `ModuleGrid.tsx` to import `MODULES` (behavior identical: filters, live
      region, `GEAR 01`–`GEAR 15` stamps, `aria-pressed` chips)

### K2 — `/modules` page (`apps/site/app/modules/page.tsx`)
- [ ] Static server component, `metadata` title "Modules — Campus Gear"
- [ ] `SiteHeader` / `SiteFooter`
- [ ] Hero: `label-caps` "GEAR", h1 "The full toolkit", plain sub explaining the 15 modules
      and that connecting CUIMS unlocks the portal-powered ones
- [ ] Category legend (○ Life △ Study □ Deals ✦ All) using shape glyphs/aria
- [ ] One section per category (`Study` / `Life` / `Deals`) listing its modules as cards:
      `GEAR nn` `.gear-num`, `.module-shape`, title, description, 3 bullet points, CTA:
      Portal Feeder → `/portal` "Connect CUIMS"; all other modules → `/portal-connect`
      "Connect CUIMS to start" (one consistent primary path)
- [ ] Bottom CTA panel reusing `.panel-print.spotlight` style pointing to `/portal`
- [ ] Return link "Back to home" and anchor from landing grid ("See all 15 modules →")
- [ ] CSS for module directory cards in `globals.css` using tokens only

### K3 — Navigation updates
- [ ] `SiteHeader.tsx`: "Modules" → `/modules` (keeps "Around School" → `/#around`)
- [ ] `app/page.tsx`: "Explore Around School" CTA → `/modules` (spec §4.3)
- [ ] Landing module section keeps `id="gear"` so `/#gear` still resolves

### K — Verification
- [ ] `/modules` renders 15 module cards, 3 category sections, all links resolve
- [ ] Landing header nav + CTA land on `/modules`; `/` still shows the 15-card grid
- [ ] `npx tsc --noEmit` clean

---

## Phase L — Share API: public artifact payload

**Goal:** `GET /share/{slug}` returns the public-safe artifact behind the link so
the 16 renderers can show real content. No new routes; no auth on the share read;
no sensitive data in the payload.

### L1 — `ShareResponse` extension (`services/api/src/share.rs`)
- [ ] Add optional `title`, `owner_name`, `payload` (all `skip_serializing_if = "Option::is_none"`)
- [ ] `get_share` fetches `title` from `share_links`, owner display name from `users`,
      then calls `resolve_payload(&db, &share_type, &ref_id, &owner_id)`
- [ ] Resolver is total: returns `Option<Value>`; any SQL/parse error logs a warning and
      returns `None` — never a 500

### L2 — Per-type payload sources (all scoped by share owner / ref id)

| share_type | ref_id from app | Lookup | Payload (public-safe) |
|---|---|---|---|
| `mock_paper` | paper id (or course id) | `pyq_papers` + `courses` (owner-scoped) | paper title/year/exam type/marks, course name+code, question list w/ topic + marks |
| `gap_report` | gap report id | `gap_snapshots` by id then latest for owner | course name, coverage %, weak topics, strong topics, fix plan |
| `streak_card` | user id | `streaks` for owner | current/best streak, XP, level, last activity date |
| `resume` | resume id | `resumes` + `resume_docs` (owner-scoped) | title, version, date, full `ResumeContent` (incl. ATS score + tips) |
| `portfolio` | (unused by app) | `resume_docs` by ref if owned, else `users.skills` + `users.links` | name, branch, year, skills, projects, links |
| `opp_list` | user id | `opp_matches` joined to `opportunities` for owner; fallback catalog | opportunity listings (title, type, deadline, eligibility, source URL) |
| `campus_map` | user id | `campus_maps` latest for owner + static campus catalog | campus name, custom map name (if any), building list |
| `guessr_challenge` | user id | `guessr_rounds` aggregate for owner | rounds, total score, best score, best distance |
| `sprint_card` | sprint id | `sprints` + `sprint_logs` (owner-scoped) | challenge name, day/total, project URL, logs |
| `viva_card` | viva session id | `viva_sessions` (+ `topics` name) (owner-scoped) | topic, mode, score, letter grade, per-question results |
| `toast_card` | speaking session id | `speaking_sessions` + `toast_metrics` (owner-scoped) | title, toast score, WPM, filler breakdown, duration |
| `quest_card` | user id | `quest_tracks` + `quest_completions` for owner | track levels/XP + completed quest titles |
| `pass_card` | user id | `passes` for owner | claimed/available benefits (name, provider, description, claimed) |
| `gig_card` | gig profile id | `gig_profiles` (owner-scoped, latest fallback) | skill, packages, pricing |
| `cal_card` | user id | public `cal_events` | upcoming public campus events |
| `portal_card` | (unused by app) | `portal_accounts` + snapshot count (owner) | portal name, sync status, last sync — **never** credentials or portal user ID |

- [ ] Small `pub(crate)` helpers where a module already owns static data:
      `campusmap::catalog_json()`, `quest::quest_title()/track_title()`, `pass::describe()`
- [ ] Payload never includes: `encrypted_creds`, passwords, tokens, email addresses of
      other users, or other owners' rows. Resume content only includes the resume's own
      `email` field because the owner generated the resume themselves and chose to share it

### L3 — Tests & deploy
- [ ] Existing `cargo test -p api` share test keeps passing unchanged
- [ ] Rebuild `cargo build -p api`, restart API on `:8080`
- [ ] Probe `GET http://localhost:8080/share/<slug>` → confirms new fields on the live server

---

## Phase M — Share page UI (themed layout + 16 real renderers)

**Goal:** `/s/[slug]` looks like Campus Gear (dark + light, Gear-Verse tokens), keeps
every spec-mandated class, and every share type renders its real artifact — or an
honest fallback when the artifact no longer exists.

### M1 — Shared client contract (`apps/site/lib/share.ts`)
- [ ] Extend `ShareResponse` with optional `title?: string`, `owner_name?: string`, `payload?: unknown`
- [ ] Keep `SHARE_TYPES` display labels; add tiny typed payload readers per renderer
      (defensive parsing — payload comes over the wire)

### M2 — `ShareLayout.tsx` (keep class contract from `PROMPT_CAMPUS_GEAR.md` §4.7)
- [ ] Keep `.share-layout`, `.share-header`, `.share-badge`, `.share-title`, `.share-meta`,
      `.share-content`, `.share-footer`, `.share-copy-btn`, `.share-link`
- [ ] Re-theme with tokens (`--bg`, `--card`, `--text`, `--muted`, `--accent`, `--border`)
- [ ] Show real label from `SHARE_TYPES` (fallback `share_type`), title uses `share.title`
      or a per-type default headline; meta line "Shared by <name> · N views · Slug"
- [ ] Copy-link + open-link kept; add "Make your own" CTA → `/portal-connect` and home link
- [ ] No hardcoded colors; works in `dark` and `light`

### M3 — 16 renderers (`app/s/[slug]/components/renderers/*.tsx`)
Each renderer becomes a real artifact card. Shared fallback pattern:
"This share link is live, but the item behind it isn't available to preview right now."
with a link to `/modules`.

| Renderer | Payload-driven view | Fallback when payload missing |
|---|---|---|
| `MockPaperRenderer` | Course code + name, paper title/year/exam/marks, topic chips, numbered questions with marks & topic | paper unavailable card |
| `GapReportRenderer` | Course + coverage %, weak topics w/ priority & marks %, strong topics, numbered fix plan | report unavailable card |
| `StreakCardRenderer` | Current streak, best streak, level, XP, last activity, earned badges (XP/streak thresholds) | streak unavailable card |
| `ResumeRenderer` | Resume header (name, branch/year, CGPA, email), ATS score bar + tips, summary, skills, projects, experience, education, links | resume unavailable card |
| `PortfolioRenderer` | Name/branch header, skills chips, projects list, links list (honest note if only profile skills exist) | portfolio unavailable card |
| `OppListRenderer` | Opportunity cards: title, type, deadline, min CGPA/branches/years, description, source link | no opportunities card |
| `CampusMapRenderer` | Campus name, custom map name (if any), building directory grouped by category with tips + coordinates | map unavailable card |
| `GuessrChallengeRenderer` | Rounds played, total score, best score, best distance + "Play Campus Guessr" CTA to `/portal-connect` | no rounds card |
| `SprintCardRenderer` | Challenge name, progress bar day/total, completed badge, project link, recent day logs | sprint unavailable card |
| `VivaCardRenderer` | Topic, mode, score %, letter grade, per-question results list | viva unavailable card |
| `ToastCardRenderer` | Session title, toast score, WPM, word count, duration, filler words breakdown chips | session unavailable card |
| `QuestCardRenderer` | Track levels/XP, completed quest list with XP rewards + dates | no quests card |
| `PassCardRenderer` | Benefit cards with provider, description, claimed/available pill | no passes card |
| `GigCardRenderer` | Skill headline, pricing, package list | gig profile unavailable card |
| `CalCardRenderer` | Upcoming public events: title, club, date/time, location, description | no events card |
| `PortalCardRenderer` | Portal name, sync status, last sync time, snapshot count + privacy note (no credentials) | portal card unavailable note |
| `ShareRenderer` unknown type | Friendly "Unsupported share type" panel with type label | — |

### M4 — Styles (`apps/site/app/globals.css`)
- [ ] Share-page classes re-themed via tokens (keep existing names)
- [ ] New renderer utility classes: `.artifact-*` (card, stat grid, stat, list, chips, bar,
      table-like rows, fallback note) using tokens only; dark + light parity; responsive;
      ≥44px targets for links/buttons; reduced-motion respected (global rule already exists)

### M5 — Cleanup
- [ ] Remove unused `createClient` import from `app/s/[slug]/page.tsx`
- [ ] Keep dynamic route (`dynamicParams = true`) + `generateStaticParams`

### M — Verification
- [ ] `npx tsc --noEmit` clean
- [ ] `/s/0be2bb0c` (gap_report, ref `smoke-ref-1`, no data) renders themed page + honest
      fallback, no "Renderer not yet implemented" / "Phase G" text anywhere
- [ ] `/s/nope0000` → 404 page
- [ ] Create at least one real artifact via API (streak check-in + streak_card share, and a
      resume or viva/toast session if feasible) → `/s/<slug>` shows real payload data
- [ ] Unknown/unknown-type fallback path tested with a temporary share row if needed
- [ ] Dark + light toggle verified on share page

---

## Phase N — Verification, cleanup & logs

- [ ] `npx tsc --noEmit` clean in `apps/site`
- [ ] `cargo test -p api` green; API rebuilt and restarted on `:8080`
- [ ] Browser checks (Playwright DOM/text) on: `/`, `/modules`, `/privacy`, `/terms`,
      `/portal-connect`, `/portal`, `/s/<real>`, `/s/0be2bb0c`, `/s/nope0000`
- [ ] Landing footer links all resolve (Privacy, Terms, GitHub, Contact mailto)
- [ ] No placeholder text remains in `app/s/[slug]/components/renderers/`
- [ ] Delete temp files `.tmp_report.txt`, `.tmp_inspect.py`
- [ ] Write `design_execution_log.md` with phase completion notes, files touched,
      errors + fixes tables, and verification evidence

---

## Phase O — Portal-connected module access (follow-up fix)

**Trigger:** "Once the user connects the portal through the creds, all the modules should be available to use. right now even if i connect the portal i can not use any module."

### O1 — Root cause
- The site had no `/modules/[id]` routes; every module CTA pointed to `/portal-connect`, `/portal` ended at Step 4 with no way into the tools, `/portal-connect` always showed the sign-in form even when signed in, and the landing `ModuleGrid` tiles were not links.
- `portalConnect` could send a stale `Authorization` header (old token from a previous session) and fail to link credentials.
- A 429 from `/auth/me` (auth limiter: 20 req/min per IP) was treated as signed-out and cleared the token.

### O2 — Session layer
- [ ] `apps/site/lib/session.tsx` — `SessionProvider` / `useSession()` (`status: loading | signed-out | signed-in`, `token`, `user`, `displayId`), 60s session cache + inflight dedupe; only 401/403 clears the token (429 and network errors keep the session).
- [ ] `apps/site/lib/api.ts` — `normalizePortalId`, `displayPortalId`, `linkPortalAccount`, 3-step `portalConnect` (spec `/portal/connect` → register/login bridge → best-effort link), full module/share API client.

### O3 — Connected-aware navigation
- [ ] `SiteHeader` + `PortalNavLink` — signed-in shows "My portal" → `/portal`, signed-out "Connect CUIMS" → `/portal-connect`.
- [ ] `ModuleGrid` tiles link to `/modules/{id}`.
- [ ] `/portal-connect` redirects signed-in users to `/portal`; `/portal` Step 4 lists "YOUR TOOLKIT" with all 15 module links.
- [ ] `/modules` + `ConnectedCta` — signed-in cards show "Open module →" to `/modules/{id}`; spotlight copy switches to connected state.

### O4 — Module routes + 15 live module screens
- [ ] `app/modules/[id]/page.tsx` (static params, metadata, 404 for unknown ids) + `ModuleRunner.tsx` (header, "Connected as {displayId}", signed-out gate "Connect your college portal to continue" with "Connect CUIMS" CTA).
- [ ] `app/components/modules/_ui.tsx` — shared `Panel`, `Loading`, `ErrorNote`, `SuccessNote`, `EmptyBlock`, `ShareBlock`, `messageFrom` (429 → friendly retry copy).
- [ ] 15 module components + `registry.tsx`: StreakTool, StudentPass, ShellQuest, OpportunityRadar, GigStart, PyqOracle, GapMap, ToastTech, VivaBot, FirstResume, BuildSprint, CampusMap, CampusGuessr, CampusCal, PortalFeeder.
- [ ] `globals.css` — module screens block (tokens only, dark + light parity, reduced-motion block stays last).

### O5 — Expo parity
- [ ] Remove stray `Tabs.Screen name="modules"` from `apps/app/app/(tabs)/_layout.tsx` (no `(tabs)/modules.tsx`; modules are pushed from the hub grid).
- [ ] `apps/app/lib/auth.tsx` — `portalDisconnect()` calls `POST /portal/disconnect` best-effort before clearing local state.

### O — Verification
- [ ] `tsc --noEmit` clean in `apps/site` and `apps/app`
- [ ] Signed-out: every module route shows the gate; header shows "Connect CUIMS"; `/portal-connect` shows the form
- [ ] Signed-in: `/modules` 15 "Open module →" links; `/portal` toolkit 15 links; every module action works live (streak, pass, quest, radar, gig, pyq, gapmap, toast, viva, resume, sprint, map, guessr, cal, feeder)
- [ ] Theme toggle dark ↔ light parity; no console errors

---

## Phase P — Real CUIMS CAPTCHA sync fix (live-test driven)

**Trigger:** real-credential sync (portal user `26BCS10230`) reported "Records synced." but stored 0 records.

### P1 — Diagnostics (instrumentation)
- [x] `services/api/src/portal.rs` — `extract_title` / `visible_text_snippet` helpers + structured `tracing::info!` diagnostics: `portal captcha fetched`, `CUIMS step-2 (user id) response` (status, url, html_len, has password field), `CUIMS login response diagnostics` (status, final_url, html_len, title, still_on_login_form, tr_count, data_row_count, text_snippet).
- [x] Finding: CUIMS answered the login POST with **HTTP 500 "Runtime Error"** (3.5 KB ASP.NET error page). The old keyword check (`captcha`/`invalid`/`Incorrect`) missed it, so the API saved an empty snapshot and reported success.

### P2 — Root cause (proven with live PowerShell experiments)
- [x] The CAPTCHA is session-bound and the `Login.aspx` step-1/step-2 flow resets it: CAPTCHA fetched **before** the User-ID flow → login POST 500; same POST with CAPTCHA fetched **after** the step-2 page in the same session → 200 (login page). Our API fetched the CAPTCHA beforehand via a separate `/portal/captcha` request.
- [x] The login POST was also malformed: posted to the raw redirect URL (unencoded `+`/`/`/`=` identifier tokens) instead of the form's percent-encoded `action`, and omitted hidden fields `__EVENTTARGET`, `__EVENTARGUMENT`, `__VIEWSTATEGENERATOR`, `hfcurrentbackground`, `hfdata` plus `Referer`/`Origin` headers.

### P3 — Fix (browser-order flow, per-flow session)
- [x] `GET /portal/captcha` stages the whole login: fresh per-flow cookie jar → GET `Login.aspx` → POST `txtUserId` → parse step-2 page (form action URL, `__VIEWSTATE`, `__VIEWSTATEGENERATOR`, `hfcurrentbackground`, `imgCaptcha` src) → GET the CAPTCHA image in that same session (Referer = step-2 URL) → cache staged state (`CaptchaFlowState`: creds, jar, action URL, hidden fields, step-2 URL) under the returned nonce.
- [x] `POST /portal/sync-captcha` pops the nonce, resumes the same jar, POSTs the complete WebForms form (`__EVENTTARGET`, `__EVENTARGUMENT`, `__VIEWSTATE`, `__VIEWSTATEGENERATOR`, `hfcurrentbackground`, `hfdata`, `txtLoginPassword`, `txtcaptcha`, `btnLogin=LOGIN`) to the form's encoded action URL with `Referer`/`Origin`.
- [x] Honest failure detection: non-2xx → `500 CUIMS login returned HTTP …` (no more fake success); still on login form (`txtLoginPassword` / `txtUserId` / `Login.aspx` in final URL) → `captcha_required`; otherwise scrape + snapshot.
- [x] Helpers: `extract_input_value`, `extract_form_action`, `extract_captcha_src`, `resolve_url`; `urlencode` percent-encodes every non-unreserved byte. Removed the shared `CUIMS_JAR` static.

### P4 — Attendance fetch (JS-driven landing page)
- [x] Finding: after the login POST succeeds (200 → `LandingPage.aspx`), the landing page is a JS/AJAX shell (6.9 KB, no data tables) — scraping it yields 0 rows. Attendance lives on `frmStudentCourseWiseAttendanceSummary.aspx?type=etgkYfqBdH1fSfc255iYGw==` and is loaded via a `GetReport` JSON POST (flow verified against the `cuims-clear` reference implementation).
- [x] `fetch_cuims_attendance(session, landing_url)` in `services/api/src/portal.rs`: (1) POST `LandingPage.aspx/ShowLandingPage` `{}` (menu-rights handshake, non-fatal), (2) GET the attendance summary page on the session client, (3) `extract_report_meta` pulls `getReport('<reportId>','<sessionId>')`, (4) anonymous `POST …/GetReport` with `{UID:'…',Session:'…'}` → `{d:"[{…}]"}` → `unwrap_report_rows` → `normalize_attendance_row` → `{subject, code, attendance_pct, attended, delivered}`.
- [x] `sync_captcha` uses the attendance records when non-empty and falls back to the legacy landing scrape otherwise; diagnostics logs for landing init, attendance page, and GetReport; attendance page HTML dumped to `%TEMP%\cuims_attendance.html`.
- [x] 6 unit tests (`portal::tests`): meta extraction (primary + fallbacks, case-insensitive), nested `{d}` unwrap, `Result` wrapper + "no data found", eligibility-count preference, totals fallback.

### P — Verification
- [x] `cargo build -p api` clean; API restarted; staged fetch log shows `step2_status 200 OK`, `has_form_action true`, `captcha_status 200 OK`, `captcha_bytes 2800`.
- [x] Live sync with human-typed CAPTCHA → login 200 → attendance page 200 (117 KB, report ids found) → `GetReport` 200 → **11 rows scraped**, snapshot saved (`source: captcha_sync`, 11 records with real subject codes/titles). Counts are genuinely 0 in CUIMS data (Semester 2 just started) — not a bug.

---

## Phase Q — Header identity, profile sync & module depth (user-feedback driven)

**Trigger:** user feedback after the first real-portal test: header "My portal" should show the real name + ID + portal photo; Opportunity Radar's profile section was empty and the list looked hardcoded; ShellQuest and BuildSprint offered too few options; FirstResume only showed an in-app preview with no usable export.

### Q1 — Portal identity in the header
- [x] `services/api/migrations/006_profile.sql` + `services/api/src/db.rs` — docs/`ensure_column` for `users.semester`, `portal_accounts.full_name`, `portal_accounts.avatar_url`.
- [x] `services/api/src/portal.rs` — `CuimsProfile { full_name, semester, avatar_url }`; `extract_cuims_profile` + `extract_profile_avatar` (inline base64 data URL, 2 MB cap); `sync_captcha` persists full_name / avatar_url / users.semester (and users.year = (semester + 1) / 2 when empty); snapshot payload gains `profile: { full_name, semester }`; 3 unit tests.
- [x] `services/api/src/auth.rs` — `MeResponse` gains `full_name` and `avatar_url` (serde default, read from the latest `portal_accounts` row); `user_id_from_headers` decodes the Bearer JWT.
- [x] `apps/site/lib/api.ts` — `User` / `me()` carry `full_name` + `avatar_url`; new `StudentProfile` / `StudentProfileInput` / `OppProfile` types + `getProfile` / `saveProfile`.
- [x] `apps/site/app/components/PortalNavLink.tsx` + `globals.css` — signed-in chip shows the portal avatar (or initials fallback), full name (fallback "My portal") and portal ID in small type; new `.user-chip*` rules (tokens only).

### Q2 — Student profile (shared by Radar + Resume)
- [x] `services/api/src/profile.rs` — `GET /profile` + `POST /profile` (partial merge; branch <= 60 chars, year 0-6, semester 0-12, cgpa 0.0-10.0, skills <= 1000 chars); wired in `lib.rs`.
- [x] `apps/site/app/components/modules/OpportunityRadar.tsx` — profile panel shows Branch / Year / Semester / CGPA, warns when incomplete, inline "Edit profile" form (`#opp-branch`, `#opp-year`, `#opp-semester`, `#opp-cgpa`) -> `POST /profile` -> reloads matches; All / Saved filter chips; empty states for "no opportunities" and "nothing saved".
- [x] `globals.css` — `.profile-form`, `.profile-form-row`, `.profile-hint`, `.chip-toggle-row`, `.chip-toggle`.

### Q3 — Opportunity catalog depth
- [x] `services/api/src/opportunities.rs` — catalog grown 8 -> 24 opportunities (upsert seeding), `load_profile` also selects semester, `OppProfile { branch, year, semester, cgpa }` returned with the list so the client shows exactly what the matcher used.

### Q4 — ShellQuest depth + search
- [x] `services/api/src/quest.rs` — 16 tracks (git, linux, bash, python, sql, javascript, typescript, web, react, docker, http, regex, dsa, networking, vim, security) / 64 quests (4 per track, levels 1/1/2/3, xp 10/10/15/20).
- [x] `apps/site/app/components/modules/ShellQuest.tsx` — track filter chips with counts, `#quest-search`, summary "Showing X of Y quests across A of B tracks.", per-track empty state + global empty state with "Clear search". Search matches quest title / description / prompt / hint, and when the query matches a track's title or description all of that track's quests are included.
- [x] `apps/site/lib/modules.ts` — ShellQuest description/points updated.

### Q5 — FirstResume real exports
- [x] `apps/site/app/components/modules/FirstResume.tsx` — "Autofill from profile" (education + skills from `/profile`); export row `.resume-actions`: "Print / Save as PDF" (new-window A4 print view with `@page` + print CSS), "Download .doc" (Word-compatible HTML), "Download .txt", "Copy text"; notices for each; popup-blocked notice.
- [x] `globals.css` — `.resume-actions`.
- [x] `apps/site/lib/modules.ts` — FirstResume copy updated.

### Q6 — BuildSprint levels + breadth
- [x] `services/api/src/sprint.rs` — `ChallengeDef` gains `level` + `category`; `CHALLENGES: [ChallengeDef; 48]` = 12 Beginner, 12 Intermediate, 12 Experienced, 12 Hacker across 15 categories; `ChallengeDto` exposes level, category, skills.
- [x] `apps/site/app/components/modules/BuildSprint.tsx` — level chips with counts ("All levels (48)", "Beginner (12)", ...), category chips, `#sprint-search`, summary "Showing X of Y challenges.", empty state; cards show level / category badges + skills.
- [x] `apps/site/lib/modules.ts` — BuildSprint copy updated.

### Q — Verification
- [x] `cargo build -p api` clean; `cargo test -p api` -> 23 passed; API restarted on `:8080`.
- [x] `tsc --noEmit` in `apps/site` -> exit 0.
- [x] API smoke: `GET /opportunities` 24 items with profile; `GET /quests` 16 tracks / 64 quests; `GET /sprints` 48 challenges / 4 levels / 15 categories; `GET /profile` + `POST /profile` round-trip.
- [x] Browser E2E: header chip (initials "ME", "My portal", "26BCS10230" fallback until the next live sync); Opportunity Radar edit -> save -> rows Branch CSE / Year 3 / Semester 5 / CGPA 8.4, hint cleared, All/Saved chips (Saved empty state); ShellQuest 64/64 default, track chip, "git" -> 5 of 64 across 2 tracks, "docker" -> 4 of 64, nonsense query -> empty state + Clear; FirstResume autofill -> "CSE · Year 3 · Semester 5 · CGPA 8.4", export buttons, .txt download + copy notices; BuildSprint 48/48, Hacker -> 12, search "rust" in Hacker -> 3, Beginner -> 12 with level/category badges, Beginner + Web -> 3, reset -> 48/48. Profile reset to empty afterwards.

---

## Decisions & constraints

- **Payload resolved server-side, not in the browser.** The public share read must not
  need auth; resolving inside `GET /share/{slug}` keeps `/s/[slug]` a single fetch and
  guarantees the payload only contains what the share link is allowed to expose.
- **Never break existing links.** If the artifact behind a valid slug is gone (deleted
  row, stale ref), the slug still 200s and the renderer explains it plainly.
- **Privacy first.** Payloads are owner-scoped (`WHERE user_id = owner_id` / join through
  owner's course); portal payload contains no credentials and no portal user ID; resume
  email is only the resume document's own field.
- **No hardcoded colors.** Every new CSS rule uses existing custom properties so dark
  and light themes stay at parity.
- **One primary CTA per screen.** Legal pages have none in the body (footer contact only);
  `/modules` primary CTA is "Connect CUIMS"; share page primary action stays "Copy link".
- **Out of scope (unchanged):** Expo app runtime verification, real CUIMS sync (needs a
  human-typed CAPTCHA), Phase C deployment (Oracle, paused), share revocation endpoint,
  `apps/app/app/modules/portal-feeder.tsx` manual captcha button.

---

## Execution log

Progress, files touched, errors + fixes, and verification evidence are recorded in
`design_execution_log.md`.
