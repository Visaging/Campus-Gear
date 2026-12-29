//! Worker database connection, migrations and shared type aliases.
//!
//! The worker connects to the same libSQL database as the API: a local SQLite
//! file in development (`file:./data/app.db`) or a remote Turso/libSQL database
//! in production (`libsql://...` with `TURSO_AUTH_TOKEN`). The API migrations
//! (001..005) are embedded at compile time and applied on every start so an
//! empty database bootstraps itself and repeated runs stay idempotent.

use libsql::{Builder, Connection};
use std::path::Path;
use std::sync::Arc;

pub type DbPool = Arc<Connection>;
pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Schema migrations, identical to the API's, embedded at compile time.
const MIGRATIONS: [(&str, &str); 5] = [
    ("001_initial", include_str!("../../api/migrations/001_initial.sql")),
    ("002_module_data", include_str!("../../api/migrations/002_module_data.sql")),
    ("003_module_data2", include_str!("../../api/migrations/003_module_data2.sql")),
    ("004_module_data3", include_str!("../../api/migrations/004_module_data3.sql")),
    ("005_worker", include_str!("../../api/migrations/005_worker.sql")),
];

/// Connect using `DATABASE_URL` (default `file:./data/app.db`).
pub async fn connect() -> Result<DbPool, BoxError> {
    let db_url = std::env::var("DATABASE_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| "file:./data/app.db".to_string());
    connect_url(db_url.trim()).await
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

/// Connect to a local or remote libSQL database and ensure the schema exists.
pub async fn connect_url(db_url: &str) -> Result<DbPool, BoxError> {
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
    apply_migrations(&conn).await?;

    tracing::info!(
        database_url = %redact_db_url(db_url),
        kind = if remote { "remote" } else { "local" },
        "worker database ready (schema ensured)"
    );
    Ok(Arc::new(conn))
}

/// Apply all migrations in order (every statement is `CREATE ... IF NOT EXISTS`).
pub async fn apply_migrations(conn: &Connection) -> Result<(), BoxError> {
    for (name, sql) in MIGRATIONS {
        conn.execute_batch(sql)
            .await
            .map_err(|e| format!("migration {name} failed: {e}"))?;
    }
    Ok(())
}
