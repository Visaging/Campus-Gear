// Post-deployment smoke test for the Phase C card-free stack.
//
// Usage:
//   node scripts/smoke-deploy.js https://<service>.onrender.com [https://<project>.pages.dev]
//   API_BASE=https://<service>.onrender.com SITE_BASE=https://<project>.pages.dev node scripts/smoke-deploy.js
//
// Checks:
//   1. GET  /health                         (Render service up; cold starts may take ~60s)
//   2. POST /auth/register + /auth/login    (writes to the remote database through the API)
//   3. GET  /auth/me                        (JWT signing/verifying works)
//   4. POST /share + GET /share/<slug>      (DB write + read roundtrip)
//   5. GET  <site>/s/ and <site>/s/<slug>   (Cloudflare Pages static shell + /s/* rewrite)
//
// Optional env:
//   SMOKE_EMAIL / SMOKE_PASSWORD  login as an existing account instead of creating
//                                 a throwaway smoke-<timestamp>@example.com user.
//   SMOKE_TIMEOUT_MS              per-request timeout (default 90000 for cold start)
//
// Never prints tokens or passwords. Exits non-zero if any check fails.
"use strict";

const API_BASE = normalizeBase(
  process.argv[2] || process.env.API_BASE || process.env.EXPO_PUBLIC_API_URL || ""
);
const SITE_BASE = normalizeBase(
  process.argv[3] || process.env.SITE_BASE || process.env.EXPO_PUBLIC_SITE_URL || ""
);
const TIMEOUT_MS = Number.parseInt(process.env.SMOKE_TIMEOUT_MS || "90000", 10) || 90000;

function normalizeBase(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

if (!API_BASE) {
  console.error("Usage: node scripts/smoke-deploy.js <api-base> [site-base]");
  console.error("   or: API_BASE=... SITE_BASE=... node scripts/smoke-deploy.js");
  process.exit(2);
}

let passed = 0;
let failed = 0;

function pass(name, detail) {
  passed += 1;
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}

function fail(name, detail) {
  failed += 1;
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function request(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON response (for example the static site HTML).
  }
  return { res, text, json };
}

async function check(name, fn) {
  try {
    const detail = await fn();
    pass(name, detail);
    return true;
  } catch (err) {
    fail(name, err && err.message ? err.message : String(err));
    return false;
  }
}

function expectStatus(r, expected, label) {
  if (!expected.includes(r.res.status)) {
    const body = r.text.replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`${label} returned HTTP ${r.res.status}: ${body}`);
  }
}

async function main() {
  console.log(`API:  ${API_BASE}`);
  console.log(`Site: ${SITE_BASE || "(skipped — pass a site URL to check Cloudflare Pages)"}`);
  console.log("");

  const healthy = await check("API /health", async () => {
    const r = await request(`${API_BASE}/health`);
    expectStatus(r, [200], "GET /health");
    if (!r.json || r.json.status !== "ok") {
      throw new Error(`unexpected body: ${r.text.slice(0, 120)}`);
    }
    return 'status "ok"';
  });

  if (!healthy) {
    console.error("\nAPI is not reachable; skipping dependent checks.");
    finish();
    return;
  }

  const email =
    process.env.SMOKE_EMAIL || `smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const password = process.env.SMOKE_PASSWORD || `Smoke-${Math.random().toString(36).slice(2, 12)}!`;
  const usingExisting = Boolean(process.env.SMOKE_EMAIL);

  let userId = null;

  if (!usingExisting) {
    const registered = await check("API register (DB write)", async () => {
      const r = await request(`${API_BASE}/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, name: "Deploy Smoke Test" }),
      });
      expectStatus(r, [200, 201], "POST /auth/register");
      if (!r.json || !r.json.user_id) throw new Error(`missing user_id: ${r.text.slice(0, 120)}`);
      userId = r.json.user_id;
      return `user_id ${userId.slice(0, 8)}…`;
    });
    if (!registered) {
      finish();
      return;
    }
  }

  let token = null;
  const loggedIn = await check("API login (JWT)", async () => {
    const r = await request(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    expectStatus(r, [200], "POST /auth/login");
    if (!r.json || !r.json.access_token) throw new Error("missing access_token");
    token = r.json.access_token;
    return "access_token issued";
  });

  if (loggedIn) {
    await check("API /auth/me", async () => {
      const r = await request(`${API_BASE}/auth/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expectStatus(r, [200], "GET /auth/me");
      if (!r.json || r.json.email !== email) throw new Error("email mismatch in /auth/me");
      if (!userId && r.json.id) userId = r.json.id;
      return `email ${email}`;
    });
  }

  let slug = null;
  if (userId) {
    const shared = await check("API share create (DB write)", async () => {
      const r = await request(`${API_BASE}/share`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          share_type: "mock_paper",
          ref_id: "deploy-smoke",
          owner_id: userId,
        }),
      });
      expectStatus(r, [200, 201], "POST /share");
      if (!r.json || !r.json.slug) throw new Error(`missing slug: ${r.text.slice(0, 120)}`);
      slug = r.json.slug;
      return `slug ${slug}`;
    });

    if (shared) {
      await check("API share read (DB read)", async () => {
        const r = await request(`${API_BASE}/share/${encodeURIComponent(slug)}`);
        expectStatus(r, [200], "GET /share/<slug>");
        if (!r.json || r.json.slug !== slug || r.json.share_type !== "mock_paper") {
          throw new Error(`unexpected share response: ${r.text.slice(0, 160)}`);
        }
        return `views ${r.json.views}`;
      });
    }
  } else {
    fail("API share roundtrip", "no user_id available (login with SMOKE_EMAIL failed?)");
  }

  if (SITE_BASE) {
    await check("Site /s/ shell", async () => {
      const r = await request(`${SITE_BASE}/s/`);
      expectStatus(r, [200], "GET /s/");
      if (!/share-layout|Loading shared item/.test(r.text)) {
        throw new Error("static share shell markup not found");
      }
      return "static /s/ shell served";
    });

    if (slug) {
      await check("Site /s/<slug> rewrite", async () => {
        const r = await request(`${SITE_BASE}/s/${encodeURIComponent(slug)}`);
        expectStatus(r, [200], "GET /s/<slug>");
        if (!/share-layout|Loading shared item/.test(r.text)) {
          throw new Error("rewrite did not return the static share shell");
        }
        return "_redirects rewrite returns the /s/ shell";
      });
    } else {
      fail("Site /s/<slug> rewrite", "no slug available");
    }
  }

  finish();
}

function finish() {
  console.log("");
  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error("Smoke test crashed:", err && err.message ? err.message : err);
  process.exitCode = 1;
});
