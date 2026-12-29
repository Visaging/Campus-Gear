//! Route handlers shared across modules.

use axum::{
    extract::State,
    http::StatusCode,
    response::Json,
};
use serde_json::json;
use crate::db::DbPool;

pub async fn health(State(_db): State<DbPool>) -> Result<Json<serde_json::Value>, StatusCode> {
    Ok(Json(json!({"status": "ok"})))
}
