//! Authentication handlers (register, login, me).

use axum::{
    extract::State,
    http::{header, HeaderMap},
    response::Json,
};
use bcrypt::{hash, verify, DEFAULT_COST};
use chrono::{Utc, Duration};
use jsonwebtoken::{encode, decode, EncodingKey, DecodingKey, Header, Validation};
use rand::Rng;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::config::jwt_secret;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

#[derive(Deserialize, Validate)]
pub struct RegisterRequest {
    #[validate(
        length(min = 1, max = 254, message = "a valid email address is required"),
        email(message = "a valid email address is required")
    )]
    pub email: String,
    #[validate(length(min = 6, message = "password must be at least 6 characters"))]
    pub password: String,
    #[validate(length(min = 1, max = 100, message = "name is required (max 100 characters)"))]
    pub name: String,
}

#[derive(Serialize)]
pub struct RegisterResponse {
    pub user_id: String,
}

#[derive(Deserialize, Validate)]
pub struct LoginRequest {
    #[validate(length(min = 1, max = 254, message = "email and password are required"))]
    pub email: String,
    #[validate(length(min = 1, message = "email and password are required"))]
    pub password: String,
}

#[derive(Serialize)]
pub struct LoginResponse {
    pub access_token: String,
    pub refresh_token: String,
}

#[derive(Serialize, Deserialize)]
pub struct MeResponse {
    pub id: String,
    pub email: String,
    pub name: String,
    /// CUIMS user id linked to this account ("" when not linked).
    #[serde(default)]
    pub portal_user_id: String,
    /// Full name scraped from CUIMS ("" until the first portal sync).
    #[serde(default)]
    pub full_name: String,
    /// CUIMS profile photo as an inline data URL ("" until the first sync).
    #[serde(default)]
    pub avatar_url: String,
}

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    exp: i64,
}

fn make_token(user_id: &str) -> Result<String, jsonwebtoken::errors::Error> {
    let exp = (Utc::now() + Duration::days(7)).timestamp();
    let claims = Claims { sub: user_id.to_string(), exp };
    encode(&Header::default(), &claims, &EncodingKey::from_secret(jwt_secret()))
}

pub async fn register(
    State(db): State<DbPool>,
    Json(req): Json<RegisterRequest>,
) -> Result<Json<RegisterResponse>, ApiError> {
    let email = req.email.trim().to_string();
    let name = req.name.trim().to_string();

    validate_body(&RegisterRequest {
        email: email.clone(),
        password: req.password.clone(),
        name: name.clone(),
    })?;

    // Friendly duplicate-email check (users.email is UNIQUE).
    let mut existing = db
        .query("SELECT 1 FROM users WHERE email = ?1 LIMIT 1", libsql::params![email.clone()])
        .await
        .map_err(|e| ApiError::internal("failed to look up user", e))?;
    let email_taken = existing
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read user row", e))?
        .is_some();
    if email_taken {
        return Err(ApiError::conflict("an account with this email already exists"));
    }

    let password_hash = hash(&req.password, DEFAULT_COST)
        .map_err(|e| ApiError::internal("failed to hash password", e))?;
    let user_id = Uuid::new_v4().to_string();

    db.execute(
        "INSERT INTO users (id, email, password_hash, name) VALUES (?1, ?2, ?3, ?4)",
        libsql::params![user_id.clone(), email, password_hash, name],
    )
    .await
    .map_err(|e| ApiError::internal("failed to create user", e))?;

    Ok(Json(RegisterResponse { user_id }))
}

pub async fn login(
    State(db): State<DbPool>,
    Json(req): Json<LoginRequest>,
) -> Result<Json<LoginResponse>, ApiError> {
    let email = req.email.trim().to_string();
    validate_body(&LoginRequest {
        email: email.clone(),
        password: req.password.clone(),
    })?;

    let mut rows = db
        .query("SELECT id, password_hash FROM users WHERE email = ?1", libsql::params![email])
        .await
        .map_err(|e| ApiError::internal("failed to look up user", e))?;

    let row = match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read user row", e))?
    {
        Some(r) => r,
        None => return Err(ApiError::unauthorized("invalid email or password")),
    };

    let user_id: String = row.get::<String>(0).unwrap_or_default();
    let stored_hash: String = row.get::<String>(1).unwrap_or_default();

    if !verify(&req.password, &stored_hash).unwrap_or(false) {
        return Err(ApiError::unauthorized("invalid email or password"));
    }

    let access_token =
        make_token(&user_id).map_err(|e| ApiError::internal("failed to sign token", e))?;
    let refresh_hex: String = rand::rng()
        .random::<[u8; 32]>()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect();

    Ok(Json(LoginResponse {
        access_token,
        refresh_token: refresh_hex,
    }))
}

/// Extract the user id from the `Authorization: Bearer <jwt>` header.
/// Shared by all authenticated module endpoints.
pub fn user_id_from_headers(headers: &HeaderMap) -> Result<String, ApiError> {
    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or_else(|| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let token_data = decode::<Claims>(
        auth_header,
        &DecodingKey::from_secret(jwt_secret()),
        &Validation::default(),
    )
    .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    Ok(token_data.claims.sub)
}

pub async fn me(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<MeResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)?;

    let mut rows = db
        .query("SELECT id, email, name FROM users WHERE id = ?1", libsql::params![user_id.clone()])
        .await
        .map_err(|e| ApiError::internal("failed to load user", e))?;

    let row = match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read user row", e))?
    {
        Some(r) => r,
        None => return Err(ApiError::unauthorized("user not found")),
    };

    let mut portal_user_id = String::new();
    let mut full_name = String::new();
    let mut avatar_url = String::new();
    // Identity scraped from CUIMS on the last portal sync (best-effort).
    if let Ok(mut portal_rows) = db
        .query(
            "SELECT portal_user_id, full_name, avatar_url FROM portal_accounts \
             WHERE user_id = ?1 ORDER BY updated_at DESC, rowid DESC LIMIT 1",
            libsql::params![user_id.clone()],
        )
        .await
    {
        if let Ok(Some(prow)) = portal_rows.next().await {
            portal_user_id = prow.get::<String>(0).unwrap_or_default();
            full_name = prow.get::<String>(1).unwrap_or_default();
            avatar_url = prow.get::<String>(2).unwrap_or_default();
        }
    }

    Ok(Json(MeResponse {
        id: row.get::<String>(0).unwrap_or_default(),
        email: row.get::<String>(1).unwrap_or_default(),
        name: row.get::<String>(2).unwrap_or_default(),
        portal_user_id,
        full_name,
        avatar_url,
    }))
}
