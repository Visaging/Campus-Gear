# PROJECT CAMPUS GEAR — CAMPUS GEAR FRONTEND DESIGN PROMPT

## PURPOSE
You are a senior product designer and frontend engineer. Your job is to design the complete frontend for **Campus Gear** — a college companion app (Expo/React Native mobile app + Next.js website). You must produce designs (wireframes, specs, component breakdowns, copy, color tokens, implementation notes) for **both** platforms using the **Campus Gear** theme.

---

## 1. THEME IDENTITY

### Theme Name
**Gear-Verse** *(visual theme for the Campus Gear product)*

### One-sentence concept
Campus Gear wears Gear-Verse: a screen-printed comic poster on ink-navy paper where every module is an Issue card and every student carries a deck. Hot pink for action, electric blue for campus life, comic yellow and mint as small sparks. ○ △ □ shape stamps and stencil GEAR 01–15 numerals give it game-badge energy — loud visuals, calm plain-language words.

### What this theme is NOT
- ❌ NOT money-heist / heist
- ❌ NOT space / mission control / ground control
- ❌ NOT cyberpunk / hacker / system breach
- ❌ NOT detective / noir / cold case
- ❌ NOT classified dossier / OP-XX / security bypass
- ❌ NOT neon, gradients, glitch effects, matrix rain, vaporwave sunsets
- ❌ NOT literal copyrighted characters, masks, logos, or IP artwork — shape language and print texture only

### What this theme IS
- ✅ Screen-printed comic + game-badge visual identity (ink-navy night-print dark mode, warm comic-paper light mode)
- ✅ Shape language: ○ circle = Life, △ triangle = Study, □ square = Deals — with ✦ asterisk for All
- ✅ Stencil `GEAR 01`–`GEAR 15` numerals and "Issue card" framing on modules
- ✅ Halftone dot texture, 2px ink outlines, hard offset shadows, thick rules, starbursts for celebration moments
- ✅ One punch of hot pink per screen; electric blue reserved for Around School; yellow/mint only for highlights and status
- ✅ Warm, approachable, familiar — feels like collectible gear cards
- ✅ Dark mode + light mode on both platforms
- ✅ Plain-language copy a first-year student understands instantly
- ✅ One primary CTA per screen
- ✅ Shared identity between app and website (same logo, same colors, same tone)
- ✅ **Unified sign-in:** CUIMS credentials are the only sign-in. Signing into Campus Gear = connecting your portal. No separate email/password Campus Gear account. (Like Collegia.)

---

## 2. VISUAL IDENTITY

> **Gear-Verse theme.** Product behavior (Sections 3–15) is locked. Where a later section states a visual value that conflicts with this section, this section wins.

### 2.1 Color Tokens

**Dark Mode — "Night Print"**
| Token | Hex | Usage |
|---|---|---|
| `--bg` | `#0C0E22` | Page/screen background (ink navy-black) |
| `--card` | `#161A38` | Cards, modals, input backgrounds |
| `--text` | `#F7F7FB` | Primary body text, headings |
| `--muted` | `#9AA3C7` | Secondary text, captions, placeholders |
| `--accent` | `#FF2E7E` | Primary buttons, active states, links, GEAR numerals (hot pink) |
| `--accent-bg` | `#3A1233` | Selected chip backgrounds, badge fills, hover wash |
| `--accent-2` | `#5C8AFF` | Secondary accent (electric blue) for Around School cards |
| `--border` | `#2A3160` | Card borders, input borders, dividers |
| `--ink` | `#05060F` | Panel outlines, hard offset shadows, starburst outlines |
| `--success` | `#0FD6B2` | Success messages, sync complete (mint) |
| `--warning` | `#FFD84D` | Warnings, expired CAPTCHA (comic yellow) |
| `--error` | `#FF453A` | Error states, failed sync (scarlet — distinct from accent pink) |
| `--highlight` | `#FFD84D` | Starburst fills, streak combos — fill only, pair with ink text |

**Light Mode — "Comic Paper"**
| Token | Hex | Usage |
|---|---|---|
| `--bg` | `#FBF5EA` | Page/screen background (warm comic-paper cream) |
| `--card` | `#FFFFFF` | Cards, modals, input backgrounds |
| `--text` | `#101223` | Primary body text, headings (comic ink) |
| `--muted` | `#5C6480` | Secondary text, captions, placeholders |
| `--accent` | `#C81E56` | Primary buttons, active states, links, GEAR numerals (deep pink, AA on paper) |
| `--accent-bg` | `#FFE1EC` | Selected chip backgrounds, badge fills, hover wash |
| `--accent-2` | `#1F5BE0` | Secondary accent (electric blue) for Around School cards |
| `--border` | `#E6DFD0` | Card borders, input borders, dividers |
| `--ink` | `#101223` | Panel outlines, hard offset shadows, starburst outlines |
| `--success` | `#009C84` | Success messages, sync complete (deep mint) |
| `--warning` | `#A16207` | Warnings, expired CAPTCHA (ochre — readable on paper) |
| `--error` | `#D62020` | Error states, failed sync (scarlet) |
| `--highlight` | `#FFD84D` | Starburst fills, streak combos — fill only, pair with ink text |

**Catchy-but-simple rule:** ~80% of every screen is `--bg` / `--card` / `--text`. `--accent` (pink) appears only on primary buttons, active states, links, and GEAR numerals. `--accent-2` (blue) is reserved for Around School surfaces. Yellow (`--highlight` / warning) and mint (`--success`) appear only for celebration and status. No gradient fills, no glows.

**Primary button contrast rule (accessibility-forced):**
- Dark mode: `--accent` `#FF2E7E` fill with ink-navy `#0C0E22` label (~6.4:1 — AA). Hover: `#FF4D92`. White labels on pink do NOT pass — never use them.
- Light mode: `--accent` `#C81E56` fill with white label (~5.6:1 — AA). Hover: `#A81848`.

### 2.2 Typography
- **Font family:** Inter, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif
- **Headings (h1, h2):** ExtraBold (800), uppercase, letter-spacing -0.01em, color --text — poster-style
- **Sub-headings (h3, h4):** Bold (700), sentence case, color --text
- **Body:** Regular (400), line-height 1.5-1.6, color --text
- **Small text / captions:** 0.875rem (14px), color --muted
- **All-caps labels:** For step labels and badges like STEP 1, GEAR 01 — Bold (700), letter-spaced 0.08em
- **Heading sizes:** h1 32px, h2 24px, h3 20px, h4 18px
- **Body sizes:** large 16px, base 14px, small 12px
- **No display fonts, no handwriting fonts, no monospace for body text**
- **Hierarchy:** One clear h1 per page. Subheads in --muted directly below h1s to create scanability.

### 2.3 Spacing Scale
| Token | Value | Usage |
|---|---|---|
| `space-xs` | 4px | Tight internal padding |
| `space-sm` | 8px | Component gaps |
| `space-md` | 16px | Section padding, card padding |
| `space-lg` | 24px | Section margins |
| `space-xl` | 32px | Large section gaps |
| `space-xxl` | 48px | Hero section vertical padding |

### 2.4 Border Radius
| Token | Value | Usage |
|---|---|---|
| `radius-sm` | 6px | Inputs, badges, chips |
| `radius-md` | 10px | Cards, buttons, module tiles |
| `radius-lg` | 14px | Large cards, hero panels |
| `radius-xl` | 20px | Full-width panels, modals |

Slightly squarer than a soft app — keeps the print/poster feel.

### 2.5 Shadows / Elevation
Hard offset "printed" shadows, not blurred glow:
- **Card (flat)** — light: `0 1px 2px rgba(0,0,0,0.06)` · dark: `0 1px 2px rgba(0,0,0,0.25)`
- **Panel / featured card / hero / CAPTCHA panel — "comic print":** `2px solid var(--ink)` border + hard offset shadow `4px 4px 0 var(--ink)` (both modes). No blur.
- **Card hover:** `translateY(-4px)` + border shifts to `--accent`, shadow to `4px 4px 0 var(--ink)`.
- **Button press:** `translate(2px, 2px)`, hard shadow shrinks to `2px 2px 0 var(--ink)`.
- Restraint: only featured surfaces (hero door cards, CAPTCHA step panel, empty-state card, starburst moments) get the full ink+offset treatment. Ordinary list cards stay flat.
- No heavy blurred drop shadows, no neon glows, no glitch effects.

### 2.6 Texture & Imagery
- **Background texture:** Subtle halftone dot grid (CSS radial-gradient or SVG pattern) at 4–5% opacity on `--bg` only — printed-comic feel without noise.
- **Icon style:** Simple line icons (20–24px), stroke width 2px, rounded joins; `--accent` for primary actions, `--muted` for secondary; inside "sticker chips" (rounded square, 1.5px `--border`, rotated −3° / +2°, straighten to 0° on hover/focus).
- **Shape language (category stamps):** ○ circle = Life · △ triangle = Study · □ square = Deals · ✦ asterisk = All. Each module card carries its category shape as a tiny corner stamp.
- **Stencil numerals:** `GEAR 01`–`GEAR 15` in bold two-digit caps — ink text on `--accent` badge (dark mode: ink navy on pink) or `--accent-bg` chip with `--accent` text. Replaces plain circular number badges.
- **Starburst:** 12-point comic yellow (`--highlight`) star with 2px `--ink` outline — only for streak combos, sync success, and "Records synced." moments.
- **Thick rules + diagonal cuts:** 2px `--ink` (light) / `--border` (dark) rules between major page sections; at most one diagonal slash/speed-line accent per page (hero or section headers).
- **CAPTCHA panel as a drawn card:** the Step 2 image preview sits inside a double-bordered panel (2px `--ink` outer + 1px `--border` inner, `--radius-md`) like a playing card, with a small corner box. Copy stays plain: "Get the CAPTCHA image" / "Type the code shown".
- **Logo:** rounded-square comic stamp (2px `--ink` outline + `4px 4px 0 var(--ink)` offset shadow) containing the ○ △ □ shapes in pink/blue/mint, plus wordmark "Campus Gear" in Inter ExtraBold. Reads as a game badge and a print stamp at once.
- **Module card hover:** lift 4px + border → `--accent` + hard offset shadow appears — the grid feels alive and collectible.
- **Primary button hover:** dark: `#FF4D92` / light: `#A81848`; press shifts `translate(2px, 2px)` with shadow shrink (see 2.5).
- **No photos of people, no IP characters/masks, no sci-fi UI elements, no 3D renders, no gradients.**

---

## 3. DESIGN PRINCIPLES (NON-NEGOTIABLE)

1. **Plain copy:** Replace all jargon with human words.
   - "Connect CUIMS" not "Establish secure portal link"
   - "Get CAPTCHA image" not "Fetch challenge token"
   - "Type the code shown" not "Input bypass sequence"
   - "Sync records" not "Execute synchronization"
   - "Sign in" not "Authenticate"
   - "Create account" not "Register"

2. **One primary CTA per screen.** Never two competing big buttons.

3. **Progressive disclosure:** Show only what's needed at each step. The CAPTCHA flow reveals Step 1 → Step 2 → Step 3 → Step 4 → Step 5, never all at once.

4. **Familiar metaphor:** A student opening a locker or backpack. Everything should feel like something they've touched before.

5. **Dark + light parity:** Every component must look correct in both modes. No hardcoded colors.

6. **Responsive website:** On mobile, the dual-entry doors stack vertically. On desktop, side by side.

7. **Native app feel:** Expo/React Native patterns (SafeAreaView, scroll views, touch feedback, platform-appropriate inputs).

---

## 4. WEBSITE PAGES (Next.js, `apps/site`)

### 4.1 Layout (`layout.tsx`)
- `<html lang="en">`, meta charset, viewport
- `<title>Campus Gear — College Companion</title>`
- Imports `globals.css`
- Applies `.light` or `.dark` class to `<html>` based on theme state (localStorage + system preference)
- Theme toggle in header persists choice to localStorage
- Children rendered in `<body>`

### 4.2 Global Styles (`globals.css`)
- CSS custom properties for light/dark tokens (see Section 2.1)
- `.light { ... }` and `.dark { ... }` classes on `<html>`
- Share page styles preserved from existing file (`.share-layout`, `.share-header`, `.share-badge`, `.share-title`, `.share-meta`, `.share-content`, `.renderer-card`)
- Reset/base styles: box-sizing border-box, font-family system-ui, line-height 1.5, focus-visible outlines
- Utility classes: `.container`, `.card`, `.btn-primary`, `.btn-outline`, `.btn-ghost`, `.input`, `.badge`, `.chip`, `.grid-cols-2` (responsive), `.text-center`, `.muted`, `.accent`

### 4.3 Landing Page (`/`)
**Structure: Backpack/Locker gateway — dual-mode entry.**

**Header (sticky, full width):**
- Left: Logo (backpack/locker glyph + "Campus Gear")
- Center: Nav links — "Modules", "Around School"
- Right: Theme toggle (sun/moon icon), "Connect CUIMS" button (ghost in light, outline in dark) → opens `/portal-connect`

**Section 1 — Hero / Gateway Banner**
- Background: `--bg`, subtle canvas texture
- Headline: "YOUR STUFF. YOUR SCHOOL."
- Subhead: "Everything you need for college, in one backpack."
- Two full-width entry cards side by side (stack on mobile):
  - **Card A — My Stuff** (personal)
    - Icon: Backpack / locker
    - Title: "My Stuff"
    - Description: "Your CUIMS portal, past papers, streak, and resume."
    - CTA (primary, accent): "Open My Stuff" → navigates to app deep link or `/portal`
  - **Card B — Around School** (public)
    - Icon: Map pin / campus
    - Title: "Around School"
    - Description: "Events, internships, campus map, student discounts."
    - CTA (outline): "Explore Around School" → `/modules` or anchor to module grid

**Section 2 — Module Grid (Numbered Cards)**
- Section label (all-caps, small): "GEAR"
- Headline: "Your College Toolkit"
- Filter chips: All / Study / Life / Deals (pills, `--accent-bg` bg when active)
- 15 numbered module cards (2-col mobile, 4-col desktop):
  1. GEAR 01 — PYQ Oracle — Past exam papers
  2. GEAR 02 — VivaBot — Oral exam simulator
  3. GEAR 03 — Streak — Daily XP quests
  4. GEAR 04 — ToastTech — Speaking coach
  5. GEAR 05 — GapMap — Topic weakness map
  6. GEAR 06 — ShellQuest — Git + terminal quests
  7. GEAR 07 — Opportunity Radar — Hackathons & internships
  8. GEAR 08 — StudentPass — Student discounts & packs
  9. GEAR 09 — FirstResume — ATS-safe resume builder
  10. GEAR 10 — GigStart — First ₹ in college
  11. GEAR 11 — BuildSprint — 30-day project challenge
  12. GEAR 12 — CampusMap — 3D campus navigation
  13. GEAR 13 — Campus Guessr — GeoGuessr for your college
  14. GEAR 14 — CampusCal — College event calendar
  15. GEAR 15 — Portal Feeder — CUIMS manual sync
- Each card: `--card` bg, `--border` border, `--radius-md`, title + subtitle + small number badge in corner

**Section 3 — Two-Column Journey**
- Background: `--accent-bg` (light) / slightly darker card (dark)
- Left column: "For your classes" — PYQs, VivaBot, GapMap, Streak, FirstResume
- Right column: "Around campus" — Events, map, internships, discounts, opportunities
- Divider line between columns on desktop; stacked on mobile

**Section 4 — Portal Feeder Spotlight (CAPTCHA centerpiece)**
- Card layout: `--card` bg, padding `space-lg`
- Headline: "Connect your college portal"
- Body: "Link CUIMS, get the CAPTCHA image, type the code, and sync your attendance and marks automatically."
- Steps (small, numbered):
  1. Connect CUIMS (user ID + password)
  2. Get CAPTCHA image
  3. Type the code shown
  4. Sync your records
- CTA (primary): "Connect CUIMS" → `/portal`

**Section 5 — Footer**
- Background: `--card` (light) / `--bg` variant (dark)
- Left: Logo + tagline "Your college companion."
- Center: Links — Privacy, Terms, GitHub, Contact
- Right: Theme toggle + "Made for campus life"

### 4.4 Portal Connect / Sign In (`/portal-connect`)
**This is the only sign-in Campus Gear has. Signing into Campus Gear = connecting your CUIMS portal. No separate email/password Campus Gear account.**

- Centered card (`--radius-xl`, max-width 400px)
- Headline: "Connect your college portal"
- Subhead: "Sign in with your CUIMS credentials to access your papers, streak, and everything else in Campus Gear."
- Form fields:
  - CUIMS User ID (text, placeholder "e.g. 21CS001")
  - Password (type="password", placeholder "••••••••")
  - Checkbox: "Stay signed in" (default checked)
- Primary button: "Connect" (`--accent` bg, white text)
- Error message (if any): `--error` color, below form — plain language ("That user ID or password didn't match.")
- Link: "Forgot your CUIMS password?" (optional, muted) → links to college password reset page
- **No "Create account" link.** There is no separate Campus Gear registration.
- After successful connect: redirects to `/portal` (auto-sync flow) or hub if already connected

### 4.5 Portal Status / Disconnect (`/portal`)
Merged into the existing `/portal` page (Section 4.6). Shows connected account status and "Disconnect" button.

### 4.6 Portal Feeder / CAPTCHA Page (`/portal`)
**The centerpiece feature. Step-by-step progressive disclosure.**

**Header:** "Connect CUIMS" + back link to `/`

**Step 1 — Connect CUIMS**
- Label: "STEP 1 · Connect your college portal"
- Fields:
  - CUIMS User ID (text, placeholder "e.g. 21CS001")
  - Password (password, placeholder "••••••••")
  - Checkbox: "Stay logged in" (default checked)
- Primary button: "Connect" → triggers `/portal/connect` API
- Loading state on button during request
- Error: `--error` text below button

**Step 2 — Get CAPTCHA image** (appears after successful connect)
- Label: "STEP 2 · Get the CAPTCHA image"
- Explanation: "CUIMS shows a CAPTCHA. Tap below to fetch it."
- Primary button: "Get CAPTCHA image" → triggers `/portal/captcha` API
- Result area: Image preview (base64 PNG), alt text "CAPTCHA challenge image"
- Secondary: "Refresh image" (muted, outline)

**Step 3 — Type the code shown** (appears after image loads)
- Label: "STEP 3 · Enter the CAPTCHA code"
- Text input: placeholder "Type the 6 characters shown"
- Primary button: "Sync records" → triggers `/portal/sync-captcha` with answer + nonce
- Loading: "Syncing…"
- Success: `--success` checkmark + "Records synced."
- Error: `--error` "That code didn't match. Try again."

**Step 4 — Paste import (optional)**
- Label: "STEP 4 · Paste CUIMS data (optional)"
- Explanation: "Copy-paste attendance or marks from CUIMS directly."
- Textarea: placeholder "Paste CUIMS data here…"
- Dropdown: Attendance / Marks / Timetable / Results
- Primary button: "Import"

**Step 5 — Portal account status**
- Label: "Your Portal Account"
- Display cards (read-only):
  - Portal name
  - Portal user ID
  - Sync status: Synced / Not synced
  - Last synced at: timestamp
- Outline button: "Disconnect"

**Empty state (before Step 1):**
- Icon: Locker closed
- Headline: "Not connected yet"
- Body: "Link your CUIMS portal to sync attendance and marks automatically."
- Primary button: "Connect CUIMS" → starts Step 1

### 4.7 Share Page (`/s/[slug]`)
- Already exists. Re-theme to Campus Gear colors.
- `.share-layout`, `.share-header`, `.share-badge`, `.share-title`, `.share-meta`, `.share-content`, `.renderer-card` use `--bg`, `--card`, `--text`, `--muted`, `--accent`, `--border`
- Keep dynamic route and `generateStaticParams`

### 4.8 Not Found (404) (`not-found.tsx`)
- Centered: "Page not found" + link home

---

## 5. APP PAGES (Expo / React Native, `apps/app`)

### 5.1 Theme System (`design-system.tsx`)
- Update `COLORS.dark` and `COLORS.light` to Campus Gear tokens (Section 2.1)
- Keep `useTheme()` hook (dark/light from `useColorScheme()`)
- Keep `CampusGearScreen`, `CampusGearCard`, `CampusGearText`, `CampusGearButton`, `CampusGearInput`, `EmptyState`, `LoadingState`, `ModuleTile`
- Add theme toggle support (manual override + system)

### 5.2 Hub / Home (`(tabs)/index.tsx`)
- Header: "Campus Gear" + sign in/out affordance + theme toggle
- Subhead: "Your college companion"
- Horizontal scroll of 15 `ModuleTile`s with same IDs/titles/subtitles:
  1. pyq-oracle — PYQ Oracle — Past exam papers
  2. vivabot — VivaBot — Oral exam simulator
  3. streak — Streak — Daily XP quests
  4. toasttech — ToastTech — Speaking coach
  5. gapmap — GapMap — Topic weakness map
  6. shellquest — ShellQuest — Git + terminal quests
  7. opportunity-radar — Opportunity Radar — Hackathons & internships
  8. studentpass — StudentPass — Student discounts & packs
  9. first-resume — FirstResume — ATS-safe resume builder
  10. gigstart — GigStart — First ₹ in college
  11. buildsprint — BuildSprint — 30-day project challenge
  12. campusmap — CampusMap — 3D campus navigation
  13. campus-guessr — Campus Guessr — GeoGuessr for your college
  14. campuscal — CampusCal — College event calendar
  15. portal-feeder — Portal Feeder — CUIMS manual sync
- Module tiles use `--card` bg, `--border` border, `--radius-md`
- Sign in/out text: `${user.portal_user_id} · Sign out` or "Connect CUIMS"
- Tapping "Connect CUIMS" navigates to the portal-connect screen (unified sign-in)

### 5.3 Account (`account.tsx`)
- Signed-out state: "Connect your college portal" card with:
  - CUIMS User ID (placeholder "e.g. 21CS001")
  - Password (type password)
  - Checkbox: "Stay signed in"
  - Primary button: "Connect" (`--accent`)
  - Error message below
- Signed-in view: `${user.portal_user_id}`, sync status card, "Disconnect" button (outline variant), "Theme mode" toggle
- Router.back() after success
- Theme-aware colors
- **No separate email/password Campus Gear sign-up. No separate Campus Gear login.** All auth flows through CUIMS portal connect.

### 5.4 Module Screens (15 files in `apps/app/app/modules/`)
Each screen re-themed to Campus Gear:
- `CampusGearScreen` wrapper with `--bg`
- `CampusGearCard` containers with `--card` bg, `--border` border
- `CampusGearButton` primary in `--accent`
- `CampusGearInput` with `--card` bg, `--border` border, `--text` color
- Keep existing functionality; only change colors/layout tokens
- Files: buildsprint, campus-guessr, campuscal, campusmap, first-resume, gapmap, gigstart, opportunity-radar, portal-feeder, pyq-oracle, shellquest, streak, studentpass, toasttech, vivabot + `_layout.tsx`

### 5.5 Portal Feeder (`portal-feeder.tsx`)
Already complete functionally. Re-theme UI to Campus Gear tokens. Keep all Phase H fields:
- Manual snapshot (portalUserId, snapshotType, fieldA, fieldB, note)
- Credential connect (connectUserId, password, stayLoggedIn)
- Paste import (pasteText, pasteType)
- CAPTCHA auto-sync (captchaImage, captchaNonce, captchaAnswer, syncingCaptcha)
- Image preview for CAPTCHA PNG (base64 → `Image` component)
- Handlers: save, handleConnect, handleDisconnect, handleAttemptSync, handleImport, handleFetchCaptcha, handleSyncCaptcha, loadStatus
- Auth gate: LoadingState → EmptyState → main UI

---

## 6. SHARED COMPONENT SPECIFICATIONS

### 6.1 CampusGearCard
- Web: `<div class="card">` with `--card` bg, `--border` border, `--radius-md` (or `--radius-lg` for large), soft shadow
- Mobile: `<View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, borderWidth: 1, borderRadius: RADIUS.md }]}>`
- Padding: `space-md` (16px) default, `space-lg` (24px) for large cards

### 6.2 CampusGearButton
- **Primary:** `--accent` bg, white text, `--radius-md`, full width on mobile, auto-width on desktop, active opacity 0.8
- **Outline:** transparent bg, `--border` border, `--accent` text, `--accent` border on hover/focus
- **Ghost:** transparent bg, `--muted` text, `--accent-bg` bg on hover/focus
- Disabled: opacity 0.5, `--muted` text
- Loading: spinner + text "Syncing…" / "Connecting…"

### 6.3 CampusGearInput
- Web: `<input>` with `--card` bg, `--border` border, `--text` color, `--radius-sm`, padding 10px 12px, focus ring `--accent`
- Mobile: `<TextInput>` with `--card` bg, `--border` border, `--text` color, placeholder `--muted`, min height 44px
- Secure text entry support for password fields

### 6.4 ModuleTile
- Web: card with number badge (top-left corner, small circle `--accent-bg` bg, `--accent` text), title (bold), subtitle (muted)
- Mobile: same, touchable, activeOpacity 0.85
- On press: navigate to module screen or deep link

### 6.5 EmptyState
- Icon (locker closed / backpack), headline, muted subhead, optional primary button

### 6.6 LoadingState
- Spinner + muted text ("Loading…", "Syncing…", "Connecting…")

### 6.7 Theme Toggle
- Web: button with sun/moon icon, aria-label "Toggle dark mode"
- Mobile: TouchableOpacity with sun/moon icon text
- Persists to localStorage (web) / AsyncStorage (mobile)

---

## 7. API CONTRACT (Website Client — `apps/site/lib/api.ts`)

Expand the current `apiRequest` into typed functions matching `apps/app/lib/api.ts`:

**Base:**
- `apiBase` from `process.env.NEXT_PUBLIC_API_BASE` or `"http://localhost:8080"`
- `apiRequest(path, options?)` — base fetch with `Content-Type: application/json` headers
- Token handling: store in `localStorage` under `campusgear_token` (simple, matches app's AsyncStorage pattern)
- Error class: `ApiError(status: number, message: string)`

**Auth:** (unified — portal connect IS sign-in, no separate email/password Campus Gear account)
- `portalConnect({ portal_user_id, password, stay_logged_in })` → `POST /portal/connect` → returns `{ access_token, refresh_token }`. This is the only sign-in Campus Gear has.
- `me(token)` → `GET /auth/me` → returns `User { id: string; portal_user_id: string }` — the connected CUIMS account. No email/name fields.
- `logout()` → clears localStorage / signs out of portal

**Portal:**
- `portalDisconnect(token)` → `POST /portal/disconnect`
- `portalStatus(token)` → `GET /portal/status`
- `portalCaptcha(token)` → `GET /portal/captcha` → returns base64 image + nonce
- `portalSyncCaptcha({ portal_user_id, password, captcha_answer, captcha_nonce })` → `POST /portal/sync-captcha`
- `portalSync(token)` → `POST /portal/sync`
- `portalAttemptSync(token)` → `POST /portal/attempt-sync`
- `portalImport({ type, data })` → `POST /portal/import`
- `getPortalSnapshot(token)` → `GET /portal/snapshot` → returns `{ account, snapshots }`

**Types:**
- `User = { id: string; portal_user_id: string }` — connected CUIMS account. No separate email/name Campus Gear profile.
- `PortalAccount = { portal_name: string; portal_user_id: string; sync_status: string; last_sync_at: string | null }`
- `PortalSnapshot = { id: string; type: string; field_a: string; field_b: string; note: string | null; created_at: string }`
- `CaptchaImage = { image: string (base64); nonce: string }`

---

## 8. COPY GUIDELINES (VOICE & TONE)

| Instead of… | Use… |
|---|---|
| Authenticate | Connect CUIMS |
| Register / Create user | Connect your college portal (no separate Campus Gear account) |
| Establish connection | Connect CUIMS |
| Fetch challenge | Get CAPTCHA image |
| Input bypass sequence | Type the code shown |
| Execute synchronization | Sync records |
| Credentials | CUIMS user ID + password |
| Portal synchronization status | Sync status |
| Last synchronized at | Last synced |
| Unauthorized | Connect your college portal to continue |
| Invalid nonce | That code didn't match. Try again. |

**Voice:** Helpful, plain-spoken, student-to-student. No sales hype. No "unlock your potential." No "revolutionary." Just "your stuff, organized."

**Capitalization:** Sentence case for headings. All-caps only for tiny labels: "STEP 1", "GEAR 01", "MY STUFF", "AROUND SCHOOL".

---

## 9. ACCESSIBILITY REQUIREMENTS

- Minimum 4:1 contrast for all text (WCAG AA)
- Focus visible outlines on all interactive elements (`--accent` ring)
- ARIA labels on icon-only buttons (theme toggle, refresh CAPTCHA)
- `alt` text on CAPTCHA image: "CAPTCHA challenge image"
- Touch targets ≥ 44px on mobile
- Form fields have associated `<label>` elements
- Error messages announced to screen readers (`aria-live="polite"`)
- Keyboard navigable on website (Tab order logical)
- Reduced motion respected (no forced animations)

---

## 10. RESPONSIVE BEHAVIOR (Website)

| Breakpoint | Behavior |
|---|---|
| < 640px | Dual-entry doors stack vertically; module grid 2-col; two-column journey stacks |
| 640–1024px | Module grid 3-col; doors side by side |
| > 1024px | Module grid 4-col; full desktop layout |

---

## 11. MOTION / ANIMATION

- **Keep it minimal but polished.** No page transitions, no hero animations, no parallax, no confetti.
- Button press: scale 0.98 (web) / activeOpacity (mobile)
- Button hover: slight lift (translateY -1px) + shadow deepen
- Module card hover: translateY -2px, border → `--accent`, shadow deepen — this is the "catchy" feel
- Step transitions in `/portal`: simple fade (opacity 0 → 1 over 200ms)
- Card entrance: fade-in + slight slide-up (10px) on page load, staggered 50ms between cards
- No spinning loaders longer than necessary; use skeleton or spinner only during API calls
- Respect `prefers-reduced-motion: reduce` — disable all motion when set

---

## 12. ASSET REQUIREMENTS

| Asset | Description | Format |
|---|---|---|
| Logo | Backpack or locker glyph + wordmark | SVG |
| Icon set | Line icons: backpack, locker, notebook, map pin, clock, checkmark, error, refresh | SVG |
| CAPTCHA image | Fetched from API at runtime (base64 PNG) | — |
| Texture | Subtle canvas/denim pattern (optional CSS noise) | SVG/CSS |

---

## 13. IMPLEMENTATION ORDER (Suggested)

1. **Website design system:** `globals.css` tokens, `layout.tsx` theme class, theme toggle logic
2. **Website components:** `CampusGearCard`, `CampusGearButton`, `CampusGearText`, `CampusGearInput`, `ModuleTile`, theme toggle
3. **Website pages:** Landing (`/`), `/portal-connect` (unified sign-in), `/portal` (status/disconnect), `/s/[slug]` (re-theme), 404
4. **Website API client:** Expand `apps/site/lib/api.ts` with typed auth + portal functions
5. **App design system:** Update `design-system.tsx` `COLORS` to Campus Gear
6. **App screens:** Hub, account, portal-feeder, 15 module screens — re-theme only
7. **Verification:** `tsc --noEmit` on both apps, visual check dark + light modes

---

## 14. OPEN QUESTIONS (to resolve before coding)

1. **Website token storage:** `localStorage` (simple, matches app) or HttpOnly cookie via Next.js server actions?
2. **Website scope:** Full landing + auth + portal, or minimal landing + portal only?
3. **Deep linking:** Should website CTAs open the Expo app via `campusgear://` links, or stay on the website?
4. **Specific landing sections:** Any to add or remove from the list above?

---

## 15. DELIVERABLES

When you respond with your design, provide:

1. **Visual spec** — color palette, typography, spacing, border radius, shadow values (already defined above; confirm or adjust)
2. **Page-by-page wireframe descriptions** — what goes where on each screen, copy drafts
3. **Component breakdown** — every component needed, props, variants, states (default/hover/focus/disabled/loading)
4. **API client spec** — TypeScript interfaces and function signatures for `apps/site/lib/api.ts`
5. **Copy deck** — all headlines, subheads, button labels, error messages, step labels
6. **Implementation notes** — file paths to touch, order of operations, anything non-obvious

**Remember: Design only. No code. Return your preferred design and I will implement it.**
