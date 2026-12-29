# Free-Tier Verification Report — India Context (₹0 budget)

**Verified against official docs as of:** 28 Dec 2026  
**Workspace:** `c:\Users\aksha\OneDrive\Desktop\Idk\` → Campus Gear  
**Status:** draft for user decision — **not yet baked into PLAN.md**

---

## How to read this

Each service row has: **India availability**, **signup/card rules**, **exact free quota**, **overage/inactivity behavior**, **privacy/data-use**, **commercial limits**, **source + date**, and **verdict** (OK for ₹0 / card-required / blocked / pending).

**Rule carried into PLAN.md:** no service on the budget list may require a card to run. Oracle is the *only* service with card *verification* (no charge, temporary hold). If that's not possible for an Indian student, the fully card-free fallback path is Render + Turso + GitHub Actions.

---

## Service-by-service verification

### 1. Oracle Cloud Always Free — VM host (primary candidate)

| Fact | Detail |
|---|---|
| **India availability** | Available in all regions where commercial OCI service is available (India regions exist: Mumbai, Hyderabad). Home region must be picked at signup; first choice may be unavailable → pick adjacent. |
| **Card required?** | **YES — verification.** Credit/debit card that functions like a credit card. **No prepaid, virtual, single-use, or PIN-debit cards.** Temporary authorization hold (removed 3–5 days, no actual charge). Indian cards under RBI 3D Secure trigger an auth challenge. |
| **Free quota** | Ampere A1 (Arm): 1,500 OCPU-hours + 9,000 GB-hours/month = **2 OCPUs / 12 GB continuous**. Block Volume: **200 GB** combined boot+block, 5 backups. Object Storage: **20 GB**, 50,000 API req/mo. Outbound transfer: **10 TB/mo**. Email Delivery: 3,000 emails/mo. |
| **Overage / inactivity** | Idle compute (CPU<20%, net<20%, mem<20% for 7 days) **may be reclaimed**. Account idle 30 days → abandonment/suspension risk. No SLAs; community support only for Always Free. |
| **"Out of host capacity"** | Possible in home region; try a different availability domain or wait. |
| **Source** | docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm ; www.oracle.com/cloud/free/faq/ (fetched 28 Dec 2026) |
| **Verdict** | **OK for ₹0 BUT requires card verification.** If the student's Indian card works (Visa/Mastercard debit functioning as credit), this is the best host. If not → fully card-free fallback below. |

### 2. Turso (libSQL) — cloud DB

| Fact | Detail |
|---|---|
| **India availability** | Yes. Locations include **aws-ap-south-1 (AWS AP South / Mumbai)** — nearest India region. Also ap-northeast-1 (Tokyo), eu-west-1 (Ireland), us-east-1/2, us-west-2. |
| **Card required?** | **NO.** "Start for free, no credit card required." |
| **Free quota** | 100 databases, **5 GB storage**, 500M rows read/mo, 10M rows written/mo, **3 GB syncs/mo**, PITR 1 day. |
| **Overage / inactivity** | Extra storage/reads/writes/syncs billed automatically once overages enabled (can disable overages to hard-block). Idle databases cost only storage. |
| **Ownership/terms** | Turso is now part of Supabase; governed by **Supabase Terms of Service**. |
| **Windows/Rust** | `libsql` crate with `remote` feature needs **no C compiler**; new `turso` crate is Rust-native local+sync — good for Windows GNU toolchain. |
| **Source** | turso.tech/pricing ; docs.turso.tech/cli/db/locations.md ; docs.turso.tech/sdk/rust/quickstart.md (fetched 28 Dec 2026) |
| **Verdict** | **OK for ₹0, card-free, India region (Mumbai) available.** Recommended DB. |

### 3. Cloudflare R2 — object storage

| Fact | Detail |
|---|---|
| **India availability** | Global S3-compatible; works from India. |
| **Card required?** | **UNVERIFIED.** R2 free tier (10 GB) may not need a card, but Cloudflare billing pages describe adding payment methods for paid services; no explicit "R2 free needs no card" statement captured. Flag pending. |
| **Free quota** | **10 GB-month Standard storage**, 1M Class A ops/mo, 10M Class B ops/mo, **free egress**. |
| **Payment methods (Cloudflare)** | Visa, Mastercard, Amex, Discover, UnionPay, PayPal, Apple Pay, Google Pay, Link. India cards need 3D Secure (RBI) auth challenge. |
| **Source** | developers.cloudflare.com/billing/get-started/update-billing-info/ (fetched 28 Dec 2026); R2 free quota from batch-1. |
| **Verdict** | **Likely OK for ₹0 but card-at-checkout rule unconfirmed.** If blocked → fallback: Oracle Object Storage 20 GB (already on VM) or Supabase Storage 1 GB or MinIO on the VM. |

### 4. Cloudflare Pages + Workers — site + edge functions

| Fact | Detail |
|---|---|
| **India availability** | Global edge; works from India. |
| **Card required?** | **NO for free tier.** |
| **Pages free** | Unlimited static requests, 500 builds/month, 20-min build timeout, 25 MiB max asset. Static Next.js export supported. |
| **Workers free** | 100k req/day, **10 ms CPU/request**, 5 cron triggers/account, 15-min cron wall time. Pages Functions count against Workers CPU quota. |
| **Next.js on Workers** | Cloudflare recommends **vinext** (beta) for Next.js on Workers (App Router, RSC, SSR, ISR, middleware). OpenNext adapter also documented. Static export (`output: "export"`) works on Pages without Workers CPU limit. |
| **Share pages** | `/s/[slug]` needs dynamic rendering → either static pre-render + client-side fetch, Vercel Hobby, or vinext on Workers (10 ms CPU cap may be tight for SSR). |
| **Source** | developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/ ; developers.cloudflare.com/pages/framework-guides/nextjs/ (fetched 28 Dec 2026). |
| **Verdict** | **OK for ₹0, card-free.** For the site: prefer **static export + client-side fetch** for share pages (avoids Workers CPU cap), with Vercel Hobby as fallback if Pages proves limiting. |

### 5. Vercel Hobby — site fallback

| Fact | Detail |
|---|---|
| **India availability** | Global; works from India. |
| **Card required?** | **NO.** Hobby is $0, no card. |
| **Free quota** | 100 GB/month fast data transfer, 1M CDN requests/mo, 1M function invocations/mo, 4 hours active CPU/mo, 360 GB-hrs provisioned memory/mo, 10 GB deployment storage, 200 CPU min CI/mo, unlimited deployments. |
| **Fair use** | Never fair use: proxies/VPNs, media hot-linking, scrapers, crypto mining, load testing. (Our scrapers run on the API worker, not Vercel — OK.) |
| **Source** | vercel.com/pricing ; vercel.com/docs/limits/fair-use-policy (fetched 28 Dec 2026). |
| **Verdict** | **OK for ₹0, card-free, generous bandwidth.** Best fallback for `apps/site` if Cloudflare Pages/vinext proves problematic. |

### 6. GitHub Actions — CI + scheduled scrapers/cron

| Fact | Detail |
|---|---|
| **India availability** | Global; works from India. |
| **Card required?** | **NO within free limits.** |
| **Free quota** | GitHub Free: **$12/month compute** for private repos; standard runners in **public repos are free**; 20 concurrent standard jobs; max 6-hour job run; 500 queued runs/10s; matrix 256 jobs/run; GITHUB_TOKEN 1,000 req/hr/repo. Artifact storage 500 MB, cache 10 GB per repo. |
| **Scheduled jobs** | `schedule:` cron triggers supported (good for worker/scraper replacement if Render free can't run cron). |
| **Source** | docs.github.com/en/actions/limits ; docs.github.com/en/billing/concepts/product-billing/github-actions (fetched 28 Dec 2026). |
| **Verdict** | **OK for ₹0, card-free.** Use for CI + scheduled scrapers/reminders as the card-free cron backbone. |

### 7. Gemini API — primary LLM

| Fact | Detail |
|---|---|
| **India availability** | Yes. |
| **Card required?** | **NO for free tier** (API key from AI Studio, no billing). Some projects need **verification** (meaning not fully captured for India — flag pending). |
| **Free quota** | Usage tier = Free. Rate limits vary per model (RPM/TPM/RPD). Examples captured: Gemini Transcribe 1 free = 30 RPM / 100K TPM / 300 RPD; Gemini Live 1 free = 5 RPM / 65K TPM; Gemini Decision 1/2 free = 200 RPM / 50K TPM / 10K RPD. **Standard text/vision flash model free rates NOT fully captured** (page truncated) — must check `aistudio.google.com/rate-limit` after creating a key. RPD resets midnight Pacific time. Spend-based limits: Free = N/A. |
| **Data use / privacy** | Most free-tier models: **"Used to improve our products: Yes"** (from batch-1). **Do NOT send portal credentials or sensitive results to Gemini.** Disclose clearly; obtain consent. Relevant under India DPDP Act 2023. |
| **Usage tiers** | Free → Tier 1 ($5 prepay) → Tier 2 ($100) → Tier 3 ($1,000). Free tier needs active project or free trial; some projects need verification. |
| **Source** | ai.google.dev/gemini-api/docs/rate-limits (fetched 28 Dec 2026); batch-1 for data-use terms. |
| **Verdict** | **OK for ₹0, no card, India-available.** Must verify exact flash text/vision RPM/TPM/RPD at signup; implement local `ocrs` pre-pass + queue/cache to stay within caps. |

### 8. Groq — LLM / Whisper fallback

| Fact | Detail |
|---|---|
| **India availability** | **UNVERIFIED.** |
| **Card required?** | **UNVERIFIED.** |
| **Free quota** | **Rate limits NOT captured.** console.groq.com/docs/rate-limits blocked by CSP (ERR_BLOCKED_BY_CSP); groq.com/pricing is marketing only. Partial table seen: TTS/guard/whisper models only (whisper-large-v3: 10 RPM / 100 RPD / 1.8K TPD / 7.2K ASD). Chat model exact free RPM/RPD/TPM/TPD **not captured**. |
| **Source** | console.groq.com/docs/rate-limits (CSP-blocked, partial via r.jina.ai) ; groq.com/pricing (marketing only) — fetched 28 Dec 2026. |
| **Verdict** | **PENDING.** Do not rely on Groq for core free-tier math until chat-model limits are confirmed. Fallback role only (device STT / local ocrs are the true free fallback). |

### 9. Expo + EAS — mobile app

| Fact | Detail |
|---|---|
| **India availability** | Yes. |
| **Card required?** | **NO for free plan.** |
| **Free quota** | 15 Android + 15 iOS builds/month (low-priority queue), 60 min CI/CD workflows/mo, 1K MAUs Expo Update, 100 GiB edge bandwidth, 20 GiB storage, 25 projects, unlimited members, 5 concurrency (1 macOS). |
| **Native modules** | **Expo Go is a limited playground.** Custom native modules (e.g. `expo-speech-recognition`) require a **development build (`expo-dev-client`)**. Local Android builds need Android Studio (not installed); EAS cloud builds need Expo account. iOS physical device testing needs $99/yr Apple Developer. |
| **Push** | Expo Push is free (FCM/APNs). |
| **Source** | expo.dev/pricing ; docs.expo.dev (fetched 28 Dec 2026). |
| **Verdict** | **OK for ₹0, card-free.** Dev: Expo Go for most features; EAS cloud builds for APKs (15/mo free). iOS: Expo Go for personal testing; App Store needs $99/yr (defer). |

### 10. OSM Overpass / Nominatim / MapLibre — maps

| Fact | Detail |
|---|---|
| **India availability** | Global data; India included. |
| **Card required?** | **NO.** |
| **OSMF tile policy (`tile.openstreetmap.org`)** | Attribution required; valid User-Agent identifying app; Referer header for web; cache ≥7 days; HTTP/2+ recommended; **no bulk downloading/scraping, no offline use**; best-effort, no SLA, may block without notice. |
| **Nominatim policy** | Max **1 req/sec**, no auto-complete, no systematic/grid queries, no scraping details, no reselling geocoding results, attribution required. Access may be withdrawn without notice. |
| **MapTiler Free** | $0, no card, 5k sessions/mo, 1k search sessions/mo, 2k 3D sessions/mo, 100k API req/mo, 5 GB storage, MapTiler logo on map, personal/non-commercial use; pauses at quota. |
| **Overpass** | No official public SLA; use respectfully, consider self-hosted or paid mirror for production. |
| **India/CU campus coverage** | **UNVERIFIED** — need to check OSM building coverage for Chandigarh University campus specifically. |
| **Source** | operations.osmfoundation.org/policies/tiles/ ; operations.osmfoundation.org/policies/nominatim/ ; maptiler.com/cloud/pricing/ (fetched 28 Dec 2026). |
| **Verdict** | **OK for ₹0, card-free, but restrictive.** Use MapLibre + OSM tiles with attribution + caching; avoid bulk download/offline use. Verify CU campus OSM coverage before promising 3D campus map. Free vector/satellite alternatives (OpenFreeMap/Protomaps) not yet checked. |

---

## Services still pending / needs-recheck

| Service | What's missing |
|---|---|
| **Groq** | Exact free chat-model RPM/RPD/TPM/TPD; India availability; card rule. CSP blocks docs page. Try community.groq.com or a search-engine cache. |
| **Cloudflare R2** | Does adding the free R2 tier require a card at checkout? Conflicting signals; confirm via signup flow or community. |
| **Gemini** | Standard text/vision (flash) free per-model RPM/TPM/RPD; what "some projects need verification" means for India. Check `aistudio.google.com/rate-limit` after key creation. |
| **Oracle** | Whether a specific Indian debit card (Visa/Mastercard functioning as credit) will pass verification; Mumbai/Hyderabad Always Free "out of host capacity" frequency. Can only confirm at signup. |
| **OSM Overpass** | CU campus building footprint coverage in Chandigarh. |
| **Free vector/satellite tiles** | OpenFreeMap, Protomaps, Stadia — card/attribution/commercial terms. |
| **Email/OAuth free tiers in India** | Brevo/Resend/GitHub OAuth for verification emails + social login. |
| **Monitoring/keep-alive** | cron-job.org / UptimeRobot free tiers. |
| **DPDP Act 2023** | Obligations for storing portal credentials + sending data to Gemini Free tier (data-use = Yes). Needs a privacy note + consent screen (already in PLAN §9). |

---

## Recommended stack (verified, card-free where possible)

| Layer | Choice | Card needed? | India OK? |
|---|---|---|---|
| Primary host | **Oracle Always Free VM** (2 vCPU / 12 GB) | YES (verification only) | Yes (Mumbai/Hyderabad) |
| Fallback host | **Render free web service** (ephemeral) + **GitHub Actions cron** | NO | Yes (Singapore nearest region) |
| Database | **Turso free** (Mumbai region available) | NO | Yes |
| Object storage | **Cloudflare R2** (10 GB) | UNVERIFIED (card?) | Yes |
| Storage fallback | Oracle Object Storage 20 GB (on VM) / Supabase 1 GB | NO / card? | Yes |
| Site | **Cloudflare Pages** static export + **Vercel Hobby** fallback | NO | Yes |
| CI + cron | **GitHub Actions** | NO | Yes |
| LLM primary | **Gemini free tier** | NO | Yes |
| LLM fallback | **Groq free tier** | UNVERIFIED | UNVERIFIED |
| OCR | Local `ocrs` (Rust) | NO | N/A (device-local) |
| Mobile | **Expo + EAS free** | NO | Yes |
| Push | Expo Push | NO | Yes |
| Maps | MapLibre + OSM (attribution, no bulk) / MapTiler free | NO | Yes |

---

## Decisions needed from user

1. **Hosting:** Oracle Always Free VM (card verification, best spec) vs fully card-free Render + GitHub Actions? Can the student pass Oracle card verification with their Indian card?
2. **Object storage:** Cloudflare R2 (card rule unconfirmed) vs Oracle Object Storage 20 GB (already on VM, no extra card) vs Supabase Storage 1 GB?
3. **Site host:** Cloudflare Pages static export + client-side fetch for share pages vs Vercel Hobby (simpler, 100 GB bandwidth)?
4. **iOS:** Android + web first; defer $99/yr Apple Developer until needed?
5. **Groq:** Wait to confirm chat-model free limits, or drop from budget and use device STT + local ocrs as the only free fallbacks?

Once these are resolved, I'll patch PLAN.md §3/§4/§11/§12/§13 and we can proceed to Phase 0 scaffolding.
