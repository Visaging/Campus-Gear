//! CampusCal module endpoints (Phase G).
//!
//! GET  /cal/events -> public campus events ordered by start time
//! POST /cal/events -> add a club event to the shared calendar (auth required)

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

#[derive(Serialize)]
pub struct EventDto {
    pub id: String,
    pub club_name: String,
    pub title: String,
    pub description: String,
    pub starts_at: String,
    pub ends_at: String,
    pub location: String,
    pub is_public: bool,
}

#[derive(Serialize)]
pub struct EventListResponse {
    pub events: Vec<EventDto>,
}

#[derive(Deserialize, Validate)]
pub struct CreateEventRequest {
    #[validate(length(min = 1, max = 120, message = "club_name is required (max 120 characters)"))]
    pub club_name: String,
    #[validate(length(min = 1, max = 200, message = "title is required (max 200 characters)"))]
    pub title: String,
    #[validate(length(max = 2000, message = "description must be at most 2000 characters"))]
    pub description: Option<String>,
    #[validate(length(min = 1, max = 64, message = "starts_at is required (max 64 characters)"))]
    pub starts_at: String,
    #[validate(length(max = 64, message = "ends_at must be at most 64 characters"))]
    pub ends_at: Option<String>,
    #[validate(length(max = 200, message = "location must be at most 200 characters"))]
    pub location: Option<String>,
    pub is_public: Option<bool>,
}

#[derive(Serialize)]
pub struct EventResponse {
    pub event: EventDto,
}

/// GET /cal/events — shared calendar (public events).
pub async fn list_events(State(db): State<DbPool>) -> Result<Json<EventListResponse>, ApiError> {
    let mut rows = db
        .query(
            "SELECT id, club_name, title, description, starts_at, ends_at, location, is_public \
             FROM cal_events WHERE is_public = 1 \
             ORDER BY starts_at ASC, rowid ASC LIMIT 100",
            libsql::params![1i64],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load calendar events", e))?;

    let mut events: Vec<EventDto> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read calendar event", e))?
    {
        events.push(EventDto {
            id: row.get::<String>(0).unwrap_or_default(),
            club_name: row.get::<String>(1).unwrap_or_default(),
            title: row.get::<String>(2).unwrap_or_default(),
            description: row.get::<String>(3).unwrap_or_default(),
            starts_at: row.get::<String>(4).unwrap_or_default(),
            ends_at: row.get::<String>(5).unwrap_or_default(),
            location: row.get::<String>(6).unwrap_or_default(),
            is_public: row.get::<i64>(7).unwrap_or(1) != 0,
        });
    }

    Ok(Json(EventListResponse { events }))
}

/// POST /cal/events — create a club event.
pub async fn create_event(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<CreateEventRequest>,
) -> Result<Json<EventResponse>, ApiError> {
    let _user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let title = req.title.trim().to_string();
    if title.is_empty() {
        return Err(ApiError::bad_request("title is required"));
    }
    let club_name = req.club_name.trim().to_string();
    if club_name.is_empty() {
        return Err(ApiError::bad_request("club_name is required"));
    }
    let starts_at = req.starts_at.trim().to_string();
    if starts_at.is_empty() {
        return Err(ApiError::bad_request("starts_at is required"));
    }
    let ends_at = req
        .ends_at
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| starts_at.clone());
    let description = req.description.unwrap_or_default().trim().to_string();
    let location = req.location.unwrap_or_default().trim().to_string();
    let is_public = if req.is_public.unwrap_or(true) { 1i64 } else { 0i64 };

    let id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO cal_events (id, club_name, title, description, starts_at, ends_at, location, is_public) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        libsql::params![
            id.clone(),
            club_name.clone(),
            title.clone(),
            description.clone(),
            starts_at.clone(),
            ends_at.clone(),
            location.clone(),
            is_public
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert calendar event", e))?;

    Ok(Json(EventResponse {
        event: EventDto {
            id,
            club_name,
            title,
            description,
            starts_at,
            ends_at,
            location,
            is_public: is_public != 0,
        },
    }))
}

/// GET /cal/export.ics — export public campus events as an iCalendar feed.
pub async fn export_ics(State(db): State<DbPool>) -> Result<(axum::http::HeaderMap, String), ApiError> {
    let mut rows = db
        .query(
            "SELECT id, club_name, title, description, starts_at, ends_at, location \
             FROM cal_events WHERE is_public = 1 ORDER BY starts_at ASC LIMIT 100",
            libsql::params![1i64],
        )
        .await
        .map_err(|e| ApiError::internal("failed to export calendar events", e))?;

    let mut ics = String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//CampusOS//CampusCal//EN\r\nCALSCALE:GREGORIAN\r\n");
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read calendar event", e))?
    {
        let id = row.get::<String>(0).unwrap_or_default();
        let club = row.get::<String>(1).unwrap_or_default();
        let title = row.get::<String>(2).unwrap_or_default();
        let desc = row.get::<String>(3).unwrap_or_default();
        let starts = row.get::<String>(4).unwrap_or_default().replace(['-', ':', ' '], "");
        let ends = row.get::<String>(5).unwrap_or_default().replace(['-', ':', ' '], "");
        let loc = row.get::<String>(6).unwrap_or_default();
        let dtstart = if starts.len() >= 8 { &starts[..8] } else { "20250101" };
        let dtend = if ends.len() >= 8 { &ends[..8] } else { dtstart };
        ics.push_str(&format!(
            "BEGIN:VEVENT\r\nUID:{id}@campusos.local\r\nDTSTART;VALUE=DATE:{dtstart}\r\nDTEND;VALUE=DATE:{dtend}\r\nSUMMARY:{title} ({club})\r\nLOCATION:{loc}\r\nDESCRIPTION:{}\r\nEND:VEVENT\r\n",
            desc.replace('\n', " ")
        ));
    }
    ics.push_str("END:VCALENDAR\r\n");

    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("text/calendar; charset=utf-8"),
    );
    headers.insert(
        axum::http::header::CONTENT_DISPOSITION,
        axum::http::HeaderValue::from_static("attachment; filename=\"campuscal.ics\""),
    );
    Ok((headers, ics))
}
