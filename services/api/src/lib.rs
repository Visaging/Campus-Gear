//! Project Idk API library: router construction + app wiring (Phase I).
//!
//! The binary (`src/main.rs`) is a thin wrapper that initializes logging,
//! validates configuration and serves [`build_app`]. Integration tests build
//! the exact same router against an isolated database via
//! [`build_app_with_limits`].

use axum::{
    extract::{DefaultBodyLimit},
    http::{HeaderValue, Method, StatusCode},
    middleware,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::json;
use tower_http::cors::{Any, CorsLayer};

/// Explicit allow-list of origins. Production Cloudflare Pages origin plus
/// localhost for local development. No wildcard in production.
const ALLOWED_ORIGINS: &[&str] = &
    ["https://campus-gear.pages.dev", "http://localhost:3000", "http://localhost:3001"];

mod auth;
mod cal;
mod campusmap;
pub mod config;
pub mod db;
mod gap;
mod gig;
mod guessr;
mod llm;
mod opportunities;
mod pass;
pub mod portal;
mod profile;
mod pyq;
mod pyq_extract;
mod pyq_match;
mod quest;
pub mod ratelimit;
mod resume;
mod routes;
pub mod share;
mod sprint;
mod streak;
mod toast;
mod uploads;
mod viva;

use ratelimit::{RateLimitConfig, RateLimiter};

/// Maximum accepted request body size (JSON payloads for this API are tiny).
const MAX_BODY_BYTES: usize = 1024 * 1024;

/// Build the production API router with default rate limits.
pub fn build_app(db: db::DbPool) -> Router {
    build_app_with_limits(
        db,
        RateLimitConfig::global_default(),
        RateLimitConfig::auth_default(),
    )
}

/// Build the API router with custom rate limits. Passing
/// `RateLimitConfig::disabled()` for both yields a test-friendly router with
/// all other middleware (CORS, body limit, JSON 404 fallback) still active.
pub fn build_app_with_limits(
    db: db::DbPool,
    global_limit: RateLimitConfig,
    auth_limit: RateLimitConfig,
) -> Router {
    // Credential endpoints get a stricter limiter of their own.
    let auth_routes = Router::new()
        .route("/auth/register", post(auth::register))
        .route("/auth/login", post(auth::login))
        .route("/auth/me", get(auth::me))
        .layer(middleware::from_fn_with_state(
            RateLimiter::new(auth_limit),
            ratelimit::enforce,
        ));

    // File upload endpoints get a scoped 25 MB body limit without raising the
    // global 1 MB cap: a batch upload carries a syllabus + several papers as
    // base64 (~1.37× raw bytes) and each file may be up to 7 MB raw.
    let upload_routes = Router::new()
        .route("/pyq/upload-file", post(pyq::upload_file))
        .route("/pyq/syllabus-file", post(pyq::upload_syllabus_file))
        .route("/pyq/batch-upload", post(pyq::batch_upload))
        .layer(DefaultBodyLimit::max(25 * 1024 * 1024));

    Router::new()
        .route("/health", get(routes::health))
        .route("/share", post(share::create))
        .route("/share/{slug}", get(share::get_share))
        // Phase G — PYQ Oracle
        .route("/pyq", get(pyq::list_courses))
        .route("/pyq/upload", post(pyq::upload))
        .route("/pyq/syllabus", post(pyq::upload_syllabus))
        .route("/pyq/topics/{course_id}", get(pyq::topics_likelihood))
        .route("/pyq/{course_id}", get(pyq::course_detail))
        .route("/pyq/ai-topic-summary", post(pyq::generate_topic_summary))
        .route("/pyq/ai-mock-paper", post(pyq::generate_mock_paper))
        // Phase G — GapMap
        .route("/gap/marks", post(gap::submit_marks))
        .route("/gap/from-portal", post(gap::from_portal))
        .route("/gap/report", get(gap::latest_report))
        .route("/gap/fix-plan", post(gap::generate_fix_plan))
        // Phase G — Streak
        .route("/streak", get(streak::get_streak))
        .route("/streak/checkin", post(streak::checkin_handler))
        .route("/streak/freeze", post(streak::buy_freeze))
        .route("/streak/perks/{perk_id}", post(streak::claim_perk))
        // Phase G — VivaBot
        .route("/viva/session", post(viva::start_session))
        .route("/viva/grade", post(viva::grade_handler))
        .route("/viva/sessions", get(viva::list_sessions))
        // Phase G — ToastTech
        .route("/toast/record", post(toast::record))
        .route("/toast/metrics", get(toast::metrics))
        // Phase P — student profile (branch / year / semester / cgpa / skills)
        .route("/profile", get(profile::get_profile).post(profile::update_profile))
        // Phase G — ShellQuest
        .route("/quests", get(quest::list_quests))
        .route("/quests/generate", post(quest::generate_quests))
        .route("/quest/complete", post(quest::complete_quest))
        // Phase G — Opportunity Radar
        .route("/opportunities", get(opportunities::list))
        .route("/opportunities/apply", post(opportunities::apply))
        .route("/opportunities/ai-match-explain", post(opportunities::generate_match_explain))
        // Phase G — StudentPass
        .route("/pass", get(pass::list))
        .route("/pass/generate", post(pass::generate))
        .route("/pass/claim", post(pass::claim))
        // Phase G — FirstResume
        .route("/resumes", get(resume::list))
        .route("/resume/autofill", get(resume::autofill))
        .route("/resume/generate", post(resume::generate))
        .route("/resume/{id}", get(resume::detail))
        .route("/resume/ai-summary", post(resume::generate_ai_summary))
        // Phase G — GigStart
        .route("/gigs", get(gig::list))
        .route("/gig/profile", post(gig::create_profile))
        .route("/gig/estimate", post(gig::estimate))
        .route("/gig/bookmark", post(gig::toggle_bookmark))
        .route("/gig/ideas/generate", post(gig::generate_gig_ideas))
        // Phase G — BuildSprint
        .route("/sprints", get(sprint::list))
        .route("/sprint/join", post(sprint::join))
        .route("/sprint/day", post(sprint::log_day))
        .route("/sprint/ai-challenges", post(sprint::generate_ai_challenges))
        // Phase G — CampusMap
        .route("/campus/buildings", get(campusmap::buildings))
        // Phase G — Campus Guessr
        .route("/guessr/round", post(guessr::play_round))
        .route("/guessr/leaderboard", get(guessr::leaderboard))
        // Phase G — CampusCal
        .route("/cal/events", get(cal::list_events).post(cal::create_event))
        .route("/cal/export.ics", get(cal::export_ics))
        // Phase G — Portal feeder
        .route("/portal/sync", post(portal::sync))
        .route("/portal/snapshot", get(portal::snapshot))
        // Phase H — Portal adapter (connect / status / manual import / CAPTCHA sync)
        .route("/portal/connect", post(portal::connect))
        .route("/portal/disconnect", post(portal::disconnect))
        .route("/portal/status", get(portal::status))
        .route("/portal/attempt-sync", post(portal::attempt_sync))
        .route("/portal/import", post(portal::import))
        // Phase H — CAPTCHA auto-sync
        .route("/portal/captcha", get(portal::captcha_image))
        .route("/portal/sync-captcha", post(portal::sync_captcha))
        // Phase D3 — OCR upload queue
        .route("/uploads", post(uploads::create).get(uploads::list))
        .route("/uploads/{id}", get(uploads::detail))
        .merge(auth_routes)
        .merge(upload_routes)
        .fallback(not_found)
        // Layer order (outermost first): CORS -> body limit -> rate limit.
        .layer(middleware::from_fn_with_state(
            RateLimiter::new(global_limit),
            ratelimit::enforce,
        ))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(cors_layer())
        .with_state(db)
}

/// Permissive CORS for the browser apps (JWT is sent via the
/// `Authorization` header, not cookies, so `Any` origin is safe here).
fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(
            ALLOWED_ORIGINS
                .iter()
                .map(|o| o.parse::<HeaderValue>().expect("valid origin header value"))
                .collect::<Vec<_>>(),
        )
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers(Any)
}

/// JSON 404 for unknown routes (keeps the error contract consistent).
async fn not_found() -> impl IntoResponse {
    (StatusCode::NOT_FOUND, Json(json!({ "error": "not found" })))
}
