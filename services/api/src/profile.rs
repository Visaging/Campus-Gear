//! Student profile endpoints (Phase P).
//!
//! `GET /profile` returns the academic profile stored on `users`
//! (branch, year, semester, cgpa, skills). `POST /profile` updates it.
//! Opportunity Radar's profile panel and FirstResume's prefill both read
//! from here, and `semester` is auto-filled from the CUIMS sync.

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

#[derive(Serialize)]
pub struct ProfileDto {
    pub name: String,
    pub email: String,
    pub branch: String,
    pub year: i64,
    pub semester: i64,
    pub cgpa: f64,
    pub skills: String,
}

#[derive(Serialize)]
pub struct ProfileResponse {
    pub profile: ProfileDto,
}

#[derive(Deserialize, Validate)]
pub struct UpdateProfileRequest {
    #[validate(length(max = 60, message = "branch must be at most 60 characters"))]
    pub branch: Option<String>,
    #[validate(range(min = 0, max = 6, message = "year must be between 0 and 6"))]
    pub year: Option<i64>,
    #[validate(range(min = 0, max = 12, message = "semester must be between 0 and 12"))]
    pub semester: Option<i64>,
    #[validate(range(min = 0.0, max = 10.0, message = "cgpa must be between 0 and 10"))]
    pub cgpa: Option<f64>,
    #[validate(length(max = 1000, message = "skills must be at most 1000 characters"))]
    pub skills: Option<String>,
}

async fn load_profile(db: &DbPool, user_id: &str) -> Result<ProfileDto, ApiError> {
    let mut rows = db
        .query(
            "SELECT name, email, branch, year, semester, cgpa, skills FROM users WHERE id = ?1 LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load profile", e))?;
    let row = match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read profile", e))?
    {
        Some(row) => row,
        None => return Err(ApiError::not_found("user not found")),
    };
    Ok(ProfileDto {
        name: row.get::<String>(0).unwrap_or_default(),
        email: row.get::<String>(1).unwrap_or_default(),
        branch: row.get::<String>(2).unwrap_or_default(),
        year: row.get::<i64>(3).unwrap_or(0),
        semester: row.get::<i64>(4).unwrap_or(0),
        cgpa: row.get::<f64>(5).unwrap_or(0.0),
        skills: row.get::<String>(6).unwrap_or_default(),
    })
}

/// GET /profile — current academic profile.
pub async fn get_profile(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ProfileResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)?;
    let profile = load_profile(&db, &user_id).await?;
    Ok(Json(ProfileResponse { profile }))
}

/// POST /profile — partial update; omitted fields keep their stored value.
pub async fn update_profile(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<UpdateProfileRequest>,
) -> Result<Json<ProfileResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)?;
    validate_body(&req)?;
    let current = load_profile(&db, &user_id).await?;

    let branch = req
        .branch
        .map(|value| value.trim().to_string())
        .unwrap_or(current.branch);
    let year = req.year.unwrap_or(current.year);
    let semester = req.semester.unwrap_or(current.semester);
    let cgpa = req.cgpa.unwrap_or(current.cgpa);
    let skills = req
        .skills
        .map(|value| value.trim().to_string())
        .unwrap_or(current.skills);

    db.execute(
        "UPDATE users SET branch = ?1, year = ?2, semester = ?3, cgpa = ?4, skills = ?5, updated_at = datetime('now') WHERE id = ?6",
        libsql::params![branch, year, semester, cgpa, skills, user_id.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to update profile", e))?;

    let profile = load_profile(&db, &user_id).await?;
    Ok(Json(ProfileResponse { profile }))
}
