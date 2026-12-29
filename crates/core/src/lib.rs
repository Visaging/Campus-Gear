//! Shared domain models and pure functions for Project Idk.
//! Used by both `services/api` and `services/worker`.
//!
//! Domain modules:
//! - pyq_clustering: PYQ question clustering + likelihood scoring
//! - weightage: topic weightage math (0-100)
//! - streak: attendance/streak scheduling + XP + leveling
//! - grading: viva/mock answer grading against rubrics
//! - gap_analysis: weak/strong topic gap reports + fix plans

pub mod gap_analysis;
pub mod grading;
pub mod pyq_clustering;
pub mod streak;
pub mod weightage;

use serde::{Deserialize, Serialize};
use uuid::Uuid;
use chrono::{DateTime, Utc};

/// Core user profile, shared across all modules.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub name: String,
    pub branch: Option<String>,
    pub year: Option<u32>,
    pub cgpa: Option<f32>,
    pub created_at: DateTime<Utc>,
}

/// A shareable artifact (mock paper, gap report, resume, etc.).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareLink {
    pub slug: String,
    pub share_type: String,
    pub ref_id: Uuid,
    pub owner_id: Uuid,
    pub views: u32,
    pub created_at: DateTime<Utc>,
}

/// Error type for core domain operations.
#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("not found: {0}")]
    NotFound(String),
    #[error("validation: {0}")]
    Validation(String),
    #[error("internal: {0}")]
    Internal(String),
}

pub type CoreResult<T> = Result<T, CoreError>;

/// Placeholder: pure function that will be used by PYQ Oracle clustering.
pub fn placeholder() -> &'static str {
    "core domain ready"
}
