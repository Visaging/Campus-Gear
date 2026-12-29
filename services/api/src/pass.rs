//! StudentPass module endpoints (Phase G).
//!
//! GET  /pass          -> the user's generated student-benefit cards
//! POST /pass/generate -> create card rows for every catalog benefit
//! POST /pass/claim    -> mark a benefit as claimed

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

struct BenefitDef {
    name: &'static str,
    provider: &'static str,
    category: &'static str,
    claim_url: &'static str,
    description: &'static str,
    valid_months: i32,
}

const BENEFITS: [BenefitDef; 7] = [
    BenefitDef {
        name: "GitHub Student Developer Pack",
        provider: "GitHub",
        category: "Dev Tools",
        claim_url: "https://education.github.com/pack",
        description: "Free GitHub Pro, Copilot, domain names, cloud credits and 100+ dev tools.",
        valid_months: 24,
    },
    BenefitDef {
        name: "JetBrains All Products Pack",
        provider: "JetBrains",
        category: "Dev Tools",
        claim_url: "https://www.jetbrains.com/community/education/#students",
        description: "IntelliJ IDEA, PyCharm, WebStorm and all JetBrains IDEs free while you're a student.",
        valid_months: 12,
    },
    BenefitDef {
        name: "Figma Education Plan",
        provider: "Figma",
        category: "Design",
        claim_url: "https://www.figma.com/education/",
        description: "Figma Professional features free for students and educators.",
        valid_months: 24,
    },
    BenefitDef {
        name: "Notion Plus for Education",
        provider: "Notion",
        category: "Productivity",
        claim_url: "https://www.notion.com/product/notion-for-education",
        description: "Notion Plus plan with unlimited blocks and AI, free with a college email.",
        valid_months: 12,
    },
    BenefitDef {
        name: "Azure for Students",
        provider: "Microsoft",
        category: "Cloud",
        claim_url: "https://azure.microsoft.com/en-us/free/students/",
        description: "$100 in Azure credits plus free developer services, no credit card needed.",
        valid_months: 12,
    },
    BenefitDef {
        name: "Canva Education",
        provider: "Canva",
        category: "Design",
        claim_url: "https://www.canva.com/education/",
        description: "Canva Pro classroom features free for students — posters, decks and resumes.",
        valid_months: 12,
    },
    BenefitDef {
        name: "Autodesk Education Community",
        provider: "Autodesk",
        category: "Design",
        claim_url: "https://www.autodesk.com/education/edu-software/overview",
        description: "Free one-year access to AutoCAD, Fusion 360, Maya and other design tools.",
        valid_months: 12,
    },
];

#[derive(Serialize)]
pub struct PassDto {
    pub id: String,
    pub benefit_name: String,
    pub provider: String,
    pub category: String,
    pub claim_url: String,
    pub description: String,
    pub valid_months: i32,
    pub verified: bool,
    pub is_claimed: bool,
    pub claimed_at: Option<String>,
}

#[derive(Serialize)]
pub struct PassListResponse {
    pub passes: Vec<PassDto>,
    pub total: usize,
    pub claimed_count: usize,
    pub generated: bool,
}

#[derive(Deserialize, Validate)]
pub struct ClaimRequest {
    #[validate(length(min = 1, max = 128, message = "pass_id is required (max 128 characters)"))]
    pub pass_id: String,
}

#[derive(Serialize)]
pub struct ClaimResponse {
    pub pass: PassDto,
}

pub(crate) fn describe(name: &str) -> String {
    BENEFITS
        .iter()
        .find(|b| b.name == name)
        .map(|b| b.description.to_string())
        .unwrap_or_default()
}

fn meta_for(name: &str) -> (&'static str, i32) {
    BENEFITS
        .iter()
        .find(|b| b.name == name)
        .map(|b| (b.category, b.valid_months))
        .unwrap_or(("General", 12))
}

async fn load_passes(db: &DbPool, user_id: &str) -> Result<Vec<PassDto>, ApiError> {
    let mut rows = db
        .query(
            "SELECT id, benefit_name, provider, claim_url, is_claimed, claimed_at FROM passes WHERE user_id = ?1 ORDER BY rowid ASC",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load passes", e))?;

    let has_portal = {
        let mut prows = db
            .query(
                "SELECT 1 FROM portal_accounts WHERE user_id = ?1 AND sync_status = 'synced' LIMIT 1",
                libsql::params![user_id.to_string()],
            )
            .await
            .ok();
        match prows.as_mut() {
            Some(r) => r.next().await.ok().flatten().is_some(),
            None => false,
        }
    };

    let mut out: Vec<PassDto> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read pass row", e))?
    {
        let benefit_name: String = row.get::<String>(1).unwrap_or_default();
        let description = describe(&benefit_name);
        let (category, valid_months) = meta_for(&benefit_name);
        out.push(PassDto {
            id: row.get::<String>(0).unwrap_or_default(),
            description,
            benefit_name,
            provider: row.get::<String>(2).unwrap_or_default(),
            category: category.to_string(),
            claim_url: row.get::<String>(3).unwrap_or_default(),
            valid_months,
            verified: has_portal,
            is_claimed: row.get::<i64>(4).unwrap_or(0) != 0,
            claimed_at: row.get::<String>(5).ok().filter(|s| !s.is_empty()),
        });
    }
    Ok(out)
}

fn list_response(passes: Vec<PassDto>) -> PassListResponse {
    let total = passes.len();
    let claimed_count = passes.iter().filter(|p| p.is_claimed).count();
    let generated = total > 0;
    PassListResponse {
        passes,
        total,
        claimed_count,
        generated,
    }
}

/// GET /pass — the user's benefit cards (empty until generated).
pub async fn list(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<PassListResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let passes = load_passes(&db, &user_id).await?;
    Ok(Json(list_response(passes)))
}

/// POST /pass/generate — make sure every catalog benefit has a card row.
pub async fn generate(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<PassListResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    for b in BENEFITS.iter() {
        let exists = {
            let mut rows = db
                .query(
                    "SELECT 1 FROM passes WHERE user_id = ?1 AND benefit_name = ?2 LIMIT 1",
                    libsql::params![user_id.clone(), b.name.to_string()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to check existing pass", e))?;
            rows.next()
                .await
                .map_err(|e| ApiError::internal("failed to read pass row", e))?
                .is_some()
        };
        if !exists {
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO passes (id, user_id, benefit_name, provider, claim_url, is_claimed) VALUES (?1, ?2, ?3, ?4, ?5, 0)",
                libsql::params![
                    id,
                    user_id.clone(),
                    b.name.to_string(),
                    b.provider.to_string(),
                    b.claim_url.to_string()
                ],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert pass", e))?;
        }
    }

    let passes = load_passes(&db, &user_id).await?;
    Ok(Json(list_response(passes)))
}

/// POST /pass/claim — mark a benefit as claimed.
pub async fn claim(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<ClaimRequest>,
) -> Result<Json<ClaimResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let pass_id = req.pass_id.trim().to_string();
    if pass_id.is_empty() {
        return Err(ApiError::bad_request("pass_id is required"));
    }

    let exists = {
        let mut rows = db
            .query(
                "SELECT 1 FROM passes WHERE id = ?1 AND user_id = ?2 LIMIT 1",
                libsql::params![pass_id.clone(), user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up pass", e))?;
        rows.next()
            .await
            .map_err(|e| ApiError::internal("failed to read pass row", e))?
            .is_some()
    };
    if !exists {
        return Err(ApiError::not_found("pass not found"));
    }

    db.execute(
        "UPDATE passes SET is_claimed = 1, claimed_at = COALESCE(claimed_at, datetime('now')) WHERE id = ?1",
        libsql::params![pass_id.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to claim pass", e))?;

    let pass = {
        let mut rows = db
            .query(
                "SELECT id, benefit_name, provider, claim_url, is_claimed, claimed_at FROM passes WHERE id = ?1 LIMIT 1",
                libsql::params![pass_id],
            )
            .await
            .map_err(|e| ApiError::internal("failed to reload pass", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read pass row", e))?
        {
            Some(row) => {
                let benefit_name: String = row.get::<String>(1).unwrap_or_default();
                let description = describe(&benefit_name);
                let (category, valid_months) = meta_for(&benefit_name);
                PassDto {
                    id: row.get::<String>(0).unwrap_or_default(),
                    description,
                    benefit_name,
                    provider: row.get::<String>(2).unwrap_or_default(),
                    category: category.to_string(),
                    claim_url: row.get::<String>(3).unwrap_or_default(),
                    valid_months,
                    verified: true,
                    is_claimed: row.get::<i64>(4).unwrap_or(0) != 0,
                    claimed_at: row.get::<String>(5).ok().filter(|s| !s.is_empty()),
                }
            }
            None => return Err(ApiError::not_found("pass not found")),
        }
    };

    Ok(Json(ClaimResponse { pass }))
}
