//! Phase D3 upload queue.
//!
//! Registers user-uploaded files (PYQ paper photos, syllabus PDFs) for the
//! worker OCR pipeline (`worker ocr-pipeline`) and exposes the processed
//! status + extracted text back to the app. Files themselves live in external
//! object storage / a public URL supplied by the client; this module only
//! tracks metadata and the pipeline state.

use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    Json,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

/// Valid `file_uploads.upload_type` values.
pub const UPLOAD_TYPES: [&str; 2] = ["pyq_paper", "syllabus"];
/// Valid `file_uploads.status` values.
pub const UPLOAD_STATUSES: [&str; 3] = ["pending", "processed", "failed"];

#[derive(Deserialize, Validate)]
pub struct CreateUploadRequest {
    #[validate(length(min = 1, max = 32, message = "upload_type is required (pyq_paper or syllabus)"))]
    pub upload_type: String,
    #[validate(length(min = 1, max = 120, message = "course_name is required (max 120 characters)"))]
    pub course_name: String,
    #[serde(default)]
    #[validate(length(max = 200, message = "title must be at most 200 characters"))]
    pub title: String,
    #[serde(default)]
    #[validate(range(min = 0, max = 2100, message = "year must be between 0 and 2100"))]
    pub year: i64,
    #[serde(default)]
    #[validate(length(max = 255, message = "file_name must be at most 255 characters"))]
    pub file_name: String,
    #[validate(url(message = "file_url must be a valid URL"))]
    pub file_url: String,
}

#[derive(Serialize)]
pub struct CreateUploadResponse {
    pub id: String,
    pub status: String,
}

#[derive(Serialize)]
pub struct UploadDto {
    pub id: String,
    pub upload_type: String,
    pub course_name: String,
    pub title: String,
    pub year: i64,
    pub file_name: String,
    pub file_url: String,
    pub status: String,
    pub ocr_text: String,
    pub error: String,
    pub processed_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct ListUploadsResponse {
    pub uploads: Vec<UploadDto>,
}

#[derive(Deserialize)]
pub struct ListUploadsQuery {
    pub status: Option<String>,
}

const UPLOAD_COLUMNS: &str = "id, upload_type, course_name, title, year, file_name, file_url, status, ocr_text, error, processed_at, created_at";

fn upload_from_row(row: &libsql::Row) -> UploadDto {
    UploadDto {
        id: row.get::<String>(0).unwrap_or_default(),
        upload_type: row.get::<String>(1).unwrap_or_default(),
        course_name: row.get::<String>(2).unwrap_or_default(),
        title: row.get::<String>(3).unwrap_or_default(),
        year: row.get::<i64>(4).unwrap_or(0),
        file_name: row.get::<String>(5).unwrap_or_default(),
        file_url: row.get::<String>(6).unwrap_or_default(),
        status: row.get::<String>(7).unwrap_or_default(),
        ocr_text: row.get::<String>(8).unwrap_or_default(),
        error: row.get::<String>(9).unwrap_or_default(),
        processed_at: row.get::<Option<String>>(10).unwrap_or(None),
        created_at: row.get::<String>(11).unwrap_or_default(),
    }
}

/// `POST /uploads` — queue a file for the OCR pipeline.
pub async fn create(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<CreateUploadRequest>,
) -> Result<Json<CreateUploadResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)?;
    validate_body(&req)?;

    if !UPLOAD_TYPES.contains(&req.upload_type.as_str()) {
        return Err(ApiError::bad_request(format!(
            "unknown upload_type '{}'; expected one of: {}",
            req.upload_type,
            UPLOAD_TYPES.join(", ")
        )));
    }

    let id = Uuid::new_v4().to_string();
    let upload_type = req.upload_type.clone();
    let course_name = req.course_name.trim().to_string();
    db.execute(
        "INSERT INTO file_uploads (id, owner_id, upload_type, course_name, title, year, file_name, file_url) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        libsql::params![
            id.clone(),
            user_id,
            upload_type.clone(),
            course_name,
            req.title,
            req.year,
            req.file_name,
            req.file_url,
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to queue upload", e))?;

    tracing::info!(upload_id = %id, upload_type = %upload_type, "upload queued for OCR pipeline");
    Ok(Json(CreateUploadResponse {
        id,
        status: "pending".to_string(),
    }))
}

/// `GET /uploads` — list the caller's uploads, optionally filtered by status.
pub async fn list(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<ListUploadsQuery>,
) -> Result<Json<ListUploadsResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)?;

    if let Some(status) = query.status.as_deref() {
        if !UPLOAD_STATUSES.contains(&status) {
            return Err(ApiError::bad_request(format!(
                "unknown status '{status}'; expected one of: {}",
                UPLOAD_STATUSES.join(", ")
            )));
        }
    }

    let (sql, params): (String, Vec<libsql::Value>) = match query.status {
        Some(status) => (
            format!(
                "SELECT {UPLOAD_COLUMNS} FROM file_uploads WHERE owner_id = ?1 AND status = ?2 ORDER BY created_at DESC, rowid DESC"
            ),
            vec![
                libsql::Value::Text(user_id),
                libsql::Value::Text(status),
            ],
        ),
        None => (
            format!(
                "SELECT {UPLOAD_COLUMNS} FROM file_uploads WHERE owner_id = ?1 ORDER BY created_at DESC, rowid DESC"
            ),
            vec![libsql::Value::Text(user_id)],
        ),
    };

    let mut rows = db
        .query(&sql, params)
        .await
        .map_err(|e| ApiError::internal("failed to query uploads", e))?;
    let mut uploads = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read upload row", e))?
    {
        uploads.push(upload_from_row(&row));
    }

    Ok(Json(ListUploadsResponse { uploads }))
}

/// `GET /uploads/{id}` — detail for a single upload owned by the caller.
pub async fn detail(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<UploadDto>, ApiError> {
    let user_id = user_id_from_headers(&headers)?;

    let mut rows = db
        .query(
            &format!("SELECT {UPLOAD_COLUMNS} FROM file_uploads WHERE id = ?1 AND owner_id = ?2"),
            libsql::params![id.clone(), user_id],
        )
        .await
        .map_err(|e| ApiError::internal("failed to query upload", e))?;
    let row = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read upload row", e))?
        .ok_or_else(|| ApiError::not_found(format!("upload '{id}' not found")))?;

    Ok(Json(upload_from_row(&row)))
}
