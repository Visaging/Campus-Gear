//! axum REST API entry point for Project Idk.
//!
//! Phase I: this binary is a thin wrapper — the router lives in the library
//! crate (`src/lib.rs`) so integration tests can build it directly.

use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use api::{build_app, config, db};

/// Initialize tracing. Structured JSON logs are the default (Phase I); set
/// `LOG_FORMAT=pretty` for human-readable logs during development.
fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::new(
        std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()),
    );
    let pretty = std::env::var("LOG_FORMAT")
        .map(|v| v.eq_ignore_ascii_case("pretty"))
        .unwrap_or(false);
    if pretty {
        tracing_subscriber::registry()
            .with(filter)
            .with(tracing_subscriber::fmt::layer())
            .init();
    } else {
        tracing_subscriber::registry()
            .with(filter)
            .with(tracing_subscriber::fmt::layer().json())
            .init();
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    init_tracing();

    // Fail fast in production if required secrets are missing; warn in dev.
    if let Err(problem) = config::validate() {
        tracing::error!("config error: {problem}");
        return Err(format!("invalid configuration: {problem}").into());
    }

    let db_pool = db::connect().await?;
    let app = build_app(db_pool);

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!("API listening on http://0.0.0.0:{port}");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;

    Ok(())
}
