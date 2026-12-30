//! CampusCal module endpoints (Phase G).
//!
//! GET  /cal/events -> public campus events ordered by start time
//! POST /cal/events -> add a club event to the shared calendar (auth required)

use axum::{extract::State, http::HeaderMap, Json};
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, Utc};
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
            libsql::params![],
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

/// A parsed event timestamp as stored in `cal_events`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum When {
    /// Date-only value ("YYYY-MM-DD") — rendered as an all-day event.
    Date(NaiveDate),
    /// Local wall-clock time ("YYYY-MM-DD HH:MM") — rendered as floating time.
    Floating(NaiveDateTime),
    /// Time with an explicit offset / `Z` — rendered in UTC.
    Utc(DateTime<Utc>),
}

/// Parse the loose timestamp formats stored in `cal_events`.
fn parse_when(raw: &str) -> Option<When> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(When::Utc(dt.with_timezone(&Utc)));
    }
    let normalized = s.replace('T', " ");
    for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(normalized.trim(), fmt) {
            return Some(When::Floating(dt));
        }
    }
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Some(When::Date(d));
    }
    None
}

/// Build the DTSTART/DTEND lines for an event. Returns `None` when the start
/// timestamp cannot be parsed.
fn ics_start_end(starts_raw: &str, ends_raw: &str) -> Option<(String, String)> {
    let start = parse_when(starts_raw)?;
    let end = parse_when(ends_raw);
    match start {
        When::Date(d) => {
            let end_date = match end {
                Some(When::Date(e)) if e > d => e,
                _ => d + Duration::days(1),
            };
            Some((
                format!("DTSTART;VALUE=DATE:{}", d.format("%Y%m%d")),
                format!("DTEND;VALUE=DATE:{}", end_date.format("%Y%m%d")),
            ))
        }
        When::Floating(dt) => {
            let end_dt = match end {
                Some(When::Floating(e)) if e > dt => e,
                _ => dt + Duration::hours(1),
            };
            Some((
                format!("DTSTART:{}", dt.format("%Y%m%dT%H%M%S")),
                format!("DTEND:{}", end_dt.format("%Y%m%dT%H%M%S")),
            ))
        }
        When::Utc(dt) => {
            let end_dt = match end {
                Some(When::Utc(e)) if e > dt => e,
                _ => dt + Duration::hours(1),
            };
            Some((
                format!("DTSTART:{}", dt.format("%Y%m%dT%H%M%SZ")),
                format!("DTEND:{}", end_dt.format("%Y%m%dT%H%M%SZ")),
            ))
        }
    }
}

/// Escape a TEXT value per RFC 5545 section 3.3.11.
fn escape_ics_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\r' => {}
            '\n' => out.push_str("\\n"),
            _ => out.push(ch),
        }
    }
    out
}

/// Render one VEVENT block for the given row fields.
fn ics_event(
    id: &str,
    club: &str,
    title: &str,
    desc: &str,
    starts: &str,
    ends: &str,
    loc: &str,
) -> Option<String> {
    let (dtstart, dtend) = ics_start_end(starts, ends)?;
    let summary = if club.trim().is_empty() {
        title.to_string()
    } else {
        format!("{} ({})", title, club)
    };
    let uid = escape_ics_text(&format!("{}@campusos.local", id));
    Some(format!(
        "BEGIN:VEVENT\r\nUID:{}\r\nDTSTAMP:{}\r\n{}\r\n{}\r\nSUMMARY:{}\r\nLOCATION:{}\r\nDESCRIPTION:{}\r\nEND:VEVENT\r\n",
        uid,
        Utc::now().format("%Y%m%dT%H%M%SZ"),
        dtstart,
        dtend,
        escape_ics_text(&summary),
        escape_ics_text(loc),
        escape_ics_text(desc),
    ))
}

/// GET /cal/export.ics — export public campus events as an iCalendar feed.
pub async fn export_ics(State(db): State<DbPool>) -> Result<(axum::http::HeaderMap, String), ApiError> {
    let mut rows = db
        .query(
            "SELECT id, club_name, title, description, starts_at, ends_at, location \
             FROM cal_events WHERE is_public = 1 ORDER BY starts_at ASC LIMIT 100",
            libsql::params![],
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
        let starts = row.get::<String>(4).unwrap_or_default();
        let ends = row.get::<String>(5).unwrap_or_default();
        let loc = row.get::<String>(6).unwrap_or_default();
        if let Some(block) = ics_event(&id, &club, &title, &desc, &starts, &ends, &loc) {
            ics.push_str(&block);
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_ics_text_handles_special_characters() {
        assert_eq!(escape_ics_text("a,b;c\\d\ne"), "a\\,b\\;c\\\\d\\ne");
        assert_eq!(escape_ics_text("plain"), "plain");
    }

    #[test]
    fn local_datetime_keeps_time() {
        let (start, end) = ics_start_end("2026-03-15 17:00", "2026-03-15 19:00").unwrap();
        assert_eq!(start, "DTSTART:20260315T170000");
        assert_eq!(end, "DTEND:20260315T190000");
    }

    #[test]
    fn missing_or_invalid_end_defaults_to_one_hour() {
        let (start, end) = ics_start_end("2026-03-15 17:00", "").unwrap();
        assert_eq!(start, "DTSTART:20260315T170000");
        assert_eq!(end, "DTEND:20260315T180000");

        let (_, end) = ics_start_end("2026-03-15 17:00", "2026-03-15 17:00").unwrap();
        assert_eq!(end, "DTEND:20260315T180000");
    }

    #[test]
    fn iso_utc_timestamps_export_as_utc() {
        let (start, end) =
            ics_start_end("2026-03-15T11:30:00.000Z", "2026-03-15T13:00:00.000Z").unwrap();
        assert_eq!(start, "DTSTART:20260315T113000Z");
        assert_eq!(end, "DTEND:20260315T130000Z");
    }

    #[test]
    fn date_only_becomes_all_day_with_next_day_end() {
        let (start, end) = ics_start_end("2026-03-15", "2026-03-15").unwrap();
        assert_eq!(start, "DTSTART;VALUE=DATE:20260315");
        assert_eq!(end, "DTEND;VALUE=DATE:20260316");
    }

    #[test]
    fn unparsable_start_skips_event() {
        assert!(ics_event("id", "Club", "Title", "", "not a date", "", "").is_none());
    }

    #[test]
    fn event_escapes_text_fields() {
        let block = ics_event(
            "e1",
            "Coding, Club",
            "Workshop; Test",
            "Line one\nLine two",
            "2026-03-15 17:00",
            "2026-03-15 19:00",
            "Room 1, Block 2",
        )
        .unwrap();
        assert!(block.contains("SUMMARY:Workshop\\; Test (Coding\\, Club)"));
        assert!(block.contains("LOCATION:Room 1\\, Block 2"));
        assert!(block.contains("DESCRIPTION:Line one\\nLine two"));
        assert!(block.contains("DTSTART:20260315T170000"));
        assert!(block.contains("DTEND:20260315T190000"));
    }
}
