//! Phase I — Integration tests for the Project Idk API.
//!
//! Each test boots the real router (`api::build_app_with_limits`) against an
//! isolated temp SQLite database and drives it through HTTP using
//! `tower::ServiceExt::oneshot` — no sockets, no network, no env vars needed.

use axum::body::Body;
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};
use std::time::Duration;
use tower::ServiceExt;

use api::ratelimit::RateLimitConfig;

/// Test harness: owned router + temp database file (deleted on drop).
struct TestApp {
    app: Router,
    db_path: std::path::PathBuf,
}

impl Drop for TestApp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.db_path);
    }
}

async fn setup_with_limits(global: RateLimitConfig, auth: RateLimitConfig) -> TestApp {
    let db_path = std::env::temp_dir().join(format!("idk-test-{}.db", uuid::Uuid::new_v4()));
    let url = format!("file:{}", db_path.to_string_lossy().replace('\\', "/"));
    let db = api::db::connect_url(&url).await.expect("connect test db");
    let app = api::build_app_with_limits(db, global, auth);
    TestApp { app, db_path }
}

/// Standard harness: all other middleware on, rate limits off.
async fn setup() -> TestApp {
    setup_with_limits(RateLimitConfig::disabled(), RateLimitConfig::disabled()).await
}

/// Send a request and decode the JSON body (or `Value::Null` if not JSON).
async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value, HeaderMap) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let req = match body {
        Some(b) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.expect("request failed");
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("read response body");
    let json: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, json, headers)
}

async fn register(app: &Router, email: &str, password: &str, name: &str) -> (StatusCode, Value) {
    let (status, body, _) = send(
        app,
        Method::POST,
        "/auth/register",
        None,
        Some(json!({ "email": email, "password": password, "name": name })),
    )
    .await;
    (status, body)
}

/// Register + login, returning the access token.
async fn register_and_login(app: &Router, email: &str, password: &str) -> String {
    let (status, _) = register(app, email, password, "Test User").await;
    assert_eq!(status, StatusCode::OK, "register should succeed");
    let (status, body, _) = send(
        app,
        Method::POST,
        "/auth/login",
        None,
        Some(json!({ "email": email, "password": password })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "login should succeed");
    body["access_token"].as_str().expect("access_token").to_string()
}

// ── Health ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn health_returns_ok() {
    let t = setup().await;
    let (status, body, _) = send(&t.app, Method::GET, "/health", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn unknown_route_returns_json_404() {
    let t = setup().await;
    let (status, body, _) = send(&t.app, Method::GET, "/does-not-exist", None, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not found");
}

// ── Auth ────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn register_validation_rejects_bad_input() {
    let t = setup().await;

    // Password too short.
    let (status, body) = register(&t.app, "a@b.com", "12345", "Alice").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().contains("password"));

    // Email without '@'.
    let (status, body) = register(&t.app, "not-an-email", "123456", "Alice").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().contains("email"));

    // Missing name.
    let (status, body) = register(&t.app, "a@b.com", "123456", "  ").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().contains("name"));
}

#[tokio::test]
async fn auth_flow_register_duplicate_login_me() {
    let t = setup().await;

    // Register succeeds and returns the user id.
    let (status, body) = register(&t.app, "flow@example.com", "secret1", "Flow Tester").await;
    assert_eq!(status, StatusCode::OK);
    let user_id = body["user_id"].as_str().expect("user_id").to_string();

    // Duplicate email is a 409 JSON error, not a 500.
    let (status, body) = register(&t.app, "flow@example.com", "secret1", "Flow Tester").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["error"].as_str().unwrap().contains("already exists"));

    // Wrong password → 401 JSON error.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/auth/login",
        None,
        Some(json!({ "email": "flow@example.com", "password": "wrong-password" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["error"], "invalid email or password");

    // Unknown email → same 401 (no user enumeration).
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/auth/login",
        None,
        Some(json!({ "email": "ghost@example.com", "password": "whatever" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["error"], "invalid email or password");

    // Correct login → access + refresh tokens.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/auth/login",
        None,
        Some(json!({ "email": "flow@example.com", "password": "secret1" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let token = body["access_token"].as_str().expect("access_token").to_string();
    assert!(body["refresh_token"].as_str().unwrap().len() == 64);

    // /auth/me with token → user profile.
    let (status, body, _) = send(&t.app, Method::GET, "/auth/me", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], user_id);
    assert_eq!(body["email"], "flow@example.com");
    assert_eq!(body["name"], "Flow Tester");

    // /auth/me without token → 401 JSON error.
    let (status, body, _) = send(&t.app, Method::GET, "/auth/me", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(body["error"].as_str().unwrap().contains("Authorization"));

    // /auth/me with garbage token → 401 JSON error.
    let (status, body, _) =
        send(&t.app, Method::GET, "/auth/me", Some("not.a.jwt"), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(body["error"].as_str().is_some());
}

// ── Share ───────────────────────────────────────────────────────────────────

#[tokio::test]
async fn share_create_and_fetch_increments_views() {
    let t = setup().await;

    // Register an owner (share_links.owner_id has an FK to users).
    let (status, body) = register(&t.app, "owner@example.com", "secret1", "Owner").await;
    assert_eq!(status, StatusCode::OK);
    let owner_id = body["user_id"].as_str().unwrap().to_string();

    // Every share type accepted by the site is accepted by the API,
    // including `portal_card` (added in Phase I).
    for share_type in ["mock_paper", "gap_report", "portal_card"] {
        let (status, body, _) = send(
            &t.app,
            Method::POST,
            "/share",
            None,
            Some(json!({
                "share_type": share_type,
                "ref_id": "ref-123",
                "owner_id": owner_id,
            })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "share_type {share_type} should be accepted");
        let slug = body["slug"].as_str().expect("slug").to_string();
        assert_eq!(body["url"], format!("/s/{slug}"));
    }

    // Unknown share_type → 400 JSON error listing valid types.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/share",
        None,
        Some(json!({
            "share_type": "bogus_type",
            "ref_id": "ref-123",
            "owner_id": owner_id,
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().contains("portal_card"));

    // Create one share and fetch it twice: views increment each fetch.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/share",
        None,
        Some(json!({
            "share_type": "streak_card",
            "ref_id": "ref-abc",
            "owner_id": owner_id,
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let slug = body["slug"].as_str().unwrap().to_string();

    let (status, first, _) =
        send(&t.app, Method::GET, &format!("/share/{slug}"), None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["slug"], slug);
    assert_eq!(first["share_type"], "streak_card");
    assert_eq!(first["ref_id"], "ref-abc");
    assert_eq!(first["owner_id"], owner_id);
    let views_first = first["views"].as_u64().expect("views");

    let (status, second, _) =
        send(&t.app, Method::GET, &format!("/share/{slug}"), None, None).await;
    assert_eq!(status, StatusCode::OK);
    let views_second = second["views"].as_u64().expect("views");
    assert_eq!(views_second, views_first + 1, "GET /share/{{slug}} must increment views");

    // Missing slug → 404 JSON error.
    let (status, body, _) = send(&t.app, Method::GET, "/share/nope1234", None, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body["error"].as_str().is_some());
}

// ── Portal adapter (Phase H flow, guarded by Phase I auth/tests) ────────────

#[tokio::test]
async fn portal_endpoints_require_auth() {
    let t = setup().await;

    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/portal/connect",
        None,
        Some(json!({ "portal_user_id": "23BCE1234", "password": "hunter22" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(body["error"].as_str().is_some());

    let (status, body, _) = send(&t.app, Method::GET, "/portal/snapshot", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(body["error"].as_str().is_some());

    let (status, body, _) = send(&t.app, Method::GET, "/portal/status", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(body["error"].as_str().is_some());
}

#[tokio::test]
async fn portal_full_manual_flow() {
    let t = setup().await;
    let token = register_and_login(&t.app, "portal@example.com", "secret1").await;

    // Adapter status: CUIMS, not automated (CAPTCHA blocked).
    let (status, body, _) = send(&t.app, Method::GET, "/portal/status", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["adapter"], "CUIMS");
    assert_eq!(body["automated"], false);

    // Snapshot before connecting: no account yet, no snapshots.
    let (status, body, _) =
        send(&t.app, Method::GET, "/portal/snapshot", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["account"].is_null());
    assert_eq!(body["snapshots"].as_array().unwrap().len(), 0);

    // Connect stores encrypted credentials (password never echoed).
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/portal/connect",
        Some(&token),
        Some(json!({ "portal_user_id": "23BCE1234", "password": "hunter22" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["synced"], true);
    assert!(body["portal_account_id"].as_str().is_some());
    assert!(body.get("password").is_none());

    // Attempt automated sync → always CAPTCHA-blocked in the MVP.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/portal/attempt-sync",
        Some(&token),
        Some(json!({ "portal_name": "CUIMS" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["automated"], false);
    assert_eq!(body["sync_status"], "captcha_required");

    // Manual paste import parses lines into records.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/portal/import",
        Some(&token),
        Some(json!({
            "snapshot_type": "attendance",
            "raw_text": "Data Structures\t86\nOperating Systems | 91\n\nComputer Networks, 78",
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["parsed_count"], 3);
    assert_eq!(body["preview"]["records"].as_array().unwrap().len(), 3);
    assert!(body["snapshot_id"].as_str().is_some());

    // Empty paste → 400 JSON error.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/portal/import",
        Some(&token),
        Some(json!({ "snapshot_type": "attendance", "raw_text": "   " })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().contains("raw_text"));

    // Snapshot now shows the account + the imported snapshot.
    let (status, body, _) =
        send(&t.app, Method::GET, "/portal/snapshot", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["portal_name"], "CUIMS");
    assert_eq!(body["account"]["portal_user_id"], "23BCE1234");
    assert_eq!(body["account"]["sync_status"], "captcha_required");
    assert!(body["account"]["last_sync_at"].as_str().is_some());
    let snapshots = body["snapshots"].as_array().unwrap();
    assert_eq!(snapshots.len(), 1);
    assert_eq!(snapshots[0]["snapshot_type"], "attendance");

    // Disconnect clears credentials but keeps the account + snapshots.
    let (status, body, _) =
        send(&t.app, Method::POST, "/portal/disconnect", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cleared"], true);

    let (status, body, _) =
        send(&t.app, Method::GET, "/portal/snapshot", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["sync_status"], "idle");
    assert_eq!(body["snapshots"].as_array().unwrap().len(), 1);
}

// ── Phase I middleware: CORS, body limit, rate limiting ─────────────────────

#[tokio::test]
async fn cors_header_present_on_responses() {
    let t = setup().await;
    let req = Request::builder()
        .method(Method::GET)
        .uri("/health")
        .header(header::ORIGIN, "http://localhost:3000")
        .body(Body::empty())
        .unwrap();
    let resp = t.app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok()),
        Some("http://localhost:3000"),
        "CORS allow-origin header should match the explicit allow-list entry",
    );
}

#[tokio::test]
async fn oversized_body_is_rejected() {
    let t = setup().await;
    // Body limit is 1 MiB — send ~1.5 MiB.
    let big = "x".repeat(1_500_000);
    let req = Request::builder()
        .method(Method::POST)
        .uri("/share")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(format!(
            "{{\"share_type\":\"{}\",\"ref_id\":\"r\",\"owner_id\":\"o\"}}",
            big
        )))
        .unwrap();
    let resp = t.app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn rate_limit_returns_429_json() {
    // Global 100/min (irrelevant here), auth endpoints 2/min.
    let t = setup_with_limits(
        RateLimitConfig::new(100, Duration::from_secs(60)),
        RateLimitConfig::new(2, Duration::from_secs(60)),
    )
    .await;

    let login_body = json!({ "email": "ratelimit@example.com", "password": "wrong!" });

    // First two credential requests are allowed through (401 from the handler).
    for _ in 0..2 {
        let (status, _, _) = send(
            &t.app,
            Method::POST,
            "/auth/login",
            None,
            Some(login_body.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    // Third is rejected by the limiter with a JSON 429 + Retry-After.
    let (status, body, headers) = send(
        &t.app,
        Method::POST,
        "/auth/login",
        None,
        Some(login_body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(body["error"].as_str().unwrap().contains("too many requests"));
    assert!(headers.get(header::RETRY_AFTER).is_some());

    // Non-auth routes are unaffected by the auth limiter.
    let (status, _, _) = send(&t.app, Method::GET, "/health", None, None).await;
    assert_eq!(status, StatusCode::OK);
}

// ── Phase D3 uploads ────────────────────────────────────────────────────────

#[tokio::test]
async fn uploads_queue_and_fetch_flow() {
    let t = setup().await;
    let token = register_and_login(&t.app, "uploader@example.com", "secret123").await;

    // Unauthenticated requests are rejected.
    let (status, _, _) = send(
        &t.app,
        Method::POST,
        "/uploads",
        None,
        Some(json!({
            "upload_type": "pyq_paper",
            "course_name": "DBMS",
            "file_url": "https://cdn.example.com/paper.jpg"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Validator rejects malformed URLs.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/uploads",
        Some(&token),
        Some(json!({
            "upload_type": "pyq_paper",
            "course_name": "DBMS",
            "file_url": "not-a-url"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body["error"].as_str().unwrap_or("").contains("file_url"),
        "expected file_url validation error, got: {body}"
    );

    // Unknown upload_type lists the accepted values.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/uploads",
        Some(&token),
        Some(json!({
            "upload_type": "notes",
            "course_name": "DBMS",
            "file_url": "https://cdn.example.com/paper.jpg"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let msg = body["error"].as_str().unwrap_or("");
    assert!(msg.contains("upload_type"), "unexpected error: {msg}");
    assert!(msg.contains("pyq_paper"), "unexpected error: {msg}");

    // Empty course_name is rejected by the validator.
    let (status, body, _) = send(
        &t.app,
        Method::POST,
        "/uploads",
        Some(&token),
        Some(json!({
            "upload_type": "syllabus",
            "course_name": "",
            "file_url": "https://cdn.example.com/syllabus.pdf"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body["error"].as_str().unwrap_or("").contains("course_name"),
        "expected course_name validation error, got: {body}"
    );

    // Queue two uploads for the worker OCR pipeline.
    let (status, first, _) = send(
        &t.app,
        Method::POST,
        "/uploads",
        Some(&token),
        Some(json!({
            "upload_type": "pyq_paper",
            "course_name": "DBMS",
            "file_url": "https://cdn.example.com/paper.jpg"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["status"], "pending");
    let first_id = first["id"].as_str().expect("upload id").to_string();

    let (status, second, _) = send(
        &t.app,
        Method::POST,
        "/uploads",
        Some(&token),
        Some(json!({
            "upload_type": "syllabus",
            "course_name": "Operating Systems",
            "title": "End Sem 2025",
            "year": 2025,
            "file_name": "os-syllabus.pdf",
            "file_url": "https://cdn.example.com/os-syllabus.pdf"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(second["status"], "pending");
    let second_id = second["id"].as_str().expect("upload id").to_string();

    // List returns the caller's uploads, newest first.
    let (status, body, _) = send(&t.app, Method::GET, "/uploads", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    let uploads = body["uploads"].as_array().expect("uploads array");
    assert_eq!(uploads.len(), 2);
    assert_eq!(uploads[0]["id"].as_str(), Some(second_id.as_str()));
    assert_eq!(uploads[0]["title"], "End Sem 2025");
    assert_eq!(uploads[0]["year"], 2025);
    assert_eq!(uploads[0]["status"], "pending");
    assert_eq!(uploads[0]["ocr_text"], "");

    // Status filter works; bogus statuses are rejected.
    let (status, body, _) = send(
        &t.app,
        Method::GET,
        "/uploads?status=pending",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["uploads"].as_array().map(|a| a.len()), Some(2));

    let (status, body, _) = send(
        &t.app,
        Method::GET,
        "/uploads?status=bogus",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap_or("").contains("unknown status"));

    // Detail returns the stored metadata.
    let (status, body, _) = send(
        &t.app,
        Method::GET,
        &format!("/uploads/{first_id}"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["upload_type"], "pyq_paper");
    assert_eq!(body["course_name"], "DBMS");
    assert_eq!(body["file_url"], "https://cdn.example.com/paper.jpg");
    assert_eq!(body["status"], "pending");

    let (status, _, _) = send(
        &t.app,
        Method::GET,
        "/uploads/does-not-exist",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Uploads are scoped to their owner.
    let other = register_and_login(&t.app, "other-uploader@example.com", "secret123").await;
    let (status, body, _) = send(&t.app, Method::GET, "/uploads", Some(&other), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["uploads"].as_array().map(|a| a.len()), Some(0));
    let (status, _, _) = send(
        &t.app,
        Method::GET,
        &format!("/uploads/{first_id}"),
        Some(&other),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
