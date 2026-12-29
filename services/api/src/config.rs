//! Environment-based configuration + secret handling (Phase I).
//!
//! Secrets come from env vars with dev-only fallbacks so local development and
//! tests work with zero setup. When `IDK_ENV=production` (or `APP_ENV` /
//! `ENVIRONMENT`) is set, missing or malformed secrets cause a hard startup
//! failure instead of silently falling back — fail fast, never ship dev keys.

use std::sync::OnceLock;

const JWT_SECRET_ENV: &str = "JWT_SECRET";
const PORTAL_CRED_KEY_ENV: &str = "PORTAL_CRED_KEY";
const DATABASE_URL_ENV: &str = "DATABASE_URL";
const TURSO_AUTH_TOKEN_ENV: &str = "TURSO_AUTH_TOKEN";
const LIBSQL_AUTH_TOKEN_ENV: &str = "LIBSQL_AUTH_TOKEN";

/// Dev-only fallback JWT signing secret. NEVER use in production.
const DEV_JWT_SECRET: &[u8] = b"dev-secret-change-in-production";

/// Dev-only fallback portal credential key. Exactly 32 bytes for ChaCha20Poly1305.
const DEV_PORTAL_CRED_KEY: [u8; 32] = *b"dev-portal-cred-key-do-not-use!!";

/// True when running with `IDK_ENV=production`, `APP_ENV=production`, etc.
pub fn is_production() -> bool {
    ["IDK_ENV", "APP_ENV", "ENVIRONMENT"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .any(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "production" | "prod"))
}

/// Signing/verifying secret for JWTs (HS256). Reads `JWT_SECRET` once.
///
/// In production a missing secret panics (after `validate()` this is
/// unreachable); in dev it logs a warning and falls back to the dev secret.
pub fn jwt_secret() -> &'static [u8] {
    static SECRET: OnceLock<Vec<u8>> = OnceLock::new();
    SECRET.get_or_init(|| match std::env::var(JWT_SECRET_ENV) {
        Ok(v) if !v.trim().is_empty() => v.into_bytes(),
        _ if is_production() => {
            panic!("{JWT_SECRET_ENV} must be set when running in production")
        }
        _ => {
            tracing::warn!(
                "{JWT_SECRET_ENV} is not set — using insecure dev fallback (do not use in production)"
            );
            DEV_JWT_SECRET.to_vec()
        }
    })
}

/// 32-byte key for portal credential encryption. Reads `PORTAL_CRED_KEY` once.
///
/// Accepts 64 hex chars (with or without `0x`) or a raw 32-byte string.
/// In production a missing/invalid key panics; in dev it warns and falls back.
pub fn portal_cred_key() -> [u8; 32] {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    *KEY.get_or_init(|| {
        if let Ok(raw) = std::env::var(PORTAL_CRED_KEY_ENV) {
            let trimmed = raw.trim();
            let trimmed = trimmed.strip_prefix("0x").unwrap_or(trimmed);
            let decoded = hex::decode(trimmed).unwrap_or_else(|_| trimmed.as_bytes().to_vec());
            if let Ok(key) = <[u8; 32]>::try_from(decoded.as_slice()) {
                return key;
            }
            if is_production() {
                panic!(
                    "{PORTAL_CRED_KEY_ENV} must be 32 bytes (64 hex chars or a raw 32-byte value)"
                );
            }
            tracing::warn!(
                "{PORTAL_CRED_KEY_ENV} is not 32 bytes — using insecure dev fallback (do not use in production)"
            );
        } else if is_production() {
            panic!("{PORTAL_CRED_KEY_ENV} must be set when running in production");
        } else {
            tracing::warn!(
                "{PORTAL_CRED_KEY_ENV} is not set — using insecure dev fallback (do not use in production)"
            );
        }
        DEV_PORTAL_CRED_KEY
    })
}

/// Production database checks: `DATABASE_URL` must be set explicitly so a
/// missing value on Render cannot silently fall back to an ephemeral local
/// SQLite file, and remote libSQL URLs need an auth token.
fn database_problems(
    database_url: Option<&str>,
    turso_token: Option<&str>,
    libsql_token: Option<&str>,
) -> Vec<String> {
    let mut problems = Vec::new();
    let Some(url) = database_url.map(str::trim).filter(|v| !v.is_empty()) else {
        problems.push(format!(
            "{DATABASE_URL_ENV} is not set or empty (use libsql://<db>.turso.io on Render, or set file:./data/app.db explicitly)"
        ));
        return problems;
    };
    if crate::db::is_remote_url(url) {
        let has_token = [turso_token, libsql_token]
            .into_iter()
            .flatten()
            .any(|t| !t.trim().is_empty());
        if !has_token {
            problems.push(format!(
                "{DATABASE_URL_ENV} points at a remote libSQL server but neither {TURSO_AUTH_TOKEN_ENV} nor {LIBSQL_AUTH_TOKEN_ENV} is set"
            ));
        }
    }
    problems
}

/// Validate configuration at startup.
///
/// - Production: requires valid `JWT_SECRET` and `PORTAL_CRED_KEY`, an explicit
///   `DATABASE_URL` (plus an auth token when it points at remote libSQL), and
///   returns an `Err` describing every problem (main exits non-zero).
/// - Development: emits the one-time warnings via `jwt_secret()` /
///   `portal_cred_key()` and returns `Ok`.
pub fn validate() -> Result<(), String> {
    if !is_production() {
        // Trigger the dev-fallback warnings once at startup.
        let _ = jwt_secret();
        let _ = portal_cred_key();
        tracing::info!("config: development mode (IDK_ENV not set to production)");
        return Ok(());
    }

    let mut problems: Vec<String> = Vec::new();

    match std::env::var(JWT_SECRET_ENV) {
        Ok(v) if !v.trim().is_empty() => {}
        _ => problems.push(format!("{JWT_SECRET_ENV} is not set or empty")),
    }

    match std::env::var(PORTAL_CRED_KEY_ENV) {
        Ok(v) if !v.trim().is_empty() => {
            let trimmed = v.trim();
            let trimmed = trimmed.strip_prefix("0x").unwrap_or(trimmed);
            let decoded = hex::decode(trimmed).unwrap_or_else(|_| trimmed.as_bytes().to_vec());
            if decoded.len() != 32 {
                problems.push(format!(
                    "{PORTAL_CRED_KEY_ENV} must decode to 32 bytes (got {})",
                    decoded.len()
                ));
            }
        }
        _ => problems.push(format!("{PORTAL_CRED_KEY_ENV} is not set or empty")),
    }

    problems.extend(database_problems(
        std::env::var(DATABASE_URL_ENV).ok().as_deref(),
        std::env::var(TURSO_AUTH_TOKEN_ENV).ok().as_deref(),
        std::env::var(LIBSQL_AUTH_TOKEN_ENV).ok().as_deref(),
    ));

    if problems.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "invalid production configuration: {} — set these env vars before starting",
            problems.join("; ")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_database_requires_explicit_url() {
        assert!(!database_problems(None, None, None).is_empty());
        assert!(!database_problems(Some("  "), Some("token"), None).is_empty());
        assert!(database_problems(Some("file:./data/app.db"), None, None).is_empty());
    }

    #[test]
    fn production_remote_database_requires_auth_token() {
        let url = Some("libsql://campusgear.turso.io");
        assert!(!database_problems(url, None, None).is_empty());
        assert!(!database_problems(url, Some("  "), None).is_empty());
        assert!(database_problems(url, Some("token"), None).is_empty());
        assert!(database_problems(url, None, Some("token")).is_empty());
    }
}
