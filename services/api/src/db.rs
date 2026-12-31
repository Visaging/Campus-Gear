//! Database connection + startup migrations.
//! Connects to libSQL (local SQLite file in dev, Turso in cloud).
//! All migrations are idempotent (`CREATE ... IF NOT EXISTS`) and are applied
//! automatically on startup, so a fresh `data/app.db` always has the full schema.

use libsql::{Builder, Connection};
use std::path::Path;
use std::sync::Arc;

pub type DbError = Box<dyn std::error::Error + Send + Sync>;
pub type DbPool = Arc<Connection>;

/// Full initial schema. Applied on every startup — safe because every
/// statement is `CREATE TABLE/INDEX IF NOT EXISTS`.
const MIGRATION_001: &str = include_str!("../migrations/001_initial.sql");

/// Phase G module data tables (also idempotent).
const MIGRATION_002: &str = include_str!("../migrations/002_module_data.sql");

/// Phase G part 2 module data tables (VivaBot / ToastTech / ShellQuest).
const MIGRATION_003: &str = include_str!("../migrations/003_module_data2.sql");

/// Phase G part 3 module data tables (FirstResume / BuildSprint / indexes).
const MIGRATION_004: &str = include_str!("../migrations/004_module_data3.sql");

/// Phase D worker support tables (file_uploads / reminder_log / generated_pdfs).
const MIGRATION_005: &str = include_str!("../migrations/005_worker.sql");

/// Phase P profile/identity columns (documented in 006_profile.sql; applied
/// with PRAGMA-guarded ALTERs below because ADD COLUMN is not idempotent).
const MIGRATION_006: &str = include_str!("../migrations/006_profile.sql");

/// ShellQuest generated quests (hybrid curated + LLM-generated questions).
const MIGRATION_008: &str = include_str!("../migrations/008_shellquest_generated.sql");

/// Streak per-day check-in history (activity calendar).
const MIGRATION_009: &str = include_str!("../migrations/009_streak_checkins.sql");

/// PYQ batch upload — file metadata on pyq_papers; topic match confidence and
/// out-of-syllabus flag on questions.
const MIGRATION_010: &str = include_str!("../migrations/010_pyq_batch.sql");

pub async fn connect() -> Result<DbPool, DbError> {
    let db_url = std::env::var("DATABASE_URL")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "file:./data/app.db".to_string());
    connect_url(&db_url).await
}

/// True when the URL points at a remote libSQL/Turso server.
pub fn is_remote_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("libsql://")
        || lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("wss://")
        || lower.starts_with("ws://")
}

/// Strip credentials from a database URL before logging it.
pub fn redact_db_url(url: &str) -> String {
    if let Some(scheme_end) = url.find("://") {
        let rest = &url[scheme_end + 3..];
        if let Some(at) = rest.find('@') {
            return format!("{}://***@{}", &url[..scheme_end], &rest[at + 1..]);
        }
    }
    url.to_string()
}

/// Connect to an explicit database URL and apply all migrations.
/// Used by [`connect`] and by integration tests (isolated temp DBs).
///
/// Local URLs (`file:...`, plain paths) use `Builder::new_local`; remote
/// Turso/libSQL URLs use `Builder::new_remote` with `TURSO_AUTH_TOKEN`
/// (falling back to `LIBSQL_AUTH_TOKEN`).
pub async fn connect_url(db_url: &str) -> Result<DbPool, DbError> {
    let db_url = db_url.trim();
    let remote = is_remote_url(db_url);
    let db = if remote {
        let token = std::env::var("TURSO_AUTH_TOKEN")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .or_else(|| {
                std::env::var("LIBSQL_AUTH_TOKEN")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
            })
            .unwrap_or_default();
        if token.is_empty() {
            tracing::warn!("remote libSQL URL configured but TURSO_AUTH_TOKEN is empty");
        }
        Builder::new_remote(db_url.to_string(), token)
            .build()
            .await
            .map_err(|e| format!("failed to connect to remote libSQL: {e}"))?
    } else {
        // Make sure the parent directory of a local file DB exists.
        if let Some(path) = db_url.strip_prefix("file:") {
            if let Some(parent) = Path::new(path).parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent)
                        .map_err(|e| format!("failed to create database directory: {e}"))?;
                }
            }
        }
        Builder::new_local(db_url)
            .build()
            .await
            .map_err(|e| format!("failed to open local database: {e}"))?
    };
    let conn = db
        .connect()
        .map_err(|e| format!("failed to open database connection: {e}"))?;

    // Apply schema migrations (idempotent).
    conn.execute_batch(MIGRATION_001).await?;
    conn.execute_batch(MIGRATION_002).await?;
    conn.execute_batch(MIGRATION_003).await?;
    conn.execute_batch(MIGRATION_004).await?;
    conn.execute_batch(MIGRATION_005).await?;
    conn.execute_batch(MIGRATION_006).await?;

    // Phase P — new columns on existing tables. `ensure_column` checks
    // PRAGMA table_info first so restarts stay idempotent.
    ensure_column(&conn, "users", "semester", "INTEGER NOT NULL DEFAULT 0").await?;
    ensure_column(&conn, "portal_accounts", "full_name", "TEXT NOT NULL DEFAULT ''").await?;
    ensure_column(&conn, "portal_accounts", "avatar_url", "TEXT NOT NULL DEFAULT ''").await?;

    // Streak gamification — claimed_perks & freeze_tokens columns.
    ensure_column(&conn, "streaks", "claimed_perks", "TEXT NOT NULL DEFAULT ''").await?;
    ensure_column(&conn, "streaks", "freeze_tokens", "INTEGER NOT NULL DEFAULT 0").await?;
    // BuildSprint verification proof hash & FirstResume template & GigStart bookmark columns.
    ensure_column(&conn, "sprint_logs", "proof_hash", "TEXT NOT NULL DEFAULT ''").await?;
    ensure_column(&conn, "resume_docs", "template", "TEXT NOT NULL DEFAULT 'classic'").await?;
    ensure_column(&conn, "gig_profiles", "is_bookmarked", "INTEGER NOT NULL DEFAULT 0").await?;

    // ShellQuest generated quests (008). Older databases have a legacy `quests`
    // table from 001 — upgrade its columns first so the indexes in 008 apply.
    // Existing rows default to source = 'legacy' so they never surface as
    // generated quests.
    if table_exists(&conn, "quests").await? {
        ensure_column(&conn, "quests", "track", "TEXT NOT NULL DEFAULT ''").await?;
        ensure_column(&conn, "quests", "prompt", "TEXT NOT NULL DEFAULT ''").await?;
        ensure_column(&conn, "quests", "hint", "TEXT").await?;
        ensure_column(&conn, "quests", "level", "INTEGER NOT NULL DEFAULT 1").await?;
        ensure_column(&conn, "quests", "source", "TEXT NOT NULL DEFAULT 'legacy'").await?;
    }
    conn.execute_batch(MIGRATION_008).await?;
    conn.execute_batch(MIGRATION_009).await?;

    // PYQ batch upload columns — idempotent via ensure_column (PRAGMA-guarded).
    ensure_column(&conn, "pyq_papers", "file_name", "TEXT").await?;
    ensure_column(&conn, "pyq_papers", "file_type", "TEXT").await?;
    ensure_column(&conn, "questions", "topic_match_confidence", "REAL DEFAULT 1.0").await?;
    ensure_column(&conn, "questions", "out_of_syllabus", "INTEGER DEFAULT 0").await?;

    // Indexes are already IF NOT EXISTS in migration 010, safe to re-run.
    conn.execute_batch(MIGRATION_010).await?;

    tracing::info!(
        database_url = %redact_db_url(db_url),
        kind = if remote { "remote" } else { "local" },
        "database ready (schema ensured)"
    );

    Ok(Arc::new(conn))
}

/// Add a column only if it is missing from `table` (safe to call on every boot).
async fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    ddl: &str,
) -> Result<(), DbError> {
    let mut rows = conn
        .query(&format!("PRAGMA table_info({})", table), ())
        .await?;
    while let Some(row) = rows.next().await? {
        let name: String = row.get::<String>(1).unwrap_or_default();
        if name == column {
            return Ok(());
        }
    }
    conn.execute(
        &format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, ddl),
        (),
    )
    .await?;
    Ok(())
}

/// True when `table` already exists in the connected database.
async fn table_exists(conn: &Connection, table: &str) -> Result<bool, DbError> {
    let mut rows = conn
        .query(&format!("PRAGMA table_info({})", table), ())
        .await?;
    Ok(rows.next().await?.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_remote_libsql_urls() {
        assert!(is_remote_url("libsql://idk.turso.io"));
        assert!(is_remote_url("https://idk.turso.io"));
        assert!(is_remote_url("wss://example.com"));
        assert!(!is_remote_url("file:./data/app.db"));
        assert!(!is_remote_url("./data/app.db"));
    }

    #[test]
    fn redacts_credentials_in_database_url() {
        assert_eq!(
            redact_db_url("libsql://user:secret@idk.turso.io"),
            "libsql://***@idk.turso.io"
        );
        assert_eq!(
            redact_db_url("file:./data/app.db"),
            "file:./data/app.db"
        );
    }
}
