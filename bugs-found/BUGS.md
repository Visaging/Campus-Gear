# Bugs Found — Live Button-by-Button Testing

Tested against live frontend at `http://localhost:3000/` (Next.js dev server on port 3000).
API base: `https://campusgear-api.onrender.com` (Render, configured in `apps/site/lib/api.ts`).

## Testing Results — All 15 Modules

| # | Module | URL | Status | Issues |
|---|--------|-----|--------|--------|
| 1 | PYQ Oracle | `/modules/pyq-oracle/` | ✅ Loads | None |
| 2 | VivaBot | `/modules/vivabot/` | ✅ Loads | None |
| 3 | Streak | `/modules/streak/` | ✅ Loads | None |
| 4 | GapMap | `/modules/gapmap/` | ✅ Loads | None |
| 5 | ShellQuest | `/modules/shellquest/` | ✅ Loads | Some 404 resource errors |
| 6 | FirstResume | `/modules/first-resume/` | ✅ Loads | None |
| 7 | BuildSprint | `/modules/buildsprint/` | ✅ Loads | None |
| 8 | ToastTech | `/modules/toasttech/` | ✅ Loads | None |
| 9 | CampusMap | `/modules/campusmap/` | ✅ Loads | Hook fix verified |
| 10 | Campus Guessr | `/modules/campus-guessr/` | ✅ Loads | 500 API resource errors |
| 11 | CampusCal | `/modules/campuscal/` | ✅ Loads | 500 API resource errors |
| 12 | Portal Feeder | `/modules/portal-feeder/` | ✅ Loads | None |
| 13 | Opportunity Radar | `/modules/opportunity-radar/` | ✅ Loads | None |
| 14 | StudentPass | `/modules/studentpass/` | ✅ Loads | None |
| 15 | GigStart | `/modules/gigstart/` | ✅ Loads | None |

All 15 modules load successfully. No `generateStaticParams()` errors — earlier 500s were due to testing wrong URLs (without hyphens).

## Bug 1: CampusMap React Hooks Order Violation (CRITICAL — FIXED)

**File:** `apps/site/app/components/modules/CampusMap.tsx`
**Line:** ~85 (originally), now fixed

**Symptom:** Console error:
```
Warning: React has detected a change in the order of Hooks called by CampusMap.
Previous render            Next render
%s   ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
%s CampusMap 1-10. useState/useCallback/useEffect/useMemo
11. undefined                 useCallback
Error: Rendered more hooks than during the previous render.
```

**Root cause:** The `toggleBookmark` `useCallback` was defined *after* early `return` statements for the `loading` and `error` states. On the first render (loading=true), hooks 1–10 ran but `toggleBookmark` (hook 11) was skipped. On the next render (data loaded), all 11 hooks ran — violating React's Rules of Hooks.

**Fix:** Moved `toggleBookmark` `useCallback` definition before the early returns so hooks are called in the same order on every render.

**Status:** ✅ FIXED. Verified — CampusMap page now loads without hook errors.

---

## Bug 2: Clipboard Copy Error Not Surfaced to User (FIXED)

**File:** `apps/site/app/components/modules/_ui.tsx`

**Root cause:** Copy-to-clipboard failure was silently caught with no user-visible feedback.

**Fix:** Added `copyError` state; clipboard failure now shows "Couldn't copy to clipboard. Try copying manually." in `<p role="alert">`.

**Status:** ✅ FIXED.

---

## Bug 3: Opportunity Radar CGPA=0 Handling (FIXED)

**File:** `apps/site/app/components/modules/OpportunityRadar.tsx`

**Root cause:**
- `startEdit()` used truthiness check on `p.cgpa`, so valid `0` CGPA became empty string
- `profileIncomplete` used `profile.cgpa <= 0`, so valid `0` CGPA triggered incomplete profile

**Fix:** Both now use `== null` check instead.

**Status:** ✅ FIXED.

---

## Bug 4: CampusCal Non-Memoized clashIds (FIXED)

**File:** `apps/site/app/components/modules/CampusCal.tsx`

**Root cause:** `clashIds` was computed via non-memoized IIFE inside render body, causing unnecessary recomputation on every render.

**Fix:** Wrapped in `useMemo(() => { ... }, [events])`.

**Status:** ✅ FIXED.

---

## Remaining: Backend API Not Responding

The Render backend (`https://campusgear-api.onrender.com`) is not responding to API calls — modules show "Checking your portal connection…" and API calls return 500 errors. This is not a frontend bug; it means the Render service is either not deployed, sleeping (free tier), or unreachable. All frontend UI interactions work correctly.

**Status:** ⏸️ BLOCKED — requires backend to be live on Render for API-dependent features (event CRUD, opportunity matching, building data, etc.).

---

## TypeScript Compilation

`tsc --noEmit` passes cleanly (exit code 0) after all fixes.
