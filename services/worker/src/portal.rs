//! D1 — Portal sync (CUIMS adapter, best-effort — CAPTCHA blocks full automation).
//!
//! Walks every connected portal account (or a single user with `--user-id`),
//! decrypts the stored credentials, attempts the adapter, writes a
//! `portal_snapshots` row and records the outcome on the account
//! (`sync_status` + `last_sync_at` + `updated_at`).
//!
//! CUIMS blocks automated logins with a CAPTCHA, so the adapter records a
//! `captcha_required` snapshot and sync status; students use the manual
//! importer / marks entry until the portal exposes an API.

use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Key, Nonce,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::db::{BoxError, DbPool};

/// Internal marks snapshot from CUIMS.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct CuiMarks {
    pub subject_code: String,
    pub subject_name: String,
    pub internal_marks: Option<f32>,
    pub max_marks: Option<f32>,
    pub attendance_pct: Option<f32>,
}

#[derive(Debug, Clone)]
struct PortalAccount {
    id: String,
    user_id: String,
    portal_user_id: String,
    encrypted_creds: String,
}

/// Entry point for `portal-sync [--user-id <id>]`.
pub async fn run(db: &DbPool, user_filter: Option<&str>) -> Result<(), BoxError> {
    let accounts = load_accounts(db, user_filter).await?;
    if accounts.is_empty() {
        tracing::info!(user_filter = ?user_filter, "portal-sync: no connected portal accounts");
        return Ok(());
    }

    let total = accounts.len();
    let mut synced = 0usize;
    let mut captcha_required = 0usize;
    let mut failed = 0usize;

    for account in accounts {
        match sync_account(db, &account).await {
            Ok("synced") => synced += 1,
            Ok("captcha_required") => captcha_required += 1,
            Ok(_) => failed += 1,
            Err(e) => {
                failed += 1;
                tracing::warn!(
                    portal_account_id = %account.id,
                    user_id = %account.user_id,
                    error = %e,
                    "portal-sync: account sync failed"
                );
                // Best effort: record the failure without masking the loop.
                let _ = set_sync_state(db, &account.id, "error").await;
            }
        }
    }

    tracing::info!(
        total,
        synced,
        captcha_required,
        failed,
        "portal-sync: completed"
    );
    Ok(())
}

async fn load_accounts(
    db: &DbPool,
    user_filter: Option<&str>,
) -> Result<Vec<PortalAccount>, BoxError> {
    let (sql, params): (&str, Vec<libsql::Value>) = match user_filter {
        Some(user_id) => (
            "SELECT id, user_id, portal_user_id, encrypted_creds FROM portal_accounts WHERE user_id = ?1 ORDER BY rowid ASC",
            vec![libsql::Value::Text(user_id.to_string())],
        ),
        None => (
            "SELECT id, user_id, portal_user_id, encrypted_creds FROM portal_accounts ORDER BY rowid ASC",
            Vec::new(),
        ),
    };

    let mut rows = db.query(sql, params).await?;
    let mut accounts = Vec::new();
    while let Some(row) = rows.next().await? {
        accounts.push(PortalAccount {
            id: row.get::<String>(0).unwrap_or_default(),
            user_id: row.get::<String>(1).unwrap_or_default(),
            portal_user_id: row.get::<String>(2).unwrap_or_default(),
            encrypted_creds: row.get::<String>(3).unwrap_or_default(),
        });
    }
    Ok(accounts)
}

/// Attempts one account. Returns the resulting `sync_status`
/// (`synced` | `captcha_required` | `error`) on success.
async fn sync_account(db: &DbPool, account: &PortalAccount) -> Result<&'static str, BoxError> {
    let password = if account.encrypted_creds.is_empty() {
        None
    } else {
        match decrypt_cred(&account.encrypted_creds) {
            Ok(p) => Some(p),
            Err(e) => {
                tracing::warn!(
                    portal_account_id = %account.id,
                    error = %e,
                    "portal-sync: failed to decrypt stored credentials"
                );
                None
            }
        }
    };

    match scrape_cuims(&account.portal_user_id, password.as_deref()).await {
        Ok(marks) => {
            insert_portal_snapshot(
                db,
                &account.id,
                "attendance",
                &serde_json::to_value(&marks)?,
            )
            .await?;
            set_sync_state(db, &account.id, "synced").await?;
            tracing::info!(
                portal_account_id = %account.id,
                user_id = %account.user_id,
                subjects = marks.len(),
                "portal-sync: snapshot stored"
            );
            Ok("synced")
        }
        Err(e) => {
            let message = e.to_string();
            insert_portal_snapshot(
                db,
                &account.id,
                "attendance",
                &json!({
                    "error": message,
                    "automated": false,
                    "captcha_required": true,
                }),
            )
            .await?;
            let captcha = message.to_ascii_lowercase().contains("captcha");
            let status = if captcha { "captcha_required" } else { "error" };
            set_sync_state(db, &account.id, status).await?;
            tracing::warn!(
                portal_account_id = %account.id,
                user_id = %account.user_id,
                sync_status = status,
                error = %message,
                "portal-sync: automated scrape unavailable — manual entry required"
            );
            Ok(status)
        }
    }
}

/// Best-effort CUIMS scrape. Attempts the two-step CUIMS login flow up to the
/// CAPTCHA screen. Since the worker runs unattended, it cannot supply the
/// CAPTCHA code — it returns an error tagged `captcha_required` so the caller
/// (API /portal/attempt-sync) knows to route the user through the CAPTCHA UI.
async fn scrape_cuims(
    portal_user_id: &str,
    _password: Option<&str>,
) -> Result<Vec<CuiMarks>, BoxError> {
    use reqwest::cookie::Jar;
    use std::sync::Arc;

    static CUIMS_JAR: once_cell::sync::Lazy<Arc<Jar>> =
        once_cell::sync::Lazy::new(|| Arc::new(Jar::default()));

    let client = reqwest::Client::builder()
        .cookie_provider(CUIMS_JAR.clone())
        .build()?;

    // Step 1: GET the login page to obtain __VIEWSTATE.
    let login_page = client
        .get("https://students.cuchd.in/Login.aspx")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .send()
        .await?;

    let login_html = login_page.text().await?;
    let viewstate = extract_viewstate(&login_html)
        .ok_or_else(|| "could not find __VIEWSTATE on CUIMS login page".to_string())?;

    // Step 2: POST the User ID to advance to the password + CAPTCHA screen.
    let step2_resp = client
        .post("https://students.cuchd.in/Login.aspx")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(format!(
            "__VIEWSTATE={}&txtUserId={}&btnNext=NEXT",
            urlencode(&viewstate),
            urlencode(portal_user_id)
        ))
        .send()
        .await?;

    let step2_html = step2_resp.text().await?;

    // If we land on a page with a CAPTCHA textbox, automation is blocked.
    if step2_html.contains("txtcaptcha") || step2_html.contains("GenerateCaptcha") {
        return Err("captcha_required: CUIMS requires a CAPTCHA code to proceed — use the CAPTCHA sync flow".into());
    }

    // If we somehow reached the dashboard without CAPTCHA, try to scrape it.
    scrape_cuims_dashboard(&step2_html)
}

/// Extract __VIEWSTATE from an ASP.NET WebForms page HTML.
fn extract_viewstate(html: &str) -> Option<String> {
    let re = regex_lite::Regex::new(r#"name="__VIEWSTATE"[^>]*value="([^"]*)""#).ok()?;
    re.captures(html)?.get(1).map(|m| m.as_str().to_string())
}

/// Tiny URL-encode for form body values.
fn urlencode(s: &str) -> String {
    s.chars()
        .flat_map(|c| match c {
            ' ' => "%20".chars().collect::<Vec<_>>(),
            '&' => "%26".chars().collect::<Vec<_>>(),
            '=' => "%3D".chars().collect::<Vec<_>>(),
            '+' => "%2B".chars().collect::<Vec<_>>(),
            '#' => "%23".chars().collect::<Vec<_>>(),
            c if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~') => {
                vec![c]
            }
            c => format!("{c}").chars().collect::<Vec<_>>(),
        })
        .collect()
}

/// Scrape attendance/marks data from the CUIMS dashboard HTML.
/// Best-effort: looks for subject rows with marks/attendance patterns.
fn scrape_cuims_dashboard(html: &str) -> Result<Vec<CuiMarks>, BoxError> {
    use scraper::{Html, Selector};

    let document = Html::parse_document(html);
    let mut records: Vec<CuiMarks> = Vec::new();

    let row_sel = Selector::parse("tr").unwrap();
    for row in document.select(&row_sel) {
        let cells: Vec<String> = row
            .select(&Selector::parse("td, th").unwrap())
            .map(|c| c.text().collect::<Vec<_>>().join(" ").trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        if cells.len() >= 3 {
            let subject_code = cells[0].clone();
            let subject_name = cells.get(1).cloned().unwrap_or_default();
            let internal_marks = cells.get(2).and_then(|s| s.trim().parse::<f32>().ok());
            let max_marks = cells.get(3).and_then(|s| s.trim().parse::<f32>().ok());
            let attendance_pct = cells.get(4).and_then(|s| s.trim().parse::<f32>().ok());

            records.push(CuiMarks {
                subject_code,
                subject_name,
                internal_marks,
                max_marks,
                attendance_pct,
            });
        }
    }

    Ok(records)
}

/// Insert a portal snapshot record.
async fn insert_portal_snapshot(
    db: &DbPool,
    portal_account_id: &str,
    snapshot_type: &str,
    data: &serde_json::Value,
) -> Result<(), BoxError> {
    let snapshot_id = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO portal_snapshots (id, portal_account_id, snapshot_type, payload, captured_at) VALUES (?1, ?2, ?3, ?4, datetime('now'))",
        libsql::params![
            snapshot_id,
            portal_account_id.to_string(),
            snapshot_type.to_string(),
            data.to_string()
        ],
    )
    .await?;
    Ok(())
}

/// Record the sync outcome on the portal account.
async fn set_sync_state(db: &DbPool, account_id: &str, status: &str) -> Result<(), BoxError> {
    db.execute(
        "UPDATE portal_accounts SET sync_status = ?1, last_sync_at = datetime('now'), updated_at = datetime('now') WHERE id = ?2",
        libsql::params![status.to_string(), account_id.to_string()],
    )
    .await?;
    Ok(())
}

/// 32-byte portal credential key from `PORTAL_CRED_KEY` (64 hex chars or raw
/// 32 bytes). Falls back to the API's dev key outside production.
fn portal_cred_key() -> [u8; 32] {
    if let Ok(raw) = std::env::var("PORTAL_CRED_KEY") {
        let trimmed = raw.trim();
        let trimmed = trimmed.strip_prefix("0x").unwrap_or(trimmed);
        let decoded = hex::decode(trimmed).unwrap_or_else(|_| trimmed.as_bytes().to_vec());
        if let Ok(key) = <[u8; 32]>::try_from(decoded.as_slice()) {
            return key;
        }
        tracing::warn!("PORTAL_CRED_KEY is not 32 bytes — using dev fallback key");
    }
    // Dev fallback — NOT for production. Exactly 32 bytes, matches the API.
    *b"dev-portal-cred-key-do-not-use!!"
}

/// Decrypt hex(nonce || ciphertext) back to the plaintext password.
fn decrypt_cred(encoded: &str) -> Result<String, BoxError> {
    let raw = hex::decode(encoded).map_err(|_e| "invalid stored credentials".to_string())?;
    if raw.len() < 12 {
        return Err("invalid stored credentials".into());
    }
    let (nonce_bytes, ciphertext) = raw.split_at(12);
    let nonce_arr: [u8; 12] = nonce_bytes
        .try_into()
        .map_err(|_| "invalid stored credentials".to_string())?;
    let nonce = Nonce::from(nonce_arr);
    let key = Key::from(portal_cred_key());
    let cipher = ChaCha20Poly1305::new(&key);
    let plaintext = cipher.decrypt(&nonce, ciphertext)?;
    Ok(String::from_utf8_lossy(&plaintext).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decrypt_cred_roundtrips_api_format() {
        let key = Key::from(portal_cred_key());
        let cipher = ChaCha20Poly1305::new(&key);
        let nonce_bytes = [7u8; 12];
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = cipher
            .encrypt(&nonce, b"hunter2".as_slice())
            .expect("encrypt");
        let mut stored = nonce_bytes.to_vec();
        stored.extend_from_slice(&ciphertext);
        let hexed = hex::encode(stored);
        assert_eq!(decrypt_cred(&hexed).unwrap(), "hunter2");
    }

    #[test]
    fn decrypt_cred_rejects_garbage() {
        assert!(decrypt_cred("").is_err());
        assert!(decrypt_cred("zzzz").is_err());
        assert!(decrypt_cred("00112233445566778899aabb").is_err());
    }
}
