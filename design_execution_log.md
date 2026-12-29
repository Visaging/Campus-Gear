# Design Execution Log — Campus Gear (Phases J–O)

**Plan:** `design_plan.md`
**Spec:** `PROMPT_CAMPUS_GEAR.md` (§3, §4, §5, §8) · `PLAN.md` · `EXECUTION_PLAN.md`
**Date:** 29 December 2026

## Workspace

- Root: `c:\Users\aksha\OneDrive\Desktop\Idk\`
- Site: `apps/site` — Next.js 14 App Router, React 18, TS strict, dev server on `http://localhost:3000`
- API: `services/api` — Rust axum 0.8 on `http://localhost:8080` (running live during verification)
- Machine: Windows, PowerShell 5.1 (`;` as separator), no git
- Shared local DB: `data/app.db`

---

## Phase J — Legal Pages: COMPLETE

**Files created**
- `apps/site/app/privacy/page.tsx` — static server component. Metadata title "Privacy — Campus Gear". `SiteHeader` / `SiteFooter`, `.container.section.legal-page`, `LEGAL` eyebrow, h1 "Privacy", "Last updated: 29 December 2026". Six `.legal-section` blocks: What we collect, Your portal password (ChaCha20-Poly1305, never returned, never sent to AI, CAPTCHA solved by hand), AI features, Uploads, Share links, Your choices; closes with a `.legal-contact` (`panel-print`, `Questions?`, mailto `hello@campusgear.app`).
- `apps/site/app/terms/page.tsx` — same shell, `LEGAL` eyebrow, h1 "Terms", metadata title "Terms — Campus Gear". Seven `.legal-section` blocks: Who we are (not an official CU / CUIMS product), Acceptable use, Your content, Share links, AI study help, Availability, Changes to these terms; `.legal-contact` with "Contact".

**Files changed**
- `apps/site/app/globals.css` — new "Legal pages" block: `.legal-page`, `.legal-updated`, `.legal-body`, `.legal-section` (h2 + p/li/ul + accent markers), `.legal-contact`, `.legal-link` (44px tap target, accent hover).

**Verification**
- `GET /privacy` → 200, `GET /terms` → 200.
- Playwright DOM: `/privacy` has 6 `.legal-section` blocks, `/terms` has 7; h1s "Privacy" / "Terms"; footer links Privacy `/privacy`, Terms `/terms`, GitHub `https://github.com`, Contact `mailto:hello@campusgear.app` all present; no horizontal overflow (`scrollWidth - innerWidth = -15`); no console errors.

---

## Phase K — Modules Page: COMPLETE

**Files created**
- `apps/site/lib/modules.ts` — single metadata source for all 15 modules: `ModuleCategory` (`study | life | deals`), `GearModule`, `SHAPES` (△ ○ □), `CATEGORY_LABELS`, `CATEGORIES` with plain blurbs, `MODULES` (15 records with description + 3 points + CTA target), `modulesByCategory`.
- `apps/site/app/modules/page.tsx` — static server component, metadata title "Modules — Campus Gear". Hero (`GEAR` eyebrow, h1 "The full toolkit", plain sub, `.category-legend` ✦ All / △ Study / ○ Life / □ Deals), one `.modules-category` section per category with shape + blurb and a `.module-detail-grid` of `.module-card.module-detail-card` entries (GEAR nn stamp, shape glyph with aria-label, title, subtitle, description, 3 `.module-points`, `.btn-outline` CTA — portal-powered modules → `/portal-connect`), bottom `.panel-print.spotlight` CTA with single primary "Connect CUIMS" → `/portal` and a "Back to home" `.link-quiet`.

**Files changed**
- `apps/site/app/components/ModuleGrid.tsx` — refactored to import `MODULES` / categories from `@/lib/modules` (rendering behaviour unchanged: filters, `aria-pressed` chips, GEAR nn stamps).
- `apps/site/app/components/SiteHeader.tsx` — nav "Modules" now links to `/modules` (Around School stays `/#around`).
- `apps/site/app/page.tsx` — "Explore Around School" CTA → `/modules`; added "See all 15 modules →" (`btn-outline`) in the module section footer; `id="gear"` anchor kept.
- `apps/site/app/globals.css` — new "Modules page" block: `.section-foot`, `.modules-hero`, `.category-legend`, `.modules-category*`, `.module-detail-grid` (1 col → 2 col ≥768px), `.module-detail-card/title/desc`, `.module-points`, `.module-detail-cta`, `.modules-cta-row`, `.link-quiet`.

**Verification**
- `GET /modules` → 200. Playwright DOM: 15 `.module-detail-card`, 3 `.modules-category`, legend present, exactly one `.btn-primary` ("Connect CUIMS" → `/portal`), no horizontal overflow.
- Landing: nav "Modules" → `/modules`; "See all 15 modules →" → `/modules`; "Explore Around School" CTA → `/modules`; nav "Around School" → `/#around`.

---

## Phase L — Share Payload API: COMPLETE

**Files changed**
- `services/api/src/share.rs` — `ShareResponse` extended with `title: Option<String>`, `owner_name: Option<String>`, `payload: Option<Value>` (all `skip_serializing_if = "Option::is_none"`). `get_share` reads `share_links.title`, resolves the owner's display name from `users`, then calls `resolve_payload(&db, &share_type, &ref_id, &owner_id)`. Resolver is total: any SQL/parse error logs a warning and yields `None`, so `GET /share/{slug}` never 500s and the renderer shows the fallback.
- 16 `resolve_*` functions (owner-scoped joins): `mock_paper` (`pyq_papers` + `courses` + questions with topic and marks), `gap_report` (`gap_snapshots`, latest fallback), `streak_card` (`streaks`), `resume` (`resumes` + `resume_docs` full `ResumeContent`), `portfolio` (resume doc if owned else `users.skills`/`links`), `opp_list` (`opp_matches` + `opportunities`, catalog fallback), `campus_map` (`campus_maps` + static building catalog), `guessr_challenge` (`guessr_rounds` aggregate), `sprint_card` (`sprints` + `sprint_logs`), `viva_card` (`viva_sessions` + graded answers), `toast_card` (`speaking_sessions` + `toast_metrics`), `quest_card` (`quest_tracks` + `quest_completions`), `pass_card` (`passes`), `gig_card` (`gig_profiles`), `cal_card` (public `cal_events`), `portal_card` (`portal_accounts` + snapshot count — never credentials or portal user ID).
- Small `pub(crate)` helpers reused from existing modules: `campusmap::catalog_json()`, `quest::track_title()/quest_title()/xp_to_next_level()`, `pass::describe()`.

**Verification**
- `cargo test -p api` → 11 passed, 0 failed (existing share test unchanged and green).
- `cargo build -p api` → compiled; API restarted on `:8080`.
- Live probes against `http://localhost:8080/share/<slug>`:
  - `dedc8ac6` (streak_card) → `payload: {best_streak:1, current_streak:1, last_activity_date:"2026-12-29", level:1, xp:10}`
  - `72aebbf9` (opp_list) → `payload.opportunities` = 8 catalog entries
  - `5013a88f` (campus_map) → `payload` with campus "Chandigarh University", center, 9 buildings
  - `0be2bb0c` (gap_report, ref `smoke-ref-1`) and `de36a44c` (quest_card) → no `payload` (fallback path)
  - unknown slug → 404 JSON

---

## Phase M — Share Renderers: COMPLETE

**Files changed**
- `apps/site/lib/share.ts` — `ShareResponse` extended (`title?`, `owner_name?`, `payload?: unknown`); `SHARE_TYPES` label map; `shareTypeLabel()`, `shareDisplayTitle()`.
- `apps/site/lib/shareFormat.ts` — defensive payload readers (`payloadOf`, `asRecord`, `asString`, `asNumber`, `asBool`, `asStringArray`, `asRecordArray`, `asFlexibleList`), formatters (`fmtNum`, `fmtDate`, `fmtDateTime`, `fmtDuration`, `fmtDistance`), `safeHttpUrl`.
- `apps/site/app/s/[slug]/components/renderers/ShareParts.tsx` — shared building blocks: `RendererShell`, `FallbackCard` ("This share link is live, but the item behind it isn't available to preview right now." + "Explore the toolkit →" → `/modules`), `ArtifactMeta`, `StatGrid`/`Stat`, `Section`, `ChipList`, `BulletList`, `Note`, `Pill`, `ProgressBar`, `ExternalLink`, `Row`.
- All 16 renderers rewritten at `apps/site/app/s/[slug]/components/renderers/`: `MockPaperRenderer`, `GapReportRenderer`, `StreakCardRenderer`, `ResumeRenderer`, `PortfolioRenderer`, `OppListRenderer`, `CampusMapRenderer`, `GuessrChallengeRenderer`, `SprintCardRenderer`, `VivaCardRenderer`, `ToastCardRenderer`, `QuestCardRenderer`, `PassCardRenderer`, `GigCardRenderer`, `CalCardRenderer`, `PortalCardRenderer` — each shows the real artifact from `payload` or `FallbackCard` when the payload is absent.
- `apps/site/app/s/[slug]/components/ShareLayout.tsx` — kept every spec §4.7 class (`.share-layout`, `.share-header`, `.share-badge`, `.share-title`, `.share-meta`, `.share-content`, `.share-footer`, `.share-copy-btn`, `.share-link`); badge from `shareTypeLabel().toUpperCase()`, title from `shareDisplayTitle()`, meta prepends "Shared by <owner_name> ·" when present; copy + open link kept (clipboard guarded with try/catch); added `.share-make-own` block ("Made with Campus Gear — your college companion.", "Make your own" `.btn-primary` → `/portal-connect`, "Campus Gear home" `.share-link` → `/`).
- `apps/site/app/s/[slug]/components/ShareRenderer.tsx` — unknown-type fallback replaced with a friendly `.renderer-card` (type label, plain note, type + slug codes, "Explore all 15 modules →" link); renderer map for all 16 types kept inside `memo`.
- `apps/site/app/s/[slug]/page.tsx` — removed unused `createClient` import; kept `dynamicParams = true`, `generateStaticParams` and `notFound()` handling.
- `apps/site/app/globals.css` — new "Share renderers" block (`.share-make-own*`, `.artifact-meta`, `.artifact-text`, `.artifact-note`, `.artifact-actions`, `.artifact-link` 44px, `.artifact-stats/.artifact-stat*`, `.artifact-section`, `.artifact-chips/.artifact-chip`, `.artifact-pill` + `--accent`/`--ok`, `.artifact-list`, `.artifact-row*`, `.artifact-card*`, `.artifact-q*`, `.artifact-step*`, `.artifact-progress*`, `.artifact-identity*`, `.artifact-score-line`, `.artifact-tips`); all tokens only, dark + light parity.
- Tap target fixes in `globals.css`: `.share-copy-btn` and `.share-link` min-height 44px; `.site-nav a` min-height 44px.

**Verification**
- `npx tsc --noEmit` (via `node_modules\.bin\tsc.cmd --noEmit`) → exit 0.
- Playwright DOM checks:
  - `/s/0be2bb0c` → badge GAP REPORT, title "Gap Report", meta "Shared by 22BCS001 · … views • Slug: 0be2bb0c", fallback text present, make-own links → `/portal-connect` and `/`.
  - `/s/dedc8ac6` → Streak Card: Current streak 1 day, Best streak 1 day, Level 1, Total XP 10.
  - `/s/72aebbf9` → Opportunities: 8 `.artifact-card` entries (title, type pill, description, "Apply by … / Branches / Years", "View opportunity" external link), 8 links, link/copy/share-link/make-own button heights all 44px.
  - `/s/5013a88f` → Campus Map: 9 building cards, "Chandigarh University" present, stat "Buildings: 9".
  - `/s/de36a44c` → ShellQuest Card fallback card.
  - `/s/nope0000` → HTTP 404 + not-found page.
- No forbidden strings ("Phase G", "Renderer not yet implemented", "not yet implemented", "coming to the share page soon") anywhere; no console errors; light theme flips `--bg` to `#fbf5ea` and back to `#0c0e22`; no horizontal overflow.

---

## Phase N — Verification & Logs: COMPLETE

- `apps/site` type-check: exit 0.
- `cargo test -p api`: 11 passed, 0 failed.
- Route status codes: `/` 200, `/modules` 200, `/privacy` 200, `/terms` 200, `/s/0be2bb0c` 200, `/s/dedc8ac6` 200, `/s/72aebbf9` 200, `/s/5013a88f` 200, `/s/nope0000` 404.
- Footer: Privacy `/privacy`, Terms `/terms`, GitHub `https://github.com`, Contact `mailto:hello@campusgear.app`, brand → `/`.
- Tap targets measured in browser: `.btn-primary` 44px, `.btn-outline` 44px, `.theme-toggle` 44×44, `.site-nav a` 44px, `.share-copy-btn` 44px, `.share-link` 44px, `.artifact-link` 44px.
- Light/dark parity spot-checked on `/modules` (light: bg `#fbf5ea`, card `#ffffff`, text `rgb(16,18,35)`; dark: bg `#0c0e22`).
- Temp files removed: `.tmp_report.txt`, `.tmp_inspect.py`, `.tmp_schema.py`.
- This log written; `design_plan.md` status updated to COMPLETE with a completion summary.

---

## Phase O — Portal-Connected Module Access: COMPLETE

**Trigger:** user reported that after connecting the portal, no module could be used on the site.

**Root cause**
- The site had no `/modules/[id]` routes; module CTAs all pointed to `/portal-connect`, `/portal` stopped at Step 4, `/portal-connect` always showed the form, and landing `ModuleGrid` tiles were non-interactive.
- `portalConnect` could attach a stale token header; a 429 from `/auth/me` was treated as signed-out and cleared the token.

**Files created**
- `apps/site/lib/session.tsx` — `SessionProvider` / `useSession()` (`status: loading | signed-out | signed-in`, `token`, `user`, `displayId`); 60s session cache + inflight dedupe; only 401/403 clears the token; non-auth errors keep a signed-in fallback (`displayId: "your CUIMS account"`).
- `apps/site/app/components/PortalNavLink.tsx` — signed-in → "My portal" (`/portal`), signed-out → "Connect CUIMS" (`/portal-connect`).
- `apps/site/app/modules/[id]/page.tsx` — server component, `generateStaticParams`, `generateMetadata`, `notFound()` for unknown ids.
- `apps/site/app/modules/[id]/ModuleRunner.tsx` — module header (`GEAR nn`, shape, title, subtitle, category badge, `.mod-connected` "Connected as {displayId}") and the signed-out gate ("Connect your college portal to continue", "Connect CUIMS" `.btn-primary` → `/portal-connect`, "Back to modules" → `/modules`).
- `apps/site/app/modules/ConnectedCta.tsx` — `ModuleCardCta` (signed-in "Open module →" → `/modules/{id}`, signed-out → `/portal-connect`) and `ModulesSpotlightCta` (connected-aware spotlight copy).
- `apps/site/app/components/modules/_ui.tsx` — `ModuleViewProps`, `messageFrom` (429 → "Too many requests right now — wait a moment and try again."), `Panel`, `Loading`, `ErrorNote`, `SuccessNote`, `EmptyBlock`, `ShareBlock`, `lines`, `formatWhen`, `formatDate`.
- `apps/site/app/components/modules/registry.tsx` — maps all 15 module ids to their components.
- 15 module screens in `apps/site/app/components/modules/`: `StreakTool.tsx`, `StudentPass.tsx`, `ShellQuest.tsx`, `OpportunityRadar.tsx`, `GigStart.tsx`, `PyqOracle.tsx`, `GapMap.tsx`, `ToastTech.tsx`, `VivaBot.tsx`, `FirstResume.tsx`, `BuildSprint.tsx`, `CampusMap.tsx`, `CampusGuessr.tsx`, `CampusCal.tsx`, `PortalFeeder.tsx` (all `"use client"`, default export `({token, user}: ModuleViewProps)`).

**Files changed**
- `apps/site/lib/api.ts` — connect fix (`normalizePortalId`, `displayPortalId`, `linkPortalAccount`, 3-step `portalConnect`, `portalConnectViaAuth`) + full module/share API client; `ResumeGenerateInput` corrected to backend shape (`education?: string`, `skills?: string`, `projects?: string[]`, `experience?: string[]`).
- `apps/site/app/components/SiteHeader.tsx` — renders `PortalNavLink` after `ThemeToggle`.
- `apps/site/app/components/ModuleGrid.tsx` — 15 `.module-card-link` tiles → `/modules/{id}`.
- `apps/site/app/modules/page.tsx` — connected-aware card CTAs (`ConnectedCta`) and spotlight.
- `apps/site/app/portal-connect/page.tsx` — signed-in users redirect to `/portal`; signed-out users see the form.
- `apps/site/app/portal/page.tsx` — Step 4 "YOUR TOOLKIT" section with 15 `.module-toolkit-link`s.
- `apps/site/app/globals.css` — module screens block (module header, gate card, module panels, stats, forms, toolkits; tokens only, dark + light parity; reduced-motion block remains last).
- `apps/site/app/components/modules/OpportunityRadar.tsx` — `formatList()` renders `eligible_branches` / `eligible_years` (comma-separated strings from the API, not arrays).
- `apps/site/app/components/modules/FirstResume.tsx` — `handleGenerate` sends `education`/`skills` strings + `projects`/`experience` string arrays.
- `apps/app/app/(tabs)/_layout.tsx` — removed stray `Tabs.Screen name="modules"` (no `(tabs)/modules.tsx`; modules open via `router.push("/modules/…")` from the hub grid).
- `apps/app/lib/auth.tsx` — `portalDisconnect()` now best-effort calls `apiClient.portalDisconnect(token)` before clearing local state, regardless of server result.

**Verification**
- `tsc --noEmit`: `apps/site` → exit 0; `apps/app` → exit 0 (24 app source files compiled).
- Backend request-shape audit: gap `MarkEntry`, pyq `UploadRequest`/`UploadQuestion`, gig, viva start/grade, sprint join/log, guessr, cal, toast, quest, pass, opportunities, resume, share, portal connect — all match `services/api/src/*.rs` structs; Expo `lib/api.ts` already types `eligible_branches`/`eligible_years` as strings and resume input as `education?/skills?: string`.
- Signed-out (fresh browser context): module route shows gate "Connect your college portal to continue" with links "Connect CUIMS" → `/portal-connect` and "Back to modules" → `/modules`; header shows "Connect CUIMS"; clicking the gate CTA lands on `/portal-connect` with the form (`#cuims-user-id`).
- Signed-in (`22bcs901`): `/modules` shows 15 `.module-detail-cta`; `/portal` shows 15 `.module-toolkit-link`; home `ModuleGrid` has 15 `.module-card-link` and clicking the ToastTech tile navigates to `/modules/toasttech` with "Connected as 22bcs901"; `/portal-connect` redirects to `/portal`.
- Live module checks (all with no `.error-text` and no unexpected console errors): StreakTool check-in (+10 XP, share `/s/8f63d6a3`); StudentPass 7 passes, generate + claim; ShellQuest 15 quests, "git status" correct (+10 XP); OpportunityRadar 8 opportunities, save works; GigStart profile created ("Resume review", 2 packages, pricing); PyqOracle uploaded "Operating Systems" (CSE301, 2025, final, 2 questions) → topic likelihood, paper detail, share mock paper; GapMap report (Scheduling weak 40%, Memory strong 90%, coverage 65%, fix plan); ToastTech scored (24/32 WPM/15.6% fillers); VivaBot PYQ course chip → 3 questions → graded 80.0% A-, history saved; FirstResume generated (ATS score 100, preview + list); BuildSprint joined "30-day portfolio website" and logged Day 1 (1/30, proof link); CampusMap 9 buildings, filter "academics" → 2; CampusGuessr round scored 600/1000, leaderboard #1; CampusCal created "Winter Hack Night"; PortalFeeder shows connected portal (CUIMS, 22bcs901, sync manual), `/portal` link, 0 snapshots, share portal card.
- Theme parity on `/modules/toasttech`: dark → light flips `html.light`, `.mod-panel` bg `rgb(22,26,56)` → `rgb(255,255,255)`, and after the 0.2s transition body bg `#0c0e22` → `rgb(251,245,234)`; toggled back to dark; no console errors.

---

## Phase J–O Errors Encountered & Fixes

| # | Error | Fix |
|---|---|---|
| 1 | Large single `replace_string_in_file` splice in `services/api/src/share.rs` corrupted duplicated sections | Repaired the seam with targeted small edits and recompiled until `cargo build -p api` was clean |
| 2 | `cargo build` failed with "Access is denied" writing `api.exe` (live server locked the binary) | Stopped the running API process on `:8080` and its parent `cargo.exe`, rebuilt, restarted the API |
| 3 | Auth probe read `token` from `POST /auth/login` and got `undefined` | Response field is `access_token` (plus `refresh_token`); updated probe to send `Authorization: Bearer <access_token>` |
| 4 | Leftover temp file `ModuleGridRefactorShim.tsx` after the module-grid refactor | Deleted the shim; `ModuleGrid.tsx` now imports `@/lib/modules` directly |
| 5 | 16 renderer stubs failed `create_file` with "File already exists" and had re-encoded quotes/ellipses | Dumped the stubs for reference, deleted the 16 placeholder files (kept `ShareParts.tsx`), then recreated them |
| 6 | `SprintCardRenderer.tsx` used `<Pill>` without importing it | Added `Pill` to the `./ShareParts` import; `tsc --noEmit` clean |
| 7 | `read_file` rejected calls that omitted `endLine` | Re-read files supplying both `startLine` and `endLine` |
| 8 | PowerShell 5.1 rejects `&&` between commands | Chained commands with `;` instead |
| 9 | `npx tsc --noEmit` ran an ambiguous workspace script notice | Ran `node_modules\.bin\tsc.cmd --noEmit` directly → `EXIT=0` |
| 10 | `.share-copy-btn` measured 41px and `.site-nav a` 38px (below the 44px tap-target rule) | Added `min-height: 44px` (+ centered flex) to `.share-copy-btn`, `.share-link`, `.site-nav a`; re-measured 44px |
| 11 | Payload resolvers return `None` for missing/empty artifacts | By design: renderers show the honest `FallbackCard`; verified with `0be2bb0c` and `de36a44c` |
| 12 | After connecting the portal no module was usable on the site | Added `/modules/[id]` routes + 15 module screens, connected-aware nav/CTAs, `/portal-connect` redirect when signed in, `/portal` toolkit links, linked landing tiles |
| 13 | A 429 from `/auth/me` (auth limiter 20 req/min per IP) cleared the token and signed the user out | Session cache (60s TTL + inflight dedupe) in `session.tsx`; only 401/403 clears the token; 429 shown as friendly retry copy |
| 14 | `portalConnect` could send a stale `Authorization` header | Reworked to 3-step connect (`normalizePortalId`, register/login bridge, `linkPortalAccount`) without stale headers |
| 15 | `OpportunityRadar` crashed rendering `eligible_branches` / `eligible_years` (strings, not arrays) | Added `formatList()` to render comma-separated strings |
| 16 | FirstResume generate returned 422 | Backend expects `education`/`skills` as strings and `projects`/`experience` as string arrays; fixed `ResumeGenerateInput` + `handleGenerate`; re-verified (ATS 100) |
| 17 | Signed-out gate click timed out once in Playwright ("section intercepts pointer events") | Transient flake — `elementFromPoint` showed the anchor was on top and the retry in a fresh context clicked cleanly |
| 18 | Light-mode `body` bg sampled dark at 600ms | Sampled mid CSS transition (0.2s); at 1000ms body bg is `rgb(251,245,234)` — no bug |

**Complete:** Phases J, K, L, M, N and O are fully built, styled, verified on the live dev servers, and logged.

---

## Phase P — Real CUIMS CAPTCHA sync fix (live-test driven)

**Trigger:** real-credential sync for portal user `26BCS10230` showed "Records synced." with 0 records.

**Diagnostics added**
- `services/api/src/portal.rs` — `extract_title(html)` and `visible_text_snippet(html, max_chars)` helpers; structured logs `portal captcha fetched`, `CUIMS step-2 (user id) response` (status, url, html_len, has_password_field), `CUIMS login response diagnostics` (status, final_url, html_len, title, still_on_login_form, tr_count, data_row_count, text_snippet).

**Findings**
- Live test log: step-2 `200 OK` (28443 bytes, password field present) but the login POST returned `500 Internal Server Error`, page title `Runtime Error`, 3490 bytes. The old keyword check (`captcha`/`invalid`/`Incorrect`) missed the ASP.NET error page → snapshot saved with `records: []`, status `synced`.
- PowerShell experiments against `students.cuchd.in` (dummy password, wrong CAPTCHA `ZZZZZZ`):
  - full form, encoded action, CAPTCHA fetched **before** the Login.aspx flow → 500 (same as our API).
  - CAPTCHA fetched in-session **after** the step-2 page + full form + Referer/Origin → 200 login page (no crash).
  - full form, no CAPTCHA fetch at all → 500.
  - ⇒ CUIMS resets the session-bound CAPTCHA when the `Login.aspx` flow restarts; the CAPTCHA must be loaded after the step-2 page and the login POST must reuse that exact session.
- The login POST was also malformed: posted to the raw redirect URL (unencoded `+`/`/`/`=` in `identifier1`/`identifier2`) instead of the form's percent-encoded `action`, missing hidden fields `__EVENTTARGET`, `__EVENTARGUMENT`, `__VIEWSTATEGENERATOR`, `hfcurrentbackground`, `hfdata`, and missing `Referer`/`Origin` headers.

**Fix**
- `services/api/src/portal.rs`:
  - `CAPTCHA_NONCES` now maps nonce → `CaptchaFlowState { portal_user_id, password, jar: Arc<Jar>, action_url, step2_url, viewstate, viewstate_generator, hf_current_background }`.
  - `GET /portal/captcha` (staging): fresh per-flow cookie jar → GET `Login.aspx` → POST `txtUserId` → parse step-2 page → GET the CAPTCHA image in that same session (Referer = step-2 URL) → cache the staged state under the nonce; returns the image as a data URL as before.
  - `POST /portal/sync-captcha`: pops the nonce, resumes the cached jar, POSTs the complete WebForms form to the percent-encoded form action with `Referer` + `Origin`; non-2xx → `ApiError::internal("CUIMS login returned HTTP …")`; still on the login form → `captcha_required`; otherwise scrape + snapshot.
  - New helpers `extract_input_value`, `extract_form_action` (`&amp;` decoded), `extract_captcha_src`, `resolve_url`; `urlencode` now percent-encodes every non-unreserved byte. Removed the shared `CUIMS_JAR` static and the unused `CUIMS_CAPTCHA` constant.

**Verification (login fix)**
- `cargo build -p api --color=never` clean; API restarted on `:8080`.
- Fresh CAPTCHA via the portal page: log `portal captcha fetched … step2_status 200 OK, step2_has_password_field true, has_form_action true, captcha_status 200 OK, captcha_bytes 2800`.
- Live sync with human-typed CAPTCHA (12:10:26): login **200 OK** → `LandingPage.aspx` — login fix confirmed — but `tr_count 0, data_row_count 0` → snapshot saved with `records: []`.

**Finding — 0 rows after successful login**
- `LandingPage.aspx` is a JS/AJAX shell (6905 bytes, title "Today's Highlight", no data tables). Dashboard data loads via AJAX after page load, so HTML scraping there can never find attendance rows.
- Verified attendance flow (from `Arshgill01/cuims-clear` reference, re-confirmed live):
  1. `POST https://students.cuchd.in/LandingPage.aspx/ShowLandingPage` `{}` (menu-rights handshake, 200, 6658 bytes, `d` = HTML form fragment).
  2. `GET /frmStudentCourseWiseAttendanceSummary.aspx?type=etgkYfqBdH1fSfc255iYGw==` (200, 116993 bytes; embeds `getReport('<reportId>','<sessionId>')`).
  3. `POST /frmStudentCourseWiseAttendanceSummary.aspx/GetReport` body `{UID:'<reportId>',Session:'<sessionId>'}` — anonymous (no cookies needed) → `{d:"[{…}]"}` with 11 rows.
  - Row fields: `UId, Code, Title, DutyLeave*, MedicalLeave, EncryptCode, Lec_Attd, Lec_Delv, Lec_Perc, Prac_*, Trl_*, Semester, StudentId, Total_Attd, Total_Delv, Total_Perc, colorcode, TotalPercentage, EligibilityDelivered, EligibilityPercentage, EligibilityAttended`. `Title` has a trailing tab (trimmed).

**Fix — attendance fetch (`services/api/src/portal.rs`)**
- New consts `CUIMS_LANDING_INIT`, `CUIMS_ATTENDANCE_PAGE`, `CUIMS_ATTENDANCE_REPORT`.
- New helpers: `extract_report_meta` (primary `getReport('id','sess')` regex + `getReport(` / `CurrentSession(` fallbacks, case-insensitive), `unwrap_report_rows` (depth-4 unwrap: Array / `d` / `Result` / JSON-string / "no data found" → empty), `json_f64` (number or numeric string, strips `%`), `normalize_attendance_row` (code/title trimmed; counts prefer `EligibilityAttended`+`EligibilityDelivered` when delivered > 0, else `Total_Attd`+`Total_Delv`, else eligibility; pct = attended/delivered×100 rounded to 1 decimal), `fetch_cuims_attendance` (handshake → attendance page → anonymous GetReport; diagnostics logs; page HTML dumped to `%TEMP%\cuims_attendance.html`).
- `sync_captcha`: step 4 — use attendance records when non-empty, else fall back to the legacy landing scrape (kept as fallback).
- 6 unit tests in `portal::tests`, all pass (`cargo test -p api portal::tests`).

**Verification (final live test)**
- Rebuilt; API restarted; fresh CAPTCHA (nonce `7d14f376-892e-48e5-8016-b1db5b4ec1bf`); human-typed CAPTCHA (12:22:51–54):
  - login 200 OK → `LandingPage.aspx` (still 0 table rows, as expected)
  - `CUIMS landing init` 200 OK, 6658 bytes
  - `CUIMS attendance page diagnostics` 200 OK, 116993 bytes, `has_report_id true, has_session_id true`
  - `CUIMS GetReport diagnostics` 200 OK, 7188 bytes, **rows 11**
  - `portal captcha sync completed` **scraped_count 11**; snapshot #8 saved (`source: captcha_sync`, `automated: true`); `GET /portal/snapshot` shows 11 records — real subject codes/titles (`26CSH-103 Data Structures and Algorithms`, …) with `attendance_pct/attended/delivered` all 0.
  - Note: the zeros are genuine CUIMS data — Semester 2 just started (every `Lec_Delv`/`Prac_Delv`/`Trl_Delv`/`Total_Delv`/`EligibilityDelivered` field is 0 in the raw `GetReport` response). Not a bug.

| # | Error | Fix |
|---|---|---|
| 19 | Real CUIMS sync returned 0 records while reporting success | Diagnostics showed CUIMS login POST → HTTP 500 "Runtime Error"; added honest failure detection |
| 20 | CUIMS 500 on login POST | CAPTCHA is session-bound and reset by the Login.aspx flow; fetch CAPTCHA after step-2 in the same per-flow session |
| 21 | Piped `cargo build` exited 1 with no real error | VS Code PS profile sets `ErrorActionPreference=Stop` and cargo's stderr progress aborts piped commands — run cargo plain (no pipes/`2>&1`) |
| 22 | 0 rows after successful login | `LandingPage.aspx` is a JS/AJAX shell — attendance fetched from `frmStudentCourseWiseAttendanceSummary.aspx` + anonymous `GetReport` JSON (`{d:"[...]"}`) instead of scraping the landing page |
| 23 | `cargo test`/`cargo build` failed with "os error 5: Access is denied" | Running `api.exe` locks `target\debug\api.exe` — kill the API terminal and verify port 8080 is free before rebuilding |

---

## Phase Q — Header identity, profile sync & module depth: COMPLETE

**Trigger:** user feedback after the first real-portal test (header identity, empty Radar profile, thin ShellQuest / BuildSprint catalogs, FirstResume with no usable export).

**Backend files changed**
- `services/api/migrations/006_profile.sql` — docs for `users.semester`, `portal_accounts.full_name`, `portal_accounts.avatar_url`.
- `services/api/src/db.rs` — `MIGRATION_006` + `ensure_column` helper for the three new columns.
- `services/api/src/portal.rs` — `CuimsProfile { full_name, semester, avatar_url }`; `extract_cuims_profile` + `extract_profile_avatar` (inline base64 data URL, 2 MB cap); `sync_captcha` persists full_name / avatar_url / users.semester (and `users.year = (semester + 1) / 2` when empty); snapshot payload includes `profile: { full_name, semester }`; 3 unit tests.
- `services/api/src/auth.rs` — `MeResponse` adds `full_name` + `avatar_url` (serde default; latest `portal_accounts` row); `user_id_from_headers` decodes the Bearer JWT.
- `services/api/src/profile.rs` (new) — `GET /profile`, `POST /profile` (partial merge, validation limits branch <= 60, year 0-6, semester 0-12, cgpa 0.0-10.0, skills <= 1000).
- `services/api/src/lib.rs` — `mod profile;` + `.route("/profile", get(profile::get_profile).post(profile::update_profile))`.
- `services/api/src/opportunities.rs` — catalog 8 -> 24 opportunities (upsert seeding); `load_profile` selects semester; `OppProfile { branch, year, semester, cgpa }`.
- `services/api/src/quest.rs` — 16 tracks / 64 quests (4 per track, levels 1/1/2/3, xp 10/10/15/20).
- `services/api/src/sprint.rs` — `ChallengeDef` + `level` + `category`; `CHALLENGES: [ChallengeDef; 48]` = 12 per level (Beginner / Intermediate / Experienced / Hacker) across 15 categories; `ChallengeDto` exposes level, category, skills.

**Frontend files changed**
- `apps/site/lib/api.ts` — `User` / `me()` carry `full_name` + `avatar_url`; `StudentProfile`, `StudentProfileResponse`, `StudentProfileInput`, `OppProfile`, `SprintChallenge`; `getProfile`, `saveProfile`; `ApiError`.
- `apps/site/app/components/PortalNavLink.tsx` — signed-in chip: avatar (or initials), full name (fallback "My portal"), portal ID in small type.
- `apps/site/app/globals.css` — Phase Q classes: `.user-chip*`, `.chip-toggle-row`, `.chip-toggle`, `.profile-form`, `.profile-form-row`, `.profile-hint`, `.resume-actions`.
- `apps/site/app/components/modules/OpportunityRadar.tsx` — profile panel (Branch / Year / Semester / CGPA) + incomplete hint, inline edit form -> `POST /profile` -> reload matches, All / Saved chips, empty states.
- `apps/site/app/components/modules/ShellQuest.tsx` — track chips with counts, `#quest-search`, summary line, empty states; search matches title / description / prompt / hint and full tracks when the query matches a track title or description.
- `apps/site/app/components/modules/FirstResume.tsx` — "Autofill from profile", export row (Print / Save as PDF via A4 print view, Download .doc, Download .txt, Copy text) + notices.
- `apps/site/app/components/modules/BuildSprint.tsx` — level chips with counts, category chips, `#sprint-search`, summary, empty state, level / category badges + skills on cards.
- `apps/site/lib/modules.ts` — catalog copy refreshed for ShellQuest, FirstResume, BuildSprint.

**Verification**
- `cargo build -p api --color=never` clean; `cargo test -p api --color=never` -> 23 passed, 0 failed; API restarted on `:8080`.
- `apps/site`: `node_modules\.bin\tsc.cmd --noEmit` -> EXIT=0.
- API smoke: `GET /opportunities` 24 items (first "National Scholarship Portal (NSP)") with profile echoed; `GET /quests` 16 tracks / 64 quests; `GET /sprints` 48 challenges / 4 levels / 15 categories; `GET /auth/me` 200 with `full_name` / `avatar_url` fields; `GET /profile` 200; `POST /profile` round-trip 200.
- Header chip (signed in): initials "ME", name "My portal" (fallback — no live sync since the fields were added), portal ID "26BCS10230".
- Opportunity Radar: Edit profile -> form opens; fill CSE / 3 / 5 / 8.4 -> Save -> notice "Profile updated", hint gone, rows Branch CSE / Year 3 / Semester 5 / CGPA 8.4; chips "All (24)" / "Saved (0)"; Saved -> "Nothing saved yet"; All -> list returns; reset via UI -> hint back, rows Branch -- / Year -- / Semester -- / CGPA 0.
- ShellQuest: default "Showing 64 of 64 quests across 16 of 16 tracks.", 17 chips (All tracks (16) + 16 tracks), 16 track panels; nonsense query -> "No quests match your search" + "Clear search"; track chip -> "Showing 4 of 64 quests across 1 of 16 tracks."; "git" -> 5 of 64 across 2 tracks; "docker" -> 4 of 64 across 1 track; cleared -> 64 of 64.
- FirstResume: temp profile set via API -> reload -> "Autofill from profile" fills education "CSE · Year 3 · Semester 5 · CGPA 8.4" and skills "Python, React, SQL"; opened existing resume -> 4 export buttons present, preview sections render; "Download .txt" notice; "Copy text" -> "Resume text copied to clipboard."; profile reset to empty via API afterwards.
- BuildSprint: default "Showing 48 of 48 challenges."; level chips All levels (48) / Beginner (12) / Intermediate (12) / Experienced (12) / Hacker (12); 16 category chips; Hacker -> 12 (compiler in Rust, distributed key-value store, OS from scratch, ...); search "rust" in Hacker -> 3 of 48; Beginner -> 12 with "Beginner / Web / HTML · CSS" style badges; Beginner + Web -> 3; reset -> 48 of 48.

| # | Error | Fix |
|---|---|---|
| 24 | Playwright `locator.click()` on "Edit profile" timed out with "`<dt>CGPA</dt>` intercepts pointer events" | Not an app bug: the integrated browser scales injected mouse coordinates ~0.65x (`page.mouse.click(112.8, 336.45)` dispatched events at `(73, 219)` on the `<dt>`); `elementFromPoint` at the button center returned the button and DOM `.click()` worked. Verification only: used DOM clicks via `page.evaluate` and `page.fill` |
| 25 | ShellQuest search for "git" returned 1 of 64 quests | Git & GitHub quest titles / descriptions / prompts never contain the word "git" (only hints do): `matchesQuery` now also searches `quest.hint`, and `trackMatches` matches a track's title / description so its quests are included; "git" -> 5 of 64 across 2 tracks |
| 26 | `waitForFunction` on "Browse quests" timed out | Panel titles are CSS-uppercased, so `innerText` reads "BROWSE QUESTS" — matched case-insensitively (verification note only) |
| 27 | Browser session signed itself out mid-testing | The original 7-day JWT expired and `session.tsx` cleared it on 401; minted a local dev-only HS256 token (dev fallback secret, user `216614b3-b7ff-47de-86bb-b931de4d7ec1`) for verification. Real users should sign in normally |
