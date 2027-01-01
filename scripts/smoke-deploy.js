// node scripts/smoke-deploy.js <api-base> [site-base]
// Read-only by default. SMOKE_ENV and SMOKE_COMMIT pin the expected deployment.
// SMOKE_WRITES=1 creates persistent test records; use a disposable database only.
"use strict";

const { randomUUID } = require("node:crypto");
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
    redirect: "error",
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

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

async function api(path, { token, body, status = 200 } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  const method = body ? "POST" : "GET";
  const { res, json } = await request(API_BASE + path, { method, headers, body: JSON.stringify(body) });
  const route = path.startsWith("/share/") ? "/share/<slug>" : path;
  ensure([status].flat().includes(res.status), `${method} ${route} returned HTTP ${res.status}`);
  ensure(json && typeof json === "object", `${route} did not return JSON`);
  return json;
}

async function readiness() {
  const health = await api("/health");
  ensure(health.status === "ok" && health.service === "campusgear-api" && health.runtime === "fastapi",
    "Expected the Campus Gear FastAPI service");
  const { SMOKE_ENV, SMOKE_COMMIT } = process.env;
  ensure(!SMOKE_ENV || health.env === SMOKE_ENV, "Unexpected environment");
  ensure(!SMOKE_COMMIT || health.commit === SMOKE_COMMIT, "Missing or unexpected deployed commit");
  return "FastAPI runtime and requested deployment markers match";
}

async function contracts() {
  const { paths } = await api("/openapi.json");
  const required = {
    get: ["/auth/me", "/portal/status", "/pyq", "/pyq/{course_id}", "/share/{slug}"],
    post: ["/auth/register", "/auth/login", "/pyq/upload", "/pyq/batch-upload", "/pyq/ai-topic-summary", "/share"],
  };
  for (const [method, routes] of Object.entries(required)) {
    for (const route of routes) ensure(paths?.[route]?.[method], `Missing ${method} ${route}`);
  }
  for (const route of ["/auth/me", "/pyq", "/portal/status"]) await api(route, { status: 401 });
}

async function disposableChecks() {
  const { SMOKE_EMAIL, SMOKE_PASSWORD } = process.env;
  ensure(Boolean(SMOKE_EMAIL) === Boolean(SMOKE_PASSWORD), "Provide both test credentials or neither");
  const email = SMOKE_EMAIL || `smoke-${randomUUID()}@example.com`;
  const password = SMOKE_PASSWORD || randomUUID();
  let registered;
  if (!SMOKE_EMAIL) {
    registered = await api("/auth/register", {
      body: { email, password, name: "Deploy Smoke Test" }, status: [200, 201],
    });
    ensure(registered.user_id, "Missing registration ID");
  }
  const { access_token: token } = await api("/auth/login", { body: { email, password } });
  ensure(token, "Missing login token");
  const me = await api("/auth/me", { token });
  ensure(me.id && me.email === email.toLowerCase() && (!registered || me.id === registered.user_id),
    "Current user does not match login");
  const portal = await api("/portal/status", { token });
  ensure(portal.adapter === "CUIMS" && portal.automated === false, "Unexpected portal mode");
  pass("Authentication, current user and portal status");

  const title = "Synthetic Paper";
  const question = "Explain Dijkstra's algorithm.";
  const paper = await api("/pyq/upload", { token, body: {
    course_name: "Deployment Smoke", course_code: "SMOKE", year: 2026, exam_type: "final", title,
    questions: [{ question_text: question, marks: 8, topic_name: "Graphs" }],
  } });
  ensure(paper.course_id && paper.paper_id && paper.questions_added === 1, "Manual upload incomplete");
  const detail = await api(`/pyq/${encodeURIComponent(paper.course_id)}`, { token });
  ensure(detail.papers.some(p => p.id === paper.paper_id && p.title === title) &&
    detail.questions.some(q => q.question_text === question && q.marks === 8), "Paper not persisted");
  pass("Manual paper and course detail");

  const { slug } = await api("/share", { token, status: [200, 201], body: {
    share_type: "mock_paper", owner_id: me.id, ref_id: paper.paper_id, expires_in_minutes: 5,
  } });
  ensure(slug, "Missing share slug");
  const shared = await api(`/share/${encodeURIComponent(slug)}`);
  ensure(shared.slug === slug && shared.share_type === "mock_paper" && shared.payload?.paper_id === paper.paper_id &&
    shared.payload.title === title && shared.payload.questions.some(q => q.question_text === question),
    "Shared paper content does not match the upload");
  pass("Authenticated publication and public paper content");

  const encode = text => Buffer.from(text).toString("base64");
  const batch = await api("/pyq/batch-upload", { token, body: {
    course_name: `Batch ${randomUUID()}`, year: 2026, exam_type: "final",
    syllabus_file_name: "topics.txt", syllabus_data_base64: encode("Graphs, Trees"),
    papers: [
      { file_name: "cover.txt", data_base64: encode("Section A. Answer all questions.") },
      { file_name: "paper.txt", data_base64: encode("Q1: Explain Dijkstra. (8 marks)") },
    ],
  } });
  ensure(batch.course_id && batch.papers_created === 1 && batch.questions_added === 1 &&
    batch.failures?.length === 1 && batch.failures[0].index === 0 && batch.failures[0].reason === "no_content",
    "Incorrect partial batch result");
  const saved = await api(`/pyq/${encodeURIComponent(batch.course_id)}`, { token });
  ensure(saved.papers.length === 1 && saved.questions.length === 1 && saved.questions[0].question_text.includes("Dijkstra"),
    "Incorrect partial batch persistence");
}

async function main() {
  if (await check("API /health", readiness)) {
    const compatible = await check("OpenAPI and protected routes", contracts);
    if (compatible && process.env.SMOKE_WRITES === "1") {
      await check("Disposable workflow including partial batch persistence", disposableChecks);
    }
  }
  if (SITE_BASE) {
    for (const path of ["/", "/modules/", "/s/", "/s/deployment-smoke"]) {
      await check(`Site ${path}`, async () => {
        const { res, text } = await request(SITE_BASE + path, { redirect: "follow" });
        ensure(res.status === 200 && /<html/i.test(text), `Expected HTML, got HTTP ${res.status}`);
        if (path.startsWith("/s/")) ensure(/share-layout|Loading shared item/.test(text), "Missing share shell");
      });
    }
  }
  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error("Smoke test crashed:", err && err.message ? err.message : err);
  process.exitCode = 1;
});
