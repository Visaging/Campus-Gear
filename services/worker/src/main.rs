//! Worker entry point for Project Idk.
//!
//! Subcommands:
//!   portal-sync, scrape-opportunities, ocr-pipeline, send-reminders, generate-pdfs
//!
//! The worker connects to the same libSQL database as the API (local file in
//! dev, Turso remote in production) and runs on a schedule via GitHub Actions
//! (`.github/workflows/worker.yml`).
//!
//! Logging defaults to structured JSON (`tracing-subscriber`). Set
//! `LOG_FORMAT=pretty` for human-readable dev output.

mod db;
mod ocr;
mod pdf;
mod portal;
mod reminders;
mod scrapers;
mod util;

use clap::Parser;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use db::BoxError;

#[derive(Parser, Debug)]
#[command(author, version, about = "Project Idk worker", long_about = None)]
struct Args {
    #[command(subcommand)]
    command: Commands,
}

#[derive(clap::Subcommand, Debug)]
enum Commands {
    /// D1 — Sync college portal data (CUIMS best-effort, encrypted credentials)
    PortalSync {
        /// Only sync this user (default: all portal accounts)
        #[arg(long)]
        user_id: Option<String>,
    },
    /// D2 — Scrape opportunities (internshala, linkedin, placement_cell, all)
    ScrapeOpportunities {
        /// Source to scrape: internshala, linkedin, placement_cell, or all
        #[arg(long, default_value = "all")]
        source: String,
    },
    /// D3 — Run OCR pipeline on uploaded papers/syllabi
    OcrPipeline {
        /// Upload status to process: pending (default), failed, processed, any
        #[arg(long, default_value = "pending")]
        status: String,
        /// Maximum number of uploads to process
        #[arg(long)]
        limit: Option<usize>,
    },
    /// D4 — Send push reminders (streaks, events, quests, deadlines)
    SendReminders {
        /// Send reminders due within this many minutes
        #[arg(long, default_value_t = 60)]
        within_minutes: i64,
    },
    /// D5 — Generate PDFs (mock_paper, resume, gap_report, all)
    GeneratePdfs {
        /// PDF kind: mock_paper, resume, gap_report, or all
        #[arg(long, default_value = "all")]
        kind: String,
        /// Maximum number of documents to generate
        #[arg(long)]
        limit: Option<usize>,
    },
}

fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::new(
        std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()),
    );
    let pretty = util::env_or("LOG_FORMAT", "json").eq_ignore_ascii_case("pretty");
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
async fn main() -> Result<(), BoxError> {
    init_tracing();

    let args = Args::parse();
    let db = db::connect().await?;

    match args.command {
        Commands::PortalSync { user_id } => portal::run(&db, user_id.as_deref()).await?,
        Commands::ScrapeOpportunities { source } => scrapers::run(&db, &source).await?,
        Commands::OcrPipeline { status, limit } => ocr::run(&db, &status, limit).await?,
        Commands::SendReminders { within_minutes } => reminders::run(&db, within_minutes).await?,
        Commands::GeneratePdfs { kind, limit } => pdf::run(&db, &kind, limit).await?,
    }

    tracing::info!("worker command completed");
    Ok(())
}
