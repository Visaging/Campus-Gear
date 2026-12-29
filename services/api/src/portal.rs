//! Portal feeder module endpoints (Phase H — adapter-based CUIMS integration).
//!
//! CUIMS blocks automated logins with a CAPTCHA (Phase H note), so the MVP
//! is a manual feeder: students paste a snapshot of their portal data
//! (attendance, marks, timetable…) and we persist it to `portal_snapshots`.
//!
//! Phase H additions:
//!   POST /portal/connect      -> store encrypted portal credentials (password)
//!   POST /portal/disconnect   -> clear encrypted credentials
//!   GET  /portal/status       -> adapter name + automated flag + message
//!   POST /portal/attempt-sync -> best-effort sync (returns captcha_required)
//!   POST /portal/import       -> paste raw CUIMS text, parse & store snapshot
//!   POST /portal/sync         -> manual snapshot (existing)
//!   GET  /portal/snapshot     -> account state + snapshots (existing)
//!   GET  /portal/captcha      -> fetch CAPTCHA image from CUIMS (base64 + cookie)
//!   POST /portal/sync-captcha -> login with user-entered CAPTCHA + scrape data

use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};
use base64::Engine;
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Key, Nonce,
};
use rand::RngCore;
use reqwest::cookie::Jar;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use uuid::Uuid;
use validator::Validate;

use crate::config::portal_cred_key;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

// ── CUIMS endpoints ────────────────────────────────────────────────────────

const CUIMS_BASE: &str = "https://students.cuchd.in";
const CUIMS_LOGIN_STEP1: &str = "/Login.aspx";

// Post-login flow (verified against the live portal, Dec 2026):
//   - LandingPage.aspx is a JS shell that calls ShowLandingPage on load;
//     until that runs, the session has no menu rights and every inner page
//     (attendance, timetable…) redirects to error.html.
//   - The course-wise attendance summary page embeds `getReport('id','sess')`.
//   - `.../GetReport` answers the subject rows as JSON `{d: "[...]"}` from
//     the report ids alone (no session cookies needed).
const CUIMS_LANDING_INIT: &str = "/LandingPage.aspx/ShowLandingPage";
const CUIMS_ATTENDANCE_PAGE: &str =
    "/frmStudentCourseWiseAttendanceSummary.aspx?type=etgkYfqBdH1fSfc255iYGw==";
const CUIMS_ATTENDANCE_REPORT: &str = "/frmStudentCourseWiseAttendanceSummary.aspx/GetReport";

// Note: each login flow uses its own fresh cookie jar (see CaptchaFlowState)
// instead of a shared one — CUIMS binds the CAPTCHA to the session that
// rendered the password page, and restarting the Login.aspx flow resets it.

use crate::auth::user_id_from_headers;

/// Encrypt a plaintext password, returning hex(nonce || ciphertext).
fn encrypt_cred(plaintext: &str) -> Result<String, ApiError> {
    let key = Key::from(portal_cred_key());
    let cipher = ChaCha20Poly1305::new(&key);
    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from(nonce_bytes);
    let ciphertext = cipher
        .encrypt(&nonce, plaintext.as_bytes())
        .map_err(|e| ApiError::internal("credential encryption failed", format!("{e:?}")))?;
    let mut out = nonce_bytes.to_vec();
    out.extend_from_slice(&ciphertext);
    Ok(hex::encode(out))
}

#[derive(Deserialize, Validate)]
pub struct SyncRequest {
    #[validate(length(max = 200, message = "portal_name must be at most 200 characters"))]
    pub portal_name: Option<String>,
    #[validate(length(max = 200, message = "portal_user_id must be at most 200 characters"))]
    pub portal_user_id: Option<String>,
    #[validate(length(min = 1, max = 64, message = "snapshot_type is required (max 64 characters)"))]
    pub snapshot_type: String,
    pub payload: Value,
}

#[derive(Serialize)]
pub struct SyncResponse {
    pub snapshot_id: String,
    pub portal_account_id: String,
    pub snapshot_type: String,
    pub captured_at: String,
}

#[derive(Serialize)]
pub struct PortalAccountDto {
    pub id: String,
    pub portal_name: String,
    pub portal_user_id: String,
    pub sync_status: String,
    pub last_sync_at: Option<String>,
}

#[derive(Serialize)]
pub struct SnapshotDto {
    pub id: String,
    pub snapshot_type: String,
    pub payload: Value,
    pub captured_at: String,
}

#[derive(Serialize)]
pub struct SnapshotResponse {
    pub account: Option<PortalAccountDto>,
    pub snapshots: Vec<SnapshotDto>,
    pub credential_health: String,
    pub diff_summary: String,
}

// ── Phase H request / response types ──────────────────────────────────────

#[derive(Deserialize, Validate)]
pub struct ConnectRequest {
    #[validate(length(max = 200, message = "portal_user_id must be at most 200 characters"))]
    pub portal_user_id: Option<String>,
    #[validate(length(max = 256, message = "password must be at most 256 characters"))]
    pub password: Option<String>,
}

#[derive(Serialize)]
pub struct ConnectResponse {
    pub portal_account_id: String,
    pub synced: bool,
}

#[derive(Serialize)]
pub struct DisconnectResponse {
    pub cleared: bool,
}

#[derive(Serialize)]
pub struct StatusResponse {
    pub adapter: String,
    pub automated: bool,
    pub message: String,
}

#[derive(Deserialize, Validate)]
pub struct AttemptSyncRequest {
    #[serde(default)]
    #[validate(length(max = 100, message = "portal_name must be at most 100 characters"))]
    pub portal_name: Option<String>,
}

#[derive(Serialize)]
pub struct AttemptSyncResponse {
    pub automated: bool,
    pub sync_status: String,
    pub message: String,
}

// ── Phase H — CAPTCHA auto-sync types ─────────────────────────────────────

/// Request to fetch a fresh CAPTCHA image from CUIMS.
#[derive(Deserialize, Validate)]
pub struct CaptchaRequest {
    #[serde(default)]
    #[validate(length(max = 100, message = "portal_name must be at most 100 characters"))]
    pub portal_name: Option<String>,
}

/// CAPTCHA image response: base64-encoded PNG + a nonce to bind the user's
/// CAPTCHA answer to this specific challenge.
#[derive(Serialize)]
pub struct CaptchaResponse {
    pub captcha_image: String,   // data:image/png;base64,...
    pub captcha_nonce: String,   // random nonce the client must echo back
}

/// Request to submit login + CAPTCHA and trigger a scrape.
#[derive(Deserialize, Validate)]
pub struct SyncCaptchaRequest {
    #[validate(length(min = 1, max = 100, message = "portal_user_id is required"))]
    pub portal_user_id: String,
    #[validate(length(min = 1, max = 256, message = "password is required"))]
    pub password: String,
    #[validate(length(min = 1, max = 64, message = "captcha answer is required"))]
    pub captcha_answer: String,
    #[validate(length(min = 1, max = 64, message = "captcha nonce is required"))]
    pub captcha_nonce: String,
}

#[derive(Serialize)]
pub struct SyncCaptchaResponse {
    pub automated: bool,
    pub sync_status: String,
    pub message: String,
    pub scraped_count: i32,
}

// In-memory store binding nonces to staged CUIMS login flows while the user
// solves the CAPTCHA. In production this should be Redis or a DB table.
use std::collections::HashMap;
use once_cell::sync::Lazy;

/// State captured while staging a CUIMS login (after the User-ID step, with
/// the CAPTCHA image loaded in the same session). CUIMS resets its session
/// when the Login.aspx flow restarts, so the CAPTCHA must be fetched *after*
/// the step-2 page loads and the login POST must reuse this exact session.
struct CaptchaFlowState {
    portal_user_id: String,
    password: String,
    /// Dedicated cookie jar for this login flow (session continuity).
    jar: Arc<Jar>,
    /// Percent-encoded form action URL from the step-2 page (identifier1/2).
    action_url: String,
    /// Step-2 page URL, sent as Referer on the login POST.
    step2_url: String,
    /// Hidden form fields from the step-2 page.
    viewstate: String,
    viewstate_generator: String,
    hf_current_background: String,
}

static CAPTCHA_NONCES: Lazy<std::sync::Mutex<HashMap<String, CaptchaFlowState>>> =
    Lazy::new(|| std::sync::Mutex::new(HashMap::new()));

#[derive(Deserialize, Validate)]
pub struct ImportRequest {
    #[validate(length(min = 1, max = 64, message = "snapshot_type is required (max 64 characters)"))]
    pub snapshot_type: String,
    #[validate(length(min = 1, max = 500000, message = "raw_text is required (max 500000 characters)"))]
    pub raw_text: String,
}

#[derive(Serialize)]
pub struct ImportResponse {
    pub snapshot_id: String,
    pub parsed_count: i32,
    pub preview: Value,
}

async fn find_account(
    db: &DbPool,
    user_id: &str,
) -> Result<
    Option<(String, String, String, String, Option<String>)>,
    ApiError,
> {
    let mut rows = db
        .query(
            "SELECT id, portal_name, portal_user_id, sync_status, last_sync_at \
             FROM portal_accounts WHERE user_id = ?1 ORDER BY rowid ASC LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load portal account", e))?;
    match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read portal account", e))?
    {
        Some(row) => Ok(Some((
            row.get::<String>(0).unwrap_or_default(),
            row.get::<String>(1).unwrap_or_default(),
            row.get::<String>(2).unwrap_or_default(),
            row.get::<String>(3).unwrap_or_default(),
            row.get::<String>(4).ok().filter(|s| !s.is_empty()),
        ))),
        None => Ok(None),
    }
}

/// POST /portal/sync — store a manually captured portal snapshot.
pub async fn sync(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<SyncRequest>,
) -> Result<Json<SyncResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let snapshot_type = req.snapshot_type.trim().to_string();
    if snapshot_type.is_empty() {
        return Err(ApiError::bad_request("snapshot_type is required"));
    }
    if req.payload.is_null() {
        return Err(ApiError::bad_request("payload is required"));
    }

    let existing = find_account(&db, &user_id).await?;
    let account_id = match existing {
        Some((id, _, _, _, _)) => {
            let name = req.portal_name.unwrap_or_default().trim().to_string();
            let puid = req.portal_user_id.unwrap_or_default().trim().to_string();
            db.execute(
                "UPDATE portal_accounts SET \
                    portal_name = CASE WHEN ?1 = '' THEN portal_name ELSE ?1 END, \
                    portal_user_id = CASE WHEN ?2 = '' THEN portal_user_id ELSE ?2 END, \
                    sync_status = 'manual', \
                    last_sync_at = datetime('now'), \
                    updated_at = datetime('now') \
                 WHERE id = ?3",
                libsql::params![name, puid, id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to update portal account", e))?;
            id
        }
        None => {
            let id = Uuid::new_v4().to_string();
            let name = req
                .portal_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("CUIMS")
                .to_string();
            let puid = req.portal_user_id.unwrap_or_default().trim().to_string();
            db.execute(
                "INSERT INTO portal_accounts (id, user_id, portal_name, portal_user_id, sync_status, last_sync_at) VALUES (?1, ?2, ?3, ?4, 'manual', datetime('now'))",
                libsql::params![id.clone(), user_id.clone(), name, puid],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert portal account", e))?;
            id
        }
    };

    let snapshot_id = Uuid::new_v4().to_string();
    let payload_json = req.payload.to_string();
    db.execute(
        "INSERT INTO portal_snapshots (id, portal_account_id, snapshot_type, payload) VALUES (?1, ?2, ?3, ?4)",
        libsql::params![snapshot_id.clone(), account_id.clone(), snapshot_type.clone(), payload_json],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert portal snapshot", e))?;

    let captured_at: String = {
        let mut rows = db
            .query(
                "SELECT captured_at FROM portal_snapshots WHERE id = ?1 LIMIT 1",
                libsql::params![snapshot_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to reload portal snapshot", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read portal snapshot", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => String::new(),
        }
    };

    Ok(Json(SyncResponse {
        snapshot_id,
        portal_account_id: account_id,
        snapshot_type,
        captured_at,
    }))
}

/// POST /portal/connect — store (or update) encrypted portal credentials.
/// The password is encrypted with chacha20poly1305 and never returned.
pub async fn connect(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<ConnectRequest>,
) -> Result<Json<ConnectResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let password = req.password.as_deref().filter(|s| !s.is_empty());
    let encrypted = match password {
        Some(p) => encrypt_cred(p)?,
        None => String::new(),
    };

    let puid = req.portal_user_id.as_deref().filter(|s| !s.is_empty()).unwrap_or("").to_string();

    let existing = find_account(&db, &user_id).await?;
    let account_id = match existing {
        Some((id, _, _, _, _)) => {
            db.execute(
                "UPDATE portal_accounts SET \
                    portal_user_id = CASE WHEN ?1 = '' THEN portal_user_id ELSE ?1 END, \
                    encrypted_creds = CASE WHEN ?2 = '' THEN encrypted_creds ELSE ?2 END, \
                    sync_status = 'manual', \
                    updated_at = datetime('now') \
                 WHERE id = ?3",
                libsql::params![puid, encrypted.clone(), id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to update portal account", e))?;
            id
        }
        None => {
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO portal_accounts (id, user_id, portal_name, portal_user_id, encrypted_creds, sync_status, last_sync_at) \
                 VALUES (?1, ?2, 'CUIMS', ?3, ?4, 'manual', datetime('now'))",
                libsql::params![id.clone(), user_id.clone(), puid, encrypted.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert portal account", e))?;
            id
        }
    };

    Ok(Json(ConnectResponse {
        portal_account_id: account_id,
        synced: !encrypted.is_empty(),
    }))
}

/// POST /portal/disconnect — clear stored credentials (keep account + snapshots).
pub async fn disconnect(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<DisconnectResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let existing = find_account(&db, &user_id).await?;
    match existing {
        Some((id, _, _, _, _)) => {
            db.execute(
                "UPDATE portal_accounts SET encrypted_creds = '', sync_status = 'idle', updated_at = datetime('now') WHERE id = ?1",
                libsql::params![id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to clear credentials", e))?;
        }
        None => {
            // Nothing to disconnect — still a successful no-op.
        }
    }

    Ok(Json(DisconnectResponse { cleared: true }))
}

/// GET /portal/status — adapter info (CAPTCHA-guided sync + manual paste fallback).
pub async fn status(
    State(_db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<StatusResponse>, ApiError> {
    let _user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    Ok(Json(StatusResponse {
        adapter: "CUIMS".to_string(),
        automated: false,
        message: "CUIMS login is protected by a CAPTCHA. Connect your credentials, then use \
                  CAPTCHA-guided auto-sync (enter the code shown) or manual paste import."
            .to_string(),
    }))
}

/// POST /portal/attempt-sync — reports that unattended sync requires a CAPTCHA;
/// use CAPTCHA-guided sync or manual paste instead.
pub async fn attempt_sync(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<AttemptSyncRequest>,
) -> Result<Json<AttemptSyncResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let portal_name = req.portal_name.as_deref().map(str::trim).unwrap_or("CUIMS");
    tracing::info!("portal attempt-sync requested (portal={portal_name}, user={user_id})");

    let existing = find_account(&db, &user_id).await?;
    match existing {
        Some((id, _, _, _, _)) => {
            db.execute(
                "UPDATE portal_accounts SET sync_status = 'captcha_required', last_sync_at = datetime('now'), updated_at = datetime('now') WHERE id = ?1",
                libsql::params![id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to update sync status", e))?;
        }
        None => {
            // No account yet — still report the same blocked status.
        }
    }

    Ok(Json(AttemptSyncResponse {
        automated: false,
        sync_status: "captcha_required".to_string(),
        message: "Unattended sync is blocked by CUIMS CAPTCHA. Use CAPTCHA-guided auto-sync or manual paste import."
            .to_string(),
    }))
}

/// GET /portal/captcha — stage a CUIMS login and return its CAPTCHA image.
///
/// Mirrors the browser flow: submit the User ID (steps 1–2), then load the
/// CAPTCHA image inside that same session. CUIMS resets session state when
/// the Login.aspx flow restarts, so a CAPTCHA fetched beforehand dies with a
/// server-side 500 at login. The staged step-2 state (session jar, hidden
/// form fields, encoded action URL) is cached under the returned nonce and
/// reused by `sync_captcha` for the final login POST.
pub async fn captcha_image(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Query(req): Query<CaptchaRequest>,
) -> Result<Json<CaptchaResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    // Store the user's credentials temporarily, bound to a nonce.
    // We fetch them from the connected account (encrypted) — the client only
    // supplies portal_name. The actual creds come from the DB.
    let existing = find_account(&db, &user_id).await?;
    let (portal_user_id, password) = match existing {
        Some((_, _, puid, _, _)) => {
            // Decrypt the stored password.
            let enc_creds = get_encrypted_creds(&db, &user_id).await?;
            if enc_creds.is_empty() {
                return Err(ApiError::bad_request(
                    "No stored credentials. Connect your CUIMS account first.",
                ));
            }
            let pw = decrypt_cred(&enc_creds)
                .map_err(|_| ApiError::internal("failed to decrypt stored credentials", String::new()))?;
            (puid, pw)
        }
        None => {
            return Err(ApiError::bad_request(
                "No connected portal account. Connect your CUIMS credentials first.",
            ));
        }
    };

    let nonce = Uuid::new_v4().to_string();

    // Fresh cookie jar per login flow. CUIMS ties the CAPTCHA to the session
    // that rendered the step-2 page and resets that state whenever the login
    // flow restarts — so step 1 (User ID), step 2 (password page) and the
    // CAPTCHA fetch must all happen in THIS session, in browser order.
    let jar: Arc<Jar> = Arc::new(Jar::default());
    let client = reqwest::Client::builder()
        .cookie_provider(jar.clone())
        .build()
        .map_err(|e| ApiError::internal("failed to build HTTP client", e.to_string()))?;

    // Step 1: GET the login page to obtain __VIEWSTATE and session cookies.
    let login_page = client
        .get(format!("{CUIMS_BASE}{CUIMS_LOGIN_STEP1}"))
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .send()
        .await
        .map_err(|e| ApiError::internal("failed to load CUIMS login page", e.to_string()))?;
    let login_html = login_page
        .text()
        .await
        .map_err(|e| ApiError::internal("failed to read login page", e.to_string()))?;
    let viewstate = extract_viewstate(&login_html)
        .ok_or_else(|| ApiError::internal("could not find __VIEWSTATE on login page", String::new()))?;

    // Step 2: POST the User ID to advance to the password + CAPTCHA screen.
    let step2_resp = client
        .post(format!("{CUIMS_BASE}{CUIMS_LOGIN_STEP1}"))
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(format!(
            "__VIEWSTATE={}&txtUserId={}&btnNext=NEXT",
            urlencode(&viewstate),
            urlencode(&portal_user_id)
        ))
        .send()
        .await
        .map_err(|e| ApiError::internal("failed to submit CUIMS user ID", e.to_string()))?;

    let step2_status = step2_resp.status();
    let step2_url = step2_resp.url().as_str().to_string();
    let step2_html = step2_resp
        .text()
        .await
        .map_err(|e| ApiError::internal("failed to read step-2 page", e.to_string()))?;

    let viewstate2 = extract_viewstate(&step2_html)
        .ok_or_else(|| ApiError::internal("could not find __VIEWSTATE on password page", String::new()))?;
    let viewstate_generator =
        extract_input_value(&step2_html, "__VIEWSTATEGENERATOR").unwrap_or_default();
    let hf_current_background =
        extract_input_value(&step2_html, "hfcurrentbackground").unwrap_or_default();
    // The form action carries the percent-encoded identifier1/identifier2
    // tokens; posting to the raw redirect URL (unencoded + / = tokens) makes
    // CUIMS throw a server-side 500 at login.
    let form_action = extract_form_action(&step2_html);
    let action_url = form_action
        .as_deref()
        .map(|a| resolve_url(&step2_url, a))
        .unwrap_or_else(|| step2_url.clone());

    // Step 3: load the CAPTCHA image in the SAME session (browser order).
    let captcha_src = extract_captcha_src(&step2_html)
        .ok_or_else(|| ApiError::internal("could not find CAPTCHA image on password page", String::new()))?;
    let captcha_url = resolve_url(&step2_url, &captcha_src);
    let captcha_resp = client
        .get(&captcha_url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Referer", &step2_url)
        .send()
        .await
        .map_err(|e| ApiError::internal("failed to fetch CAPTCHA image", e.to_string()))?;
    let captcha_status = captcha_resp.status();
    let bytes = captcha_resp
        .bytes()
        .await
        .map_err(|e| ApiError::internal("failed to read CAPTCHA image bytes", e.to_string()))?;

    // Cache the staged login flow; sync_captcha resumes from this exact session.
    CAPTCHA_NONCES
        .lock()
        .map_err(|_| ApiError::internal("captcha nonce store locked", String::new()))?
        .insert(
            nonce.clone(),
            CaptchaFlowState {
                portal_user_id: portal_user_id.clone(),
                password,
                jar,
                action_url,
                step2_url: step2_url.clone(),
                viewstate: viewstate2,
                viewstate_generator,
                hf_current_background,
            },
        );

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    // Label the data URL with the image's actual format (CUIMS serves JPEG,
    // but a wrong MIME label breaks stricter image loaders).
    let mime = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(&b"WEBP"[..]) {
        "image/webp"
    } else {
        "image/png"
    };
    let data_url = format!("data:{mime};base64,{b64}");

    tracing::info!(
        user_id = %user_id,
        portal_user_id = %portal_user_id,
        captcha_nonce = %nonce,
        step2_status = %step2_status,
        step2_has_password_field = step2_html.contains("txtLoginPassword"),
        has_form_action = form_action.is_some(),
        captcha_status = %captcha_status,
        captcha_bytes = bytes.len(),
        "portal captcha fetched"
    );

    Ok(Json(CaptchaResponse {
        captcha_image: data_url,
        captcha_nonce: nonce,
    }))
}

/// POST /portal/sync-captcha — submit the staged login + CAPTCHA and scrape.
pub async fn sync_captcha(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<SyncCaptchaRequest>,
) -> Result<Json<SyncCaptchaResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    // Retrieve the staged login flow (session jar + hidden form fields) that
    // captcha_image prepared for this nonce.
    let stored = CAPTCHA_NONCES
        .lock()
        .map_err(|_| ApiError::internal("captcha nonce store locked", String::new()))?
        .remove(&req.captcha_nonce);

    let CaptchaFlowState {
        portal_user_id,
        password,
        jar,
        action_url,
        step2_url,
        viewstate,
        viewstate_generator,
        hf_current_background,
    } = match stored {
        Some(state) => state,
        None => {
            return Err(ApiError::bad_request(
                "Invalid or expired CAPTCHA nonce. Request a fresh CAPTCHA image.",
            ));
        }
    };

    // Resume the staged session: same cookie jar that loaded the CAPTCHA.
    let client = reqwest::Client::builder()
        .cookie_provider(jar)
        .build()
        .map_err(|e| ApiError::internal("failed to build HTTP client", e.to_string()))?;

    // Step 3: POST the FULL WebForms form to the form's own (percent-encoded)
    // action URL. Hidden fields (__VIEWSTATEGENERATOR, hfcurrentbackground,
    // hfdata) plus Referer/Origin must match the browser or CUIMS throws a
    // server-side 500 Runtime Error.
    let login_resp = client
        .post(&action_url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Referer", &step2_url)
        .header("Origin", CUIMS_BASE)
        .body(format!(
            "__EVENTTARGET=&__EVENTARGUMENT=&__VIEWSTATE={}&__VIEWSTATEGENERATOR={}&hfcurrentbackground={}&hfdata=&txtLoginPassword={}&txtcaptcha={}&btnLogin=LOGIN",
            urlencode(&viewstate),
            urlencode(&viewstate_generator),
            urlencode(&hf_current_background),
            urlencode(&password),
            urlencode(&req.captcha_answer)
        ))
        .send()
        .await
        .map_err(|e| ApiError::internal("failed to submit CUIMS login", e.to_string()))?;

    let login_status = login_resp.status();
    let login_final_url = login_resp.url().as_str().to_string();
    let login_html = login_resp
        .text()
        .await
        .map_err(|e| ApiError::internal("failed to read login response", e.to_string()))?;

    // Diagnostics: what did CUIMS actually return after the CAPTCHA login POST?
    let landing_rows = scrape_cuims_dashboard(&login_html);
    let still_on_login_form = login_html.contains("txtLoginPassword")
        || login_html.contains("txtUserId")
        || login_final_url.contains("Login.aspx");
    tracing::info!(
        status = %login_status,
        final_url = %login_final_url,
        html_len = login_html.len(),
        title = %extract_title(&login_html),
        still_on_login_form = still_on_login_form,
        tr_count = login_html.matches("<tr").count(),
        data_row_count = landing_rows.len(),
        text_snippet = %visible_text_snippet(&login_html, 300),
        "CUIMS login response diagnostics"
    );

    // A CUIMS server error means the POST was malformed or the session was
    // lost — surface it instead of pretending the CAPTCHA was wrong.
    if !login_status.is_success() {
        return Err(ApiError::internal(
            &format!("CUIMS login returned HTTP {}", login_status.as_u16()),
            format!("title={:?}", extract_title(&login_html)),
        ));
    }

    // Still on the login form → the CAPTCHA was wrong or the login failed.
    if still_on_login_form {
        // Record captcha_required status.
        let existing = find_account(&db, &user_id).await?;
        if let Some((id, _, _, _, _)) = existing {
            let _ = db
                .execute(
                    "UPDATE portal_accounts SET sync_status = 'captcha_required', last_sync_at = datetime('now'), updated_at = datetime('now') WHERE id = ?1",
                    libsql::params![id.clone()],
                )
                .await;
        }
        return Ok(Json(SyncCaptchaResponse {
            automated: false,
            sync_status: "captcha_required".to_string(),
            message: "CAPTCHA was incorrect or login failed. Please try again."
                .to_string(),
            scraped_count: 0,
        }));
    }

    // Step 4: LandingPage.aspx is a JS shell (no data tables), so follow the
    // browser: run the landing handshake, open the attendance summary page
    // and pull its GetReport JSON in the same authenticated session. Fall
    // back to scraping the login HTML only if the attendance fetch fails.
    let (scraped, cuims_profile) = match fetch_cuims_attendance(&client, &login_final_url).await {
        Ok((records, profile)) if !records.is_empty() => (records, profile),
        Ok((_, profile)) => {
            tracing::warn!(
                "CUIMS attendance fetch returned no rows; falling back to landing HTML scrape"
            );
            (landing_rows, profile)
        }
        Err(err) => {
            tracing::warn!(
                error = %err,
                "CUIMS attendance fetch failed; falling back to landing HTML scrape"
            );
            (landing_rows, CuimsProfile::default())
        }
    };
    let scraped_count = scraped.len() as i32;

    // Store the snapshot.
    let existing = find_account(&db, &user_id).await?;
    let account_id = match existing {
        Some((id, _, _, _, _)) => id,
        None => {
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO portal_accounts (id, user_id, portal_name, portal_user_id, encrypted_creds, sync_status, last_sync_at) \
                 VALUES (?1, ?2, 'CUIMS', ?3, '', 'synced', datetime('now'))",
                libsql::params![id.clone(), user_id.clone(), portal_user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert portal account", e))?;
            id
        }
    };

    // Persist the scraped CUIMS identity so the site header and module
    // profiles can show the real name, photo and semester.
    if !cuims_profile.full_name.is_empty() {
        let _ = db
            .execute(
                "UPDATE portal_accounts SET full_name = ?1, updated_at = datetime('now') WHERE id = ?2",
                libsql::params![cuims_profile.full_name.clone(), account_id.clone()],
            )
            .await;
        // Bridge accounts are registered with the portal id as the name —
        // replace that (and any empty name) with the real full name so
        // resumes and the header show the student's name.
        let _ = db
            .execute(
                "UPDATE users SET name = ?1, updated_at = datetime('now') \
                 WHERE id = ?2 AND (TRIM(name) = '' OR name = ?3 OR email LIKE '%@cuims.campusgear.local')",
                libsql::params![
                    cuims_profile.full_name.clone(),
                    user_id.clone(),
                    portal_user_id.clone()
                ],
            )
            .await;
    }
    if !cuims_profile.avatar_url.is_empty() {
        let _ = db
            .execute(
                "UPDATE portal_accounts SET avatar_url = ?1, updated_at = datetime('now') WHERE id = ?2",
                libsql::params![cuims_profile.avatar_url.clone(), account_id.clone()],
            )
            .await;
    }
    if cuims_profile.semester > 0 {
        let _ = db
            .execute(
                "UPDATE users SET semester = ?1, updated_at = datetime('now') WHERE id = ?2",
                libsql::params![cuims_profile.semester, user_id.clone()],
            )
            .await;
        // First sync: derive the study year from the semester when it is unset.
        let _ = db
            .execute(
                "UPDATE users SET year = ?1 WHERE id = ?2 AND (year IS NULL OR year = 0)",
                libsql::params![(cuims_profile.semester + 1) / 2, user_id.clone()],
            )
            .await;
    }
    let resolved_branch = if !cuims_profile.branch.is_empty() {
        cuims_profile.branch.clone()
    } else {
        infer_branch_from_uid_or_program(&portal_user_id, &cuims_profile.program)
    };
    if !resolved_branch.is_empty() {
        let _ = db
            .execute(
                "UPDATE users SET branch = ?1, updated_at = datetime('now') WHERE id = ?2 AND TRIM(COALESCE(branch, '')) = ''",
                libsql::params![resolved_branch.clone(), user_id.clone()],
            )
            .await;
    }
    if cuims_profile.cgpa > 0.0 {
        let _ = db
            .execute(
                "UPDATE users SET cgpa = ?1, updated_at = datetime('now') WHERE id = ?2 AND (cgpa IS NULL OR cgpa <= 0.0)",
                libsql::params![cuims_profile.cgpa, user_id.clone()],
            )
            .await;
    }

    let snapshot_id = Uuid::new_v4().to_string();
    let payload = json!({
        "source": "captcha_sync",
        "automated": true,
        "program": cuims_profile.program,
        "branch": resolved_branch,
        "semester": if cuims_profile.semester > 0 { json!(cuims_profile.semester.to_string()) } else { Value::Null },
        "cgpa": if cuims_profile.cgpa > 0.0 { json!(cuims_profile.cgpa) } else { Value::Null },
        "profile": {
            "full_name": cuims_profile.full_name,
            "semester": cuims_profile.semester,
            "program": cuims_profile.program,
            "branch": resolved_branch,
            "cgpa": cuims_profile.cgpa,
            "sgpa": cuims_profile.sgpa.iter().map(|(s, v)| json!({"semester": s, "sgpa": v})).collect::<Vec<_>>(),
            "qualifications": cuims_profile.qualifications,
        },
        "marks": cuims_profile.marks_records,
        "records": scraped,
    });
    db.execute(
        "INSERT INTO portal_snapshots (id, portal_account_id, snapshot_type, payload, captured_at) VALUES (?1, ?2, ?3, ?4, datetime('now'))",
        libsql::params![snapshot_id.clone(), account_id.clone(), "attendance", payload.to_string()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert portal snapshot", e))?;

    let _ = db
        .execute(
            "UPDATE portal_accounts SET sync_status = 'synced', last_sync_at = datetime('now'), updated_at = datetime('now') WHERE id = ?1",
            libsql::params![account_id.clone()],
        )
        .await;

    tracing::info!(
        user_id = %user_id,
        portal_user_id = %portal_user_id,
        scraped_count = scraped_count,
        "portal captcha sync completed"
    );

    Ok(Json(SyncCaptchaResponse {
        automated: true,
        sync_status: "synced".to_string(),
        message: "Synced successfully via CAPTCHA login.".to_string(),
        scraped_count,
    }))
}

/// Extract __VIEWSTATE from an ASP.NET WebForms page HTML.
fn extract_viewstate(html: &str) -> Option<String> {
    let re = regex_lite::Regex::new(r#"name="__VIEWSTATE"[^>]*value="([^"]*)""#).ok()?;
    re.captures(html)?.get(1).map(|m| m.as_str().to_string())
}

/// Extract the `value` attribute of a named `<input>` (None if absent or valueless).
fn extract_input_value(html: &str, name: &str) -> Option<String> {
    let pattern = format!(r#"name="{}"[^>]*value="([^"]*)""#, name);
    let re = regex_lite::Regex::new(&pattern).ok()?;
    re.captures(html)?.get(1).map(|m| m.as_str().to_string())
}

/// Extract the `<form action="...">` attribute (HTML entities decoded).
fn extract_form_action(html: &str) -> Option<String> {
    let re = regex_lite::Regex::new(r#"<form[^>]*action="([^"]*)""#).ok()?;
    let raw = re.captures(html)?.get(1)?.as_str().to_string();
    let decoded = raw
        .replace("&amp;", "&")
        .replace("&#38;", "&")
        .replace("&#x26;", "&");
    if decoded.trim().is_empty() {
        None
    } else {
        Some(decoded)
    }
}

/// Extract the CAPTCHA image `src` (the `<img id="imgCaptcha">` element).
fn extract_captcha_src(html: &str) -> Option<String> {
    let re = regex_lite::Regex::new(r#"id="imgCaptcha"[^>]*src="([^"]*)""#).ok()?;
    re.captures(html)?.get(1).map(|m| m.as_str().to_string())
}

/// Resolve a possibly-relative URL (href/action/src) against a page URL.
fn resolve_url(page_url: &str, href: &str) -> String {
    let href = href.trim();
    if href.starts_with("http://") || href.starts_with("https://") {
        return href.to_string();
    }
    // Origin of the page URL: scheme://host[:port]
    let origin = match page_url.find("://") {
        Some(scheme_end) => {
            let rest = &page_url[scheme_end + 3..];
            match rest.find('/') {
                Some(path_start) => &page_url[..scheme_end + 3 + path_start],
                None => page_url,
            }
        }
        None => CUIMS_BASE,
    };
    if let Some(stripped) = href.strip_prefix("//") {
        let scheme = if page_url.starts_with("http://") {
            "http:"
        } else {
            "https:"
        };
        return format!("{scheme}//{stripped}");
    }
    if href.starts_with('/') {
        return format!("{origin}{href}");
    }
    // "./Login.aspx?..." or "GenerateCaptcha.aspx?..." → resolve against the site root.
    let rel = href.strip_prefix("./").unwrap_or(href);
    format!("{origin}/{rel}")
}

/// Percent-encode a form body value (RFC 3986 unreserved chars pass through).
fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{:02X}", b));
            }
        }
    }
    out
}

/// Decrypt stored credentials (mirrors worker's decrypt_cred).
fn decrypt_cred(encoded: &str) -> Result<String, ApiError> {
    use chacha20poly1305::aead::{Aead, KeyInit};
    use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};

    let raw = hex::decode(encoded).map_err(|_| ApiError::internal("invalid stored credentials", String::new()))?;
    if raw.len() < 12 {
        return Err(ApiError::internal("invalid stored credentials", String::new()));
    }
    let (nonce_bytes, ciphertext) = raw.split_at(12);
    let nonce_arr: [u8; 12] = nonce_bytes.try_into().map_err(|_| {
        ApiError::internal("invalid stored credentials", String::new())
    })?;
    let nonce = Nonce::from(nonce_arr);
    let key = Key::from(portal_cred_key());
    let cipher = ChaCha20Poly1305::new(&key);
    let plaintext = cipher.decrypt(&nonce, ciphertext).map_err(|e| {
        ApiError::internal("credential decryption failed", e.to_string())
    })?;
    Ok(String::from_utf8_lossy(&plaintext).into_owned())
}

/// Retrieve encrypted credentials for a user from the DB.
async fn get_encrypted_creds(db: &DbPool, user_id: &str) -> Result<String, ApiError> {
    let mut rows = db
        .query(
            "SELECT encrypted_creds FROM portal_accounts WHERE user_id = ?1 ORDER BY rowid ASC LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load portal account", e))?;
    match rows.next().await.map_err(|e| ApiError::internal("failed to read portal account", e))? {
        Some(row) => Ok(row.get::<String>(0).unwrap_or_default()),
        None => Ok(String::new()),
    }
}

/// Extract the <title> text from an HTML document (empty string if absent).
fn extract_title(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let Some(start) = lower.find("<title") else {
        return String::new();
    };
    let Some(gt) = lower[start..].find('>') else {
        return String::new();
    };
    let content_start = start + gt + 1;
    let Some(end) = lower[content_start..].find("</title>") else {
        return String::new();
    };
    html[content_start..content_start + end].trim().to_string()
}

/// First `max_chars` characters of visible text with whitespace collapsed.
fn visible_text_snippet(html: &str, max_chars: usize) -> String {
    use scraper::Html;
    let document = Html::parse_document(html);
    let text: String = document.root_element().text().collect::<Vec<_>>().join(" ");
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(max_chars).collect()
}

/// Scrape attendance/marks/semester data from CUIMS dashboard HTML tables.
/// Header-aware: skips header rows and maps code, subject, semester, marks,
/// max_marks, grade, and attendance_pct when columns are recognizable.
fn scrape_cuims_dashboard(html: &str) -> Vec<Value> {
    use scraper::{Html, Selector};

    let document = Html::parse_document(html);
    let mut records: Vec<Value> = Vec::new();
    let table_sel = Selector::parse("table").unwrap();
    let row_sel = Selector::parse("tr").unwrap();
    let cell_sel = Selector::parse("td, th").unwrap();

    for table in document.select(&table_sel) {
        let mut headers: Vec<String> = Vec::new();
        for row in table.select(&row_sel) {
            let cells: Vec<String> = row
                .select(&cell_sel)
                .map(|c| {
                    c.text()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .filter(|s| !s.is_empty())
                .collect();
            if cells.is_empty() {
                continue;
            }
            let lower: Vec<String> = cells.iter().map(|c| c.to_ascii_lowercase()).collect();
            let looks_header = row.select(&Selector::parse("th").unwrap()).next().is_some()
                || lower.iter().any(|c| {
                    c.contains("subject")
                        || c.contains("course")
                        || c.contains("attendance")
                        || c.contains("marks")
                        || c.contains("grade")
                }) && lower.iter().all(|c| c.parse::<f64>().is_err());
            if looks_header && headers.is_empty() {
                headers = lower;
                continue;
            }
            if cells.len() < 2 {
                continue;
            }

            if !headers.is_empty() {
                let mut entry = serde_json::Map::new();
                for (i, val) in cells.iter().enumerate() {
                    let h = headers.get(i).map(|s| s.as_str()).unwrap_or("");
                    let clean_num = val.trim_end_matches('%').trim();
                    if h.contains("code") {
                        entry.insert("code".to_string(), json!(val));
                    } else if h.contains("subject") || h.contains("course") || h.contains("title") || h.contains("name") {
                        entry.insert("subject".to_string(), json!(val));
                    } else if h.contains("sem") {
                        if let Some(sem) = extract_first_int(val) {
                            entry.insert("semester".to_string(), json!(sem));
                        }
                    } else if h.contains("max") || h.contains("total") && h.contains("mark") {
                        if let Ok(n) = clean_num.parse::<f64>() {
                            entry.insert("max_marks".to_string(), json!(n));
                        }
                    } else if h.contains("attend") || h.contains("%") {
                        if let Ok(n) = clean_num.parse::<f64>() {
                            entry.insert("attendance_pct".to_string(), json!(n));
                        }
                    } else if h.contains("mark") || h.contains("score") || h.contains("obtained") {
                        if let Some((got, max_m)) = parse_fraction_marks(val) {
                            entry.insert("marks".to_string(), json!(got));
                            entry.insert("max_marks".to_string(), json!(max_m));
                        } else if let Ok(n) = clean_num.parse::<f64>() {
                            entry.insert("marks".to_string(), json!(n));
                        }
                    } else if h.contains("grade") {
                        entry.insert("grade".to_string(), json!(val));
                    } else if h.contains("sgpa") {
                        if let Ok(n) = clean_num.parse::<f64>() {
                            entry.insert("sgpa".to_string(), json!(n));
                        }
                    } else if h.contains("cgpa") {
                        if let Ok(n) = clean_num.parse::<f64>() {
                            entry.insert("cgpa".to_string(), json!(n));
                        }
                    }
                }
                if entry.contains_key("subject") || entry.contains_key("code") {
                    if !entry.contains_key("subject") {
                        if let Some(code) = entry.get("code").cloned() {
                            entry.insert("subject".to_string(), code);
                        }
                    }
                    records.push(Value::Object(entry));
                    continue;
                }
                if headers.iter().any(|h| {
                    h.contains("qualification")
                        || h.contains("board")
                        || h.contains("institution")
                        || h.contains("school")
                        || h.contains("degree")
                }) {
                    continue;
                }
            }

            if cells.len() >= 3 {
                let subject = cells[0].clone();
                let mut entry = json!({"subject": subject});
                if let Some(pct) = cells.get(1).and_then(|s| s.trim().trim_end_matches('%').parse::<f64>().ok()) {
                    entry["attendance_pct"] = json!(pct);
                }
                if let Some((got, max_m)) = cells.get(2).and_then(|s| parse_fraction_marks(s)) {
                    entry["marks"] = json!(got);
                    entry["max_marks"] = json!(max_m);
                } else if let Some(marks) = cells.get(2).and_then(|s| s.trim().parse::<f64>().ok()) {
                    entry["marks"] = json!(marks);
                }
                records.push(entry);
            }
        }
    }

    records
}

fn parse_fraction_marks(raw: &str) -> Option<(f64, f64)> {
    let (a, b) = raw.split_once('/')?;
    let got = a.trim().parse::<f64>().ok()?;
    let max_m = b.trim().parse::<f64>().ok()?;
    if max_m > 0.0 {
        Some((got, max_m))
    } else {
        None
    }
}

fn extract_first_int(raw: &str) -> Option<i64> {
    let re = regex_lite::Regex::new(r"\b(\d{1,2})\b").ok()?;
    re.captures(raw)?.get(1)?.as_str().parse::<i64>().ok()
}

/// Infer a normalized academic branch code from a CUIMS UID (e.g. `26BCS10230`)
/// or program title (e.g. `"B.E. Computer Science & Engineering"`).
fn infer_branch_from_uid_or_program(uid: &str, program: &str) -> String {
    let combined = format!("{} {}", uid.to_ascii_uppercase(), program.to_ascii_uppercase());
    let rules: &[(&[&str], &str)] = &[
        (&["BAI", "AIML", "AI & ML", "ARTIFICIAL INTELLIGENCE"], "AI/ML"),
        (&["BDS", "DATA SCIENCE"], "Data Science"),
        (&["BCS", "CSE", "COMPUTER SCIENCE"], "CSE"),
        (&["BIT", "INFORMATION TECH", " B.IT"], "IT"),
        (&["BEC", "ECE", "ELECTRONICS"], "ECE"),
        (&["BEE", "ELECTRICAL"], "EEE"),
        (&["BME", "MECHANICAL"], "ME"),
        (&["BCE", "CIVIL"], "CE"),
        (&["BBA", "BUSINESS ADMIN"], "BBA"),
        (&["MBA"], "MBA"),
        (&["BCA", "COMPUTER APPLICATION"], "BCA"),
        (&["MCA"], "MCA"),
        (&["BCOM", "B.COM", "COMMERCE"], "B.Com"),
    ];
    for (needles, branch) in rules {
        if needles.iter().any(|n| combined.contains(n)) {
            return (*branch).to_string();
        }
    }
    String::new()
}

/// Extract CGPA and per-semester SGPA pairs from CUIMS HTML text.
fn extract_cgpa_and_sgpa_from_html(html: &str) -> (f64, Vec<(i64, f64)>) {
    let text = visible_text_snippet(html, 40_000);
    let cgpa = regex_lite::Regex::new(r"(?i)CGPA\s*[:\-]?\s*(\d{1,2}(?:\.\d{1,2})?)")
        .ok()
        .and_then(|re| re.captures(&text))
        .and_then(|c| c.get(1)?.as_str().parse::<f64>().ok())
        .filter(|v| *v > 0.0 && *v <= 10.0)
        .unwrap_or(0.0);

    let mut sgpa_list: Vec<(i64, f64)> = Vec::new();
    if let Ok(re) = regex_lite::Regex::new(
        r"(?i)Sem(?:ester)?\s*[-:#]?\s*(\d{1,2})\D{0,24}SGPA\s*[:\-]?\s*(\d{1,2}(?:\.\d{1,2})?)",
    ) {
        for cap in re.captures_iter(&text) {
            if let (Some(sem_m), Some(sgpa_m)) = (cap.get(1), cap.get(2)) {
                if let (Ok(sem), Ok(val)) = (sem_m.as_str().parse::<i64>(), sgpa_m.as_str().parse::<f64>()) {
                    if (1..=12).contains(&sem) && val > 0.0 && val <= 10.0 && !sgpa_list.iter().any(|(s, _)| *s == sem) {
                        sgpa_list.push((sem, val));
                    }
                }
            }
        }
    }
    sgpa_list.sort_by_key(|(s, _)| *s);
    (cgpa, sgpa_list)
}

/// Extract prior qualification/education history rows (10th, 12th, diploma, degree)
/// from HTML tables.
fn extract_qualifications_from_html(html: &str) -> Vec<Value> {
    use scraper::{Html, Selector};

    let doc = Html::parse_document(html);
    let row_sel = Selector::parse("tr").unwrap();
    let cell_sel = Selector::parse("td, th").unwrap();
    let mut out = Vec::new();

    for row in doc.select(&row_sel) {
        let cells: Vec<String> = row
            .select(&cell_sel)
            .map(|c| {
                c.text()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .filter(|s| !s.is_empty())
            .collect();
        if cells.len() < 2 {
            continue;
        }
        let joined = cells.join(" ").to_ascii_lowercase();
        let is_qual = ["10th", "12th", "matric", "high school", "senior secondary", "intermediate", "diploma", "b.tech", "b.e.", "bca", "bsc", "b.sc"]
            .iter()
            .any(|k| joined.contains(k));
        let looks_header = joined.contains("qualification") && joined.contains("board")
            || joined.contains("exam") && joined.contains("year") && joined.contains("percentage");
        if !is_qual || looks_header {
            continue;
        }
        let exam = cells[0].clone();
        let institution = cells.get(1).cloned().unwrap_or_default();
        let year = cells
            .iter()
            .find_map(|c| {
                let t = c.trim();
                if t.len() == 4 && t.chars().all(|ch| ch.is_ascii_digit()) {
                    t.parse::<i64>().ok().filter(|y| (1980..=2035).contains(y))
                } else {
                    None
                }
            });
        let score = cells
            .iter()
            .skip(1)
            .find(|c| {
                let clean = c.trim().trim_end_matches('%').trim();
                if let Ok(v) = clean.parse::<f64>() {
                    !(1980.0..=2035.0).contains(&v) && v > 0.0 && v <= 100.0
                } else {
                    false
                }
            })
            .cloned()
            .unwrap_or_default();
        out.push(json!({
            "exam": exam,
            "institution": institution,
            "year": year,
            "score": score,
        }));
    }
    out
}

/// Extract program label from HTML text (e.g. `Program: B.E. Computer Science`).
fn extract_program_from_html(html: &str) -> String {
    let text = visible_text_snippet(html, 20_000);
    if let Ok(re) = regex_lite::Regex::new(r"(?i)(?:Program(?:me)?|Course|Degree)\s*[:\-]\s*([^|\n\r]{3,80})") {
        if let Some(cap) = re.captures(&text) {
            if let Some(m) = cap.get(1) {
                let cleaned = m.as_str().trim().trim_end_matches(['.', ',', ';']).to_string();
                if !cleaned.is_empty() {
                    return cleaned;
                }
            }
        }
    }
    String::new()
}

/// Extract the attendance report ids from the attendance page HTML.
/// The page embeds `getReport('reportId', 'sessionId')` in an inline script;
/// fallbacks: `getReport('...')` + `CurrentSession('...')`.
fn extract_report_meta(html: &str) -> (String, String) {
    if let Ok(re) = regex_lite::Regex::new(
        r#"(?i)getReport\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]?([0-9A-Za-z_-]+)['"]?\s*\)"#,
    ) {
        if let Some(caps) = re.captures(html) {
            let report_id = caps.get(1).map(|m| m.as_str().to_string()).unwrap_or_default();
            let session_id = caps.get(2).map(|m| m.as_str().to_string()).unwrap_or_default();
            return (report_id, session_id);
        }
    }
    let report_id = regex_lite::Regex::new(r#"(?i)getReport\s*\(\s*['"]([^'"]+)['"]"#)
        .ok()
        .and_then(|re| re.captures(html))
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_default();
    let session_id = regex_lite::Regex::new(r#"(?i)CurrentSession\s*\(\s*'?([0-9A-Za-z_-]+)'?\s*\)"#)
        .ok()
        .and_then(|re| re.captures(html))
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_default();
    (report_id, session_id)
}

/// Unwrap the ASP.NET AJAX `GetReport` payload: `{d: "[...]"}` where `d` is a
/// JSON-encoded string of the subject rows. "No Data Found" → empty list.
fn unwrap_report_rows(body: &str) -> Vec<Value> {
    let mut value: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    for _ in 0..4 {
        match value {
            Value::Array(rows) => return rows,
            Value::Object(ref map) => {
                if let Some(d) = map.get("d") {
                    value = d.clone();
                } else if let Some(result) = map.get("Result") {
                    value = result.clone();
                } else {
                    return Vec::new();
                }
            }
            Value::String(ref s) => {
                let trimmed = s.trim();
                if trimmed.eq_ignore_ascii_case("no data found") {
                    return Vec::new();
                }
                match serde_json::from_str::<Value>(trimmed) {
                    Ok(parsed) => value = parsed,
                    Err(_) => return Vec::new(),
                }
            }
            _ => return Vec::new(),
        }
    }
    match value {
        Value::Array(rows) => rows,
        _ => Vec::new(),
    }
}

/// Numeric value from a JSON number or numeric string (strips `%`).
fn json_f64(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().trim_end_matches('%').trim().parse::<f64>().ok(),
        _ => None,
    }
}

/// Map one CUIMS GetReport row to our snapshot record shape.
/// Eligibility counts (which include duty/medical leave) are what the 75%
/// rule is checked against; plain totals are the fallback.
fn normalize_attendance_row(row: &Value) -> Option<Value> {
    let obj = row.as_object()?;
    let field = |names: &[&str]| -> Option<&Value> { names.iter().find_map(|n| obj.get(*n)) };
    let text = |names: &[&str]| -> String {
        field(names)
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };

    let code = text(&["Code", "SubjectCode"]);
    let title = {
        let t = text(&["Title", "Subject", "Name"]);
        if t.is_empty() {
            code.clone()
        } else {
            t
        }
    };
    if title.is_empty() {
        return None;
    }

    let elig_delv = json_f64(field(&["EligibilityDelivered"]));
    let elig_attd = json_f64(field(&["EligibilityAttended"]));
    let (attended, delivered) = match (elig_attd, elig_delv) {
        (Some(a), Some(d)) if d > 0.0 => (a, d),
        _ => match (
            json_f64(field(&["Total_Attd", "TotalAttended"])),
            json_f64(field(&["Total_Delv", "TotalDelivered"])),
        ) {
            (Some(a), Some(d)) => (a, d),
            _ => match (elig_attd, elig_delv) {
                (Some(a), Some(d)) => (a, d),
                _ => return None,
            },
        },
    };

    let pct = if delivered > 0.0 {
        ((attended / delivered) * 1000.0).round() / 10.0
    } else {
        0.0
    };

    let mut record = json!({
        "subject": title,
        "attendance_pct": pct,
        "attended": attended,
        "delivered": delivered,
    });
    if !code.is_empty() {
        record["code"] = json!(code);
    }
    if let Some(sem) = json_f64(field(&["Semester", "Sem", "semester"])) {
        if sem > 0.0 {
            record["semester"] = json!(sem.round() as i64);
        }
    }
    if let Some(marks) = json_f64(field(&["Marks", "ObtainedMarks", "InternalMarks", "marks"])) {
        record["marks"] = json!(marks);
    }
    if let Some(max_m) = json_f64(field(&["MaxMarks", "TotalMarks", "max_marks"])) {
        if max_m > 0.0 {
            record["max_marks"] = json!(max_m);
        }
    }
    let grade = text(&["Grade", "grade", "LetterGrade"]);
    if !grade.is_empty() {
        record["grade"] = json!(grade);
    }
    if let Some(sgpa) = json_f64(field(&["SGPA", "sgpa"])) {
        if sgpa > 0.0 && sgpa <= 10.0 {
            record["sgpa"] = json!(sgpa);
        }
    }
    if let Some(cgpa) = json_f64(field(&["CGPA", "cgpa"])) {
        if cgpa > 0.0 && cgpa <= 10.0 {
            record["cgpa"] = json!(cgpa);
        }
    }
    Some(record)
}

/// Student identity & academic profile scraped from CUIMS.
#[derive(Debug, Default, Clone)]
struct CuimsProfile {
    /// Full name ("AKSHAT AGRAWAL") from the GetReport rows' `name` field.
    full_name: String,
    /// Current semester number (0 when unknown).
    semester: i64,
    /// Degree/program label (e.g. "B.E. Computer Science & Engineering").
    program: String,
    /// Normalized branch label (e.g. "CSE").
    branch: String,
    /// Cumulative GPA (0.0 when unknown).
    cgpa: f64,
    /// Per-semester SGPA values `(semester, sgpa)`.
    sgpa: Vec<(i64, f64)>,
    /// Prior qualifications (10th, 12th, diploma, degree).
    qualifications: Vec<Value>,
    /// Extra marks rows scraped from HTML tables.
    marks_records: Vec<Value>,
    /// Profile photo as an inline `data:image/...;base64,...` URL.
    avatar_url: String,
}

/// Pull the student's name, semester, program/branch, CGPA/SGPA, qualifications,
/// marks rows, and profile photo out of the CUIMS response.
fn extract_cuims_profile(html: &str, rows: &[Value]) -> CuimsProfile {
    let mut profile = CuimsProfile::default();

    for row in rows {
        let Some(obj) = row.as_object() else { continue };
        if profile.full_name.is_empty() {
            if let Some(name) = obj.get("name").and_then(|v| v.as_str()) {
                let name = name.trim();
                if !name.is_empty() {
                    profile.full_name = name.to_string();
                }
            }
        }
        if profile.semester == 0 {
            if let Some(sem) = json_f64(obj.get("Semester").or_else(|| obj.get("Sem"))) {
                if sem > 0.0 {
                    profile.semester = sem.round() as i64;
                }
            }
        }
        if profile.program.is_empty() {
            for k in ["Program", "ProgramName", "Course", "Branch"] {
                if let Some(val) = obj.get(k).and_then(|v| v.as_str()) {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() {
                        profile.program = trimmed.to_string();
                        break;
                    }
                }
            }
        }
        if profile.cgpa == 0.0 {
            if let Some(c) = json_f64(obj.get("CGPA").or_else(|| obj.get("cgpa"))) {
                if c > 0.0 && c <= 10.0 {
                    profile.cgpa = c;
                }
            }
        }
        if let (Some(sem), Some(sgpa)) = (
            json_f64(obj.get("Semester").or_else(|| obj.get("Sem"))).map(|s| s.round() as i64),
            json_f64(obj.get("SGPA").or_else(|| obj.get("sgpa"))),
        ) {
            if (1..=12).contains(&sem) && sgpa > 0.0 && sgpa <= 10.0 && !profile.sgpa.iter().any(|(s, _)| *s == sem) {
                profile.sgpa.push((sem, sgpa));
            }
        }
    }

    if profile.program.is_empty() {
        profile.program = extract_program_from_html(html);
    }

    // Fallback: first name & UID from the header block (<h6>AKSHAT <small class="uid">26BCS10230</small>).
    let uid_hint = html
        .split("user-profile-link\">")
        .nth(1)
        .and_then(|tail| tail.split("class=\"uid\">").nth(1))
        .and_then(|t| t.split("</").next())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    if profile.full_name.is_empty() {
        if let Some(h6) = html
            .split("user-profile-link\">")
            .nth(1)
            .and_then(|tail| tail.split("<h6>").nth(1))
            .and_then(|t| t.split("</h6>").next())
        {
            let first = h6.split('<').next().unwrap_or("").trim();
            if !first.is_empty() {
                profile.full_name = first.to_string();
            }
        }
    }

    let (html_cgpa, html_sgpa) = extract_cgpa_and_sgpa_from_html(html);
    if profile.cgpa == 0.0 {
        profile.cgpa = html_cgpa;
    }
    for (sem, val) in html_sgpa {
        if !profile.sgpa.iter().any(|(s, _)| *s == sem) {
            profile.sgpa.push((sem, val));
        }
    }
    profile.sgpa.sort_by_key(|(s, _)| *s);
    profile.branch = infer_branch_from_uid_or_program(&uid_hint, &profile.program);
    profile.qualifications = extract_qualifications_from_html(html);
    profile.marks_records = scrape_cuims_dashboard(html)
        .into_iter()
        .filter(|r| r.get("marks").is_some() || r.get("grade").is_some())
        .collect();
    profile.avatar_url = extract_profile_avatar(html);
    profile
}

/// Extract the inline base64 avatar that follows `<div class="user-profile-link">`.
fn extract_profile_avatar(html: &str) -> String {
    let Some(pos) = html.find("user-profile-link\"") else {
        return String::new();
    };
    let tail = &html[pos..];
    let Some(img) = tail.find("src=\"data:image/") else {
        return String::new();
    };
    let rest = &tail[img + "src=\"".len()..];
    let Some(end) = rest.find('"') else {
        return String::new();
    };
    let url = &rest[..end];
    // Guard against a runaway match (avatars are tiny data URLs).
    if url.len() > 2_000_000 {
        return String::new();
    }
    url.to_string()
}

/// Complete the CUIMS login handshake and pull the real attendance report.
///
/// Verified flow (matches the browser, Dec 2026 CUIMS):
/// 1. POST /LandingPage.aspx/ShowLandingPage `{}` — LandingPage.aspx runs this
///    on load; until it runs the session has no menu rights and inner pages
///    redirect to error.html.
/// 2. GET /frmStudentCourseWiseAttendanceSummary.aspx?type=... — embeds
///    `getReport('reportId','sessionId')`.
/// 3. POST .../GetReport `{UID:'..',Session:'..'}` → JSON `{d: "[...]"}` where
///    `d` is a JSON-encoded string of the subject rows.
///
/// Also returns the student's [`CuimsProfile`] (name, semester, avatar) so the
/// caller can persist it for the header and module profiles.
async fn fetch_cuims_attendance(
    session: &reqwest::Client,
    landing_url: &str,
) -> Result<(Vec<Value>, CuimsProfile), String> {
    // 1. Landing handshake (best-effort; log but don't abort on failure).
    let landing_init = format!("{CUIMS_BASE}{CUIMS_LANDING_INIT}");
    match session
        .post(&landing_init)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Referer", landing_url)
        .header("Origin", CUIMS_BASE)
        .body("{}")
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            tracing::info!(
                status = %status,
                body_len = body.len(),
                body_snippet = %body.chars().take(160).collect::<String>(),
                "CUIMS landing init"
            );
        }
        Err(e) => {
            tracing::warn!(error = %e, "CUIMS landing init request failed");
        }
    }

    // 2. Attendance page — session-gated; contains the report ids.
    let attendance_url = format!("{CUIMS_BASE}{CUIMS_ATTENDANCE_PAGE}");
    let resp = session
        .get(&attendance_url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Referer", landing_url)
        .send()
        .await
        .map_err(|e| format!("attendance page request failed: {e}"))?;
    let status = resp.status();
    let final_url = resp.url().as_str().to_string();
    let html = resp
        .text()
        .await
        .map_err(|e| format!("attendance page read failed: {e}"))?;

    // Dump for offline debugging.
    let dump_path = std::env::temp_dir().join("cuims_attendance.html");
    let _ = std::fs::write(&dump_path, &html);

    let (report_id, session_id) = extract_report_meta(&html);
    tracing::info!(
        status = %status,
        final_url = %final_url,
        html_len = html.len(),
        title = %extract_title(&html),
        tr_count = html.matches("<tr").count(),
        has_report_id = !report_id.is_empty(),
        has_session_id = !session_id.is_empty(),
        dump = %dump_path.display(),
        text_snippet = %visible_text_snippet(&html, 300),
        "CUIMS attendance page diagnostics"
    );

    if !status.is_success() {
        return Err(format!("attendance page returned HTTP {}", status.as_u16()));
    }
    if report_id.is_empty() || session_id.is_empty() {
        return Err("attendance page did not contain report ids".to_string());
    }

    // 3. GetReport — answers from the report ids alone (no session cookies
    //    needed), keeping it clear of the session's inner-page throttle.
    let report_url = format!("{CUIMS_BASE}{CUIMS_ATTENDANCE_REPORT}");
    let report_resp = reqwest::Client::new()
        .post(&report_url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Referer", &attendance_url)
        .header("Origin", CUIMS_BASE)
        .body(format!(
            "{{UID:'{}',Session:'{}'}}",
            report_id.replace('\\', "\\\\").replace('\'', "\\'"),
            session_id.replace('\\', "\\\\").replace('\'', "\\'")
        ))
        .send()
        .await
        .map_err(|e| format!("GetReport request failed: {e}"))?;
    let report_status = report_resp.status();
    let report_body = report_resp
        .text()
        .await
        .map_err(|e| format!("GetReport read failed: {e}"))?;

    let rows = unwrap_report_rows(&report_body);
    tracing::info!(
        status = %report_status,
        body_len = report_body.len(),
        rows = rows.len(),
        body_snippet = %report_body.chars().take(300).collect::<String>(),
        "CUIMS GetReport diagnostics"
    );
    if !report_status.is_success() {
        return Err(format!("GetReport returned HTTP {}", report_status.as_u16()));
    }

    let profile = extract_cuims_profile(&html, &rows);
    tracing::info!(
        full_name = %profile.full_name,
        semester = profile.semester,
        has_avatar = !profile.avatar_url.is_empty(),
        avatar_len = profile.avatar_url.len(),
        "CUIMS profile extracted"
    );
    let records = rows.iter().filter_map(normalize_attendance_row).collect();
    Ok((records, profile))
}

pub async fn import(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<ImportRequest>,
) -> Result<Json<ImportResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let snapshot_type = req.snapshot_type.trim().to_string();
    if snapshot_type.is_empty() {
        return Err(ApiError::bad_request("snapshot_type is required"));
    }
    if req.raw_text.trim().is_empty() {
        return Err(ApiError::bad_request("raw_text is required"));
    }

    let existing = find_account(&db, &user_id).await?;
    let account_id = match existing {
        Some((id, _, _, _, _)) => id,
        None => {
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO portal_accounts (id, user_id, portal_name, portal_user_id, sync_status, last_sync_at) \
                 VALUES (?1, ?2, 'CUIMS', '', 'manual', datetime('now'))",
                libsql::params![id.clone(), user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert portal account", e))?;
            id
        }
    };

    // Best-effort parse of pasted CUIMS text into structured records.
    let parsed = parse_pasted(&snapshot_type, &req.raw_text);
    let mut preview = json!({
        "snapshot_type": snapshot_type,
        "source": "paste",
        "parsed_count": parsed.len(),
        "records": parsed,
    });
    match snapshot_type.as_str() {
        "marks" => {
            preview["marks"] = json!(parsed);
        }
        "education" | "qualifications" => {
            preview["qualifications"] = json!(parsed);
        }
        "profile" => {
            let cgpa = parsed.iter().find_map(|r| r.get("cgpa").and_then(|v| v.as_f64())).unwrap_or(0.0);
            let branch = parsed.iter().find_map(|r| r.get("branch").and_then(|v| v.as_str())).unwrap_or("").to_string();
            let program = parsed.iter().find_map(|r| r.get("program").and_then(|v| v.as_str())).unwrap_or("").to_string();
            preview["profile"] = json!({
                "program": program,
                "branch": branch,
                "cgpa": cgpa,
                "records": parsed,
            });
            if !branch.is_empty() {
                let _ = db
                    .execute(
                        "UPDATE users SET branch = ?1, updated_at = datetime('now') WHERE id = ?2 AND TRIM(COALESCE(branch, '')) = ''",
                        libsql::params![branch, user_id.clone()],
                    )
                    .await;
            }
            if cgpa > 0.0 && cgpa <= 10.0 {
                let _ = db
                    .execute(
                        "UPDATE users SET cgpa = ?1, updated_at = datetime('now') WHERE id = ?2 AND (cgpa IS NULL OR cgpa <= 0.0)",
                        libsql::params![cgpa, user_id.clone()],
                    )
                    .await;
            }
        }
        _ => {}
    }
    let parsed_count = parsed.len() as i32;

    let snapshot_id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO portal_snapshots (id, portal_account_id, snapshot_type, payload) VALUES (?1, ?2, ?3, ?4)",
        libsql::params![snapshot_id.clone(), account_id.clone(), snapshot_type, preview.to_string()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert portal snapshot", e))?;

    Ok(Json(ImportResponse {
        snapshot_id,
        parsed_count,
        preview,
    }))
}

/// Best-effort parse of pasted CUIMS text into structured records.
/// Returns a Vec<Value> — callers can render the preview however they like.
fn parse_pasted(snapshot_type: &str, raw_text: &str) -> Vec<Value> {
    let mut records: Vec<Value> = Vec::new();
    for line in raw_text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        // Split on common delimiters (tab, pipe, comma).
        let parts: Vec<&str> = line
            .split(['\t', '|', ','])
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            continue;
        }
        match snapshot_type {
            "attendance" => {
                let subject = parts.first().copied().unwrap_or("").to_string();
                let attendance_pct: f64 = parts
                    .get(1)
                    .and_then(|s| s.trim_end_matches('%').parse().ok())
                    .unwrap_or(0.0);
                let semester = parts.get(2).and_then(|s| extract_first_int(s));
                let mut rec = json!({"subject": subject, "attendance_pct": attendance_pct});
                if let Some(sem) = semester {
                    rec["semester"] = json!(sem);
                }
                records.push(rec);
            }
            "marks" => {
                let course = parts.first().copied().unwrap_or("").to_string();
                let (marks, max_marks) = match parts.get(1) {
                    Some(raw) => match parse_fraction_marks(raw) {
                        Some((got, max_m)) => (got, max_m),
                        None => (raw.trim_end_matches('%').parse::<f64>().unwrap_or(0.0), 100.0),
                    },
                    None => (0.0, 100.0),
                };
                let mut rec = json!({"subject": course, "course": course, "marks": marks, "max_marks": max_marks});
                if let Some(third) = parts.get(2) {
                    if let Some(sem) = extract_first_int(third) {
                        if third.to_ascii_lowercase().contains("sem") || (1..=12).contains(&sem) && third.len() <= 2 {
                            rec["semester"] = json!(sem);
                        } else {
                            rec["grade"] = json!(third);
                        }
                    } else {
                        rec["grade"] = json!(third);
                    }
                }
                if let Some(fourth) = parts.get(3) {
                    if let Some(sem) = extract_first_int(fourth) {
                        rec["semester"] = json!(sem);
                    } else if rec.get("grade").is_none() {
                        rec["grade"] = json!(fourth);
                    }
                }
                records.push(rec);
            }
            "education" | "qualifications" => {
                let exam = parts.first().copied().unwrap_or("").to_string();
                let institution = parts.get(1).copied().unwrap_or("").to_string();
                let year = parts.iter().find_map(|p| {
                    if p.len() == 4 && p.chars().all(|c| c.is_ascii_digit()) {
                        p.parse::<i64>().ok()
                    } else {
                        None
                    }
                });
                let score = parts
                    .iter()
                    .skip(1)
                    .find(|p| {
                        let c = p.trim_end_matches('%').trim();
                        c.parse::<f64>().ok().map(|v| v > 0.0 && v <= 100.0).unwrap_or(false)
                    })
                    .copied()
                    .unwrap_or("")
                    .to_string();
                records.push(json!({
                    "exam": exam,
                    "institution": institution,
                    "year": year,
                    "score": score,
                }));
            }
            "profile" => {
                let lower = line.to_ascii_lowercase();
                if lower.contains("cgpa") {
                    if let Some(val) = parts.iter().find_map(|p| {
                        regex_lite::Regex::new(r"(\d{1,2}(?:\.\d{1,2})?)")
                            .ok()
                            .and_then(|re| re.captures(p)?.get(1)?.as_str().parse::<f64>().ok())
                            .filter(|v| *v > 0.0 && *v <= 10.0)
                    }) {
                        records.push(json!({"cgpa": val}));
                        continue;
                    }
                }
                let program = parts.first().copied().unwrap_or("").to_string();
                let branch = infer_branch_from_uid_or_program("", &program);
                let mut rec = json!({"program": program, "details": line.to_string()});
                if !branch.is_empty() {
                    rec["branch"] = json!(branch);
                }
                records.push(rec);
            }
            "timetable" => {
                records.push(json!({"day": parts.join(" "), "details": line.to_string()}));
            }
            _ => {
                records.push(json!({"semester": parts.first().copied().unwrap_or(""), "details": line.to_string()}));
            }
        }
    }
    records
}

/// GET /portal/snapshot — portal account + most recent snapshots.
pub async fn snapshot(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<SnapshotResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let account = find_account(&db, &user_id).await?.map(
        |(id, portal_name, portal_user_id, sync_status, last_sync_at)| PortalAccountDto {
            id,
            portal_name,
            portal_user_id,
            sync_status,
            last_sync_at,
        },
    );

    let mut snapshots: Vec<SnapshotDto> = Vec::new();
    if let Some(acc) = &account {
        let mut rows = db
            .query(
                "SELECT id, snapshot_type, payload, captured_at FROM portal_snapshots \
                 WHERE portal_account_id = ?1 ORDER BY captured_at DESC, rowid DESC LIMIT 20",
                libsql::params![acc.id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load portal snapshots", e))?;
        while let Some(row) = rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read portal snapshot", e))?
        {
            let raw: String = row.get::<String>(2).unwrap_or_default();
            let payload: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            snapshots.push(SnapshotDto {
                id: row.get::<String>(0).unwrap_or_default(),
                snapshot_type: row.get::<String>(1).unwrap_or_default(),
                payload,
                captured_at: row.get::<String>(3).unwrap_or_default(),
            });
        }
    }

    let credential_health = match &account {
        None => "disconnected".to_string(),
        Some(acc) => match acc.sync_status.as_str() {
            "synced" => "healthy".to_string(),
            "captcha_required" => "captcha_needed".to_string(),
            "manual" => "manual_only".to_string(),
            _ => "idle".to_string(),
        },
    };
    let diff_summary = if snapshots.len() >= 2 {
        let latest_n = snapshots[0]
            .payload
            .get("records")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let prev_n = snapshots[1]
            .payload
            .get("records")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let delta = latest_n as i64 - prev_n as i64;
        if delta == 0 {
            format!("Unchanged since previous sync ({latest_n} records).")
        } else if delta > 0 {
            format!("+{delta} records added since previous sync ({latest_n} total).")
        } else {
            format!("{delta} records since previous sync ({latest_n} total).")
        }
    } else if snapshots.len() == 1 {
        let latest_n = snapshots[0]
            .payload
            .get("records")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        format!("Initial snapshot captured ({latest_n} records).")
    } else {
        "No portal snapshots synced yet.".to_string()
    };

    Ok(Json(SnapshotResponse {
        account,
        snapshots,
        credential_health,
        diff_summary,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_meta_primary_pattern() {
        let html = r#"<script>function load(){ getReport('abc123XYZ==', 'sess-42'); }</script>"#;
        let (rid, sid) = extract_report_meta(html);
        assert_eq!(rid, "abc123XYZ==");
        assert_eq!(sid, "sess-42");
    }

    #[test]
    fn report_meta_fallbacks() {
        let html = r#"<script>GetReport("rid-9"); var s = CurrentSession('CS2026');</script>"#;
        let (rid, sid) = extract_report_meta(html);
        assert_eq!(rid, "rid-9");
        assert_eq!(sid, "CS2026");
    }

    #[test]
    fn unwrap_nested_d_string() {
        let rows = r#"[{"Code":"CSE101","Title":"Data Structures","EligibilityDelivered":"30","EligibilityAttended":"27"}]"#;
        let body = serde_json::json!({ "d": rows }).to_string();
        let out = unwrap_report_rows(&body);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["Code"], "CSE101");
    }

    #[test]
    fn unwrap_result_wrapper_and_empty() {
        let inner = r#"[{"Code":"X","Title":"Y"}]"#;
        let body = serde_json::json!({ "d": { "Result": inner } }).to_string();
        assert_eq!(unwrap_report_rows(&body).len(), 1);
        assert!(unwrap_report_rows(r#"{"d":"No Data Found"}"#).is_empty());
        assert!(unwrap_report_rows("not json").is_empty());
    }

    #[test]
    fn normalize_prefers_eligibility_counts() {
        let row = serde_json::json!({
            "Code": "CSE101",
            "Title": "Data Structures",
            "EligibilityDelivered": "32",
            "EligibilityAttended": "28",
            "Total_Delv": "40",
            "Total_Attd": "20"
        });
        let rec = normalize_attendance_row(&row).unwrap();
        assert_eq!(rec["subject"], "Data Structures");
        assert_eq!(rec["code"], "CSE101");
        assert_eq!(rec["attended"], 28.0);
        assert_eq!(rec["delivered"], 32.0);
        assert_eq!(rec["attendance_pct"], 87.5);
    }

    #[test]
    fn normalize_falls_back_to_totals() {
        let row = serde_json::json!({
            "SubjectCode": "MTH102",
            "Name": "Calculus",
            "TotalDelivered": 40,
            "TotalAttended": 31
        });
        let rec = normalize_attendance_row(&row).unwrap();
        assert_eq!(rec["subject"], "Calculus");
        assert_eq!(rec["code"], "MTH102");
        assert_eq!(rec["attendance_pct"], 77.5);
    }

    #[test]
    fn extract_profile_from_report_rows() {
        let rows = vec![
            serde_json::json!({"name": "AKSHAT AGRAWAL", "Semester": 2, "Title": "Math"}),
            serde_json::json!({"name": "AKSHAT AGRAWAL", "Semester": 2, "Title": "Physics"}),
        ];
        let html = r#"<div class="user-profile-link"> <h6> AKSHAT <small class="uid">26BCS10230</small> </h6> <span><img src="data:image/png;base64,QUJD"></span></div>"#;
        let profile = extract_cuims_profile(html, &rows);
        assert_eq!(profile.full_name, "AKSHAT AGRAWAL");
        assert_eq!(profile.semester, 2);
        assert_eq!(profile.avatar_url, "data:image/png;base64,QUJD");
    }

    #[test]
    fn extract_profile_falls_back_to_header_first_name() {
        let rows: Vec<Value> = vec![];
        let html = r#"<div class="user-profile-link"> <h6> AKSHAT <small class="uid">26BCS10230</small> </h6> <span><img src="data:image/jpeg;base64,WFla"></span></div>"#;
        let profile = extract_cuims_profile(html, &rows);
        assert_eq!(profile.full_name, "AKSHAT");
        assert_eq!(profile.semester, 0);
        assert_eq!(profile.avatar_url, "data:image/jpeg;base64,WFla");
    }

    #[test]
    fn extract_profile_without_markup_is_empty() {
        let profile = extract_cuims_profile("<html></html>", &[]);
        assert!(profile.full_name.is_empty());
        assert_eq!(profile.semester, 0);
        assert!(profile.avatar_url.is_empty());
    }

    #[test]
    fn infer_branch_and_rich_profile_fields() {
        assert_eq!(infer_branch_from_uid_or_program("26BCS10230", ""), "CSE");
        assert_eq!(infer_branch_from_uid_or_program("", "B.E. Electronics & Comm"), "ECE");
        let html = r#"
            <div class="user-profile-link"><h6>AKSHAT <small class="uid">26BCS10230</small></h6></div>
            <p>Program: B.E. Computer Science &amp; Engineering | CGPA: 8.64</p>
            <p>Semester 1 SGPA: 8.50 | Semester 2 SGPA: 8.78</p>
            <table>
              <tr><th>Code</th><th>Subject</th><th>Semester</th><th>Marks</th><th>Grade</th></tr>
              <tr><td>24CSH-101</td><td>C Programming</td><td>1</td><td>18/20</td><td>A</td></tr>
              <tr><td>24SMT-102</td><td>Calculus</td><td>2</td><td>15/20</td><td>B+</td></tr>
            </table>
            <table>
              <tr><th>Qualification</th><th>Board</th><th>Year</th><th>Percentage</th></tr>
              <tr><td>12th Senior Secondary</td><td>CBSE</td><td>2025</td><td>92.4%</td></tr>
              <tr><td>10th Matriculation</td><td>CBSE</td><td>2023</td><td>94.0%</td></tr>
            </table>
        "#;
        let profile = extract_cuims_profile(html, &[]);
        assert_eq!(profile.branch, "CSE");
        assert!((profile.cgpa - 8.64).abs() < 0.01);
        assert_eq!(profile.sgpa, vec![(1, 8.5), (2, 8.78)]);
        assert_eq!(profile.marks_records.len(), 2);
        assert_eq!(profile.marks_records[0]["semester"], 1);
        assert_eq!(profile.marks_records[0]["marks"], 18.0);
        assert_eq!(profile.marks_records[0]["max_marks"], 20.0);
        assert_eq!(profile.qualifications.len(), 2);
        assert_eq!(profile.qualifications[0]["exam"], "12th Senior Secondary");
        assert_eq!(profile.qualifications[0]["year"], 2025);
    }

    #[test]
    fn parse_pasted_marks_and_education() {
        let marks = parse_pasted("marks", "Data Structures | 16/20 | A | Sem 2\nPhysics | 72 | 1");
        assert_eq!(marks.len(), 2);
        assert_eq!(marks[0]["marks"], 16.0);
        assert_eq!(marks[0]["max_marks"], 20.0);
        assert_eq!(marks[0]["grade"], "A");
        assert_eq!(marks[0]["semester"], 2);
        assert_eq!(marks[1]["marks"], 72.0);
        assert_eq!(marks[1]["semester"], 1);

        let edu = parse_pasted("education", "12th | CBSE | 2025 | 91.5%\n10th | CBSE | 2023 | 95%");
        assert_eq!(edu.len(), 2);
        assert_eq!(edu[0]["institution"], "CBSE");
        assert_eq!(edu[0]["year"], 2025);
        assert_eq!(edu[0]["score"], "91.5%");
    }
}
