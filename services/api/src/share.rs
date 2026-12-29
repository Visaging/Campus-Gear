//! Share engine.
//! POST /share -> create slug, store in share_links.
//! GET /share/{slug} -> retrieve share by slug, increment views.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Json, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
use validator::Validate;

use crate::db::DbPool;

/// Valid `share_links.share_type` values (must match the site renderers).
pub const SHARE_TYPES: [&str; 16] = [
    "mock_paper",
    "gap_report",
    "streak_card",
    "resume",
    "portfolio",
    "opp_list",
    "campus_map",
    "guessr_challenge",
    "sprint_card",
    "viva_card",
    "toast_card",
    "quest_card",
    "pass_card",
    "gig_card",
    "cal_card",
    "portal_card",
];

/// JSON error response: `{"error": "..."}` with the given status.
pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self { status: StatusCode::BAD_REQUEST, message: message.into() }
    }

    pub fn unprocessable(message: impl Into<String>) -> Self {
        Self { status: StatusCode::UNPROCESSABLE_ENTITY, message: message.into() }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self { status: StatusCode::NOT_FOUND, message: message.into() }
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self { status: StatusCode::UNAUTHORIZED, message: message.into() }
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self { status: StatusCode::CONFLICT, message: message.into() }
    }

    pub fn too_many_requests(message: impl Into<String>) -> Self {
        Self { status: StatusCode::TOO_MANY_REQUESTS, message: message.into() }
    }

    pub fn internal(context: &str, err: impl std::fmt::Display) -> Self {
        let message = format!("{context}: {err}");
        tracing::error!("{message}");
        Self { status: StatusCode::INTERNAL_SERVER_ERROR, message }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

/// Run `validator` rules on a request body and map the first failures to a
/// single 400 [`ApiError`] message. Shared by every validated handler.
pub fn validate_body<T: Validate>(value: &T) -> Result<(), ApiError> {
    match value.validate() {
        Ok(()) => Ok(()),
        Err(errors) => {
            let mut parts: Vec<String> = Vec::new();
            for (field, field_errors) in errors.field_errors() {
                for error in field_errors {
                    match &error.message {
                        Some(message) => parts.push(message.to_string()),
                        None => parts.push(format!("{field} is invalid ({})", error.code)),
                    }
                }
            }
            if parts.is_empty() {
                parts.push("invalid request body".to_string());
            }
            Err(ApiError::bad_request(parts.join("; ")))
        }
    }
}

#[derive(Deserialize, Validate)]
pub struct CreateShareRequest {
    #[validate(length(min = 1, max = 64, message = "share_type is required"))]
    pub share_type: String,
    #[validate(length(min = 1, max = 200, message = "ref_id is required"))]
    pub ref_id: String,
    #[validate(length(min = 1, max = 200, message = "owner_id is required"))]
    pub owner_id: String,
}

#[derive(Serialize)]
pub struct CreateShareResponse {
    pub slug: String,
    pub url: String,
}

#[derive(Serialize)]
pub struct ShareResponse {
    pub slug: String,
    pub share_type: String,
    pub ref_id: String,
    pub owner_id: String,
    pub views: u32,
    /// Optional share title (only when the share row carries one).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Display name of the share owner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    /// Public-safe artifact resolved for this share type (skipped when unavailable).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
}

pub async fn create(
    State(db): State<DbPool>,
    Json(req): Json<CreateShareRequest>,
) -> Result<Json<CreateShareResponse>, ApiError> {
    validate_body(&req)?;
    if !SHARE_TYPES.contains(&req.share_type.as_str()) {
        return Err(ApiError::bad_request(format!(
            "unknown share_type '{}'; expected one of: {}",
            req.share_type,
            SHARE_TYPES.join(", ")
        )));
    }

    // share_links.owner_id has a foreign key to users(id) and libSQL enforces
    // it — check the owner up front so a bad owner_id is a 400, not a 500.
    let mut rows = db
        .query(
            "SELECT 1 FROM users WHERE id = ?1",
            libsql::params![req.owner_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to look up owner", e))?;
    let owner_exists = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read owner row", e))?
        .is_some();
    if !owner_exists {
        return Err(ApiError::bad_request(format!(
            "owner '{}' does not exist; register via POST /auth/register first",
            req.owner_id
        )));
    }

    let id = Uuid::new_v4().to_string();
    let slug = id[..8].to_string();

    db.execute(
        "INSERT INTO share_links (id, slug, share_type, ref_id, owner_id) VALUES (?1, ?2, ?3, ?4, ?5)",
        libsql::params![id, slug.clone(), req.share_type, req.ref_id, req.owner_id],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert share link", e))?;

    Ok(Json(CreateShareResponse {
        url: format!("/s/{}", slug),
        slug,
    }))
}

pub async fn get_share(
    State(db): State<DbPool>,
    Path(slug): Path<String>,
) -> Result<Json<ShareResponse>, ApiError> {
    let mut rows = db
        .query(
            "SELECT slug, share_type, ref_id, owner_id, views, COALESCE(title, '') \
             FROM share_links WHERE slug = ?1",
            libsql::params![slug.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to query share link", e))?;

    let row = match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read share link row", e))?
    {
        Some(r) => r,
        None => return Err(ApiError::not_found(format!("share '{slug}' not found"))),
    };

    let slug_value: String = row.get::<String>(0).unwrap_or_default();
    let share_type: String = row.get::<String>(1).unwrap_or_default();
    let ref_id: String = row.get::<String>(2).unwrap_or_default();
    let owner_id: String = row.get::<String>(3).unwrap_or_default();
    let views = row.get::<i32>(4).unwrap_or(0) as u32;
    let raw_title: String = row.get::<String>(5).unwrap_or_default();
    let title = if raw_title.trim().is_empty() {
        None
    } else {
        Some(raw_title.trim().to_string())
    };

    // Increment view count (best-effort; a failure here shouldn't fail the read).
    if let Err(e) = db
        .execute(
            "UPDATE share_links SET views = views + 1 WHERE slug = ?1",
            libsql::params![slug.clone()],
        )
        .await
    {
        tracing::warn!("failed to increment views for slug {slug}: {e}");
    }

    let owner_name = lookup_owner_name(&db, &owner_id).await;
    let payload = resolve_payload(&db, &share_type, &ref_id, &owner_id).await;

    Ok(Json(ShareResponse {
        slug: slug_value,
        share_type,
        ref_id,
        owner_id,
        views,
        title,
        owner_name,
        payload,
    }))
}

// ---------------------------------------------------------------------------
// Public share payloads
// ---------------------------------------------------------------------------

/// Best-effort owner display name (never fails the share read).
async fn lookup_owner_name(db: &DbPool, owner_id: &str) -> Option<String> {
    let mut rows = match db
        .query(
            "SELECT name FROM users WHERE id = ?1 LIMIT 1",
            libsql::params![owner_id.to_string()],
        )
        .await
    {
        Ok(rows) => rows,
        Err(e) => {
            tracing::warn!("failed to look up share owner name: {e}");
            return None;
        }
    };
    match rows.next().await {
        Ok(Some(row)) => row
            .get::<String>(0)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        _ => None,
    }
}

/// Resolve the public-safe artifact behind a share link. Any error is logged
/// and downgraded to `None` so a share link never 500s.
async fn resolve_payload(
    db: &DbPool,
    share_type: &str,
    ref_id: &str,
    owner_id: &str,
) -> Option<Value> {
    let outcome: Result<Option<Value>, String> = match share_type {
        "mock_paper" => resolve_mock_paper(db, ref_id, owner_id).await,
        "gap_report" => resolve_gap_report(db, ref_id, owner_id).await,
        "streak_card" => resolve_streak(db, owner_id).await,
        "resume" => resolve_resume(db, ref_id, owner_id).await,
        "portfolio" => resolve_portfolio(db, ref_id, owner_id).await,
        "opp_list" => resolve_opps(db, owner_id).await,
        "campus_map" => resolve_campus_map(db, owner_id).await,
        "guessr_challenge" => resolve_guessr(db, owner_id).await,
        "sprint_card" => resolve_sprint(db, ref_id, owner_id).await,
        "viva_card" => resolve_viva(db, ref_id, owner_id).await,
        "toast_card" => resolve_toast(db, ref_id, owner_id).await,
        "quest_card" => resolve_quests(db, owner_id).await,
        "pass_card" => resolve_passes(db, owner_id).await,
        "gig_card" => resolve_gig(db, ref_id, owner_id).await,
        "cal_card" => resolve_cal(db).await,
        "portal_card" => resolve_portal(db, owner_id).await,
        _ => Ok(None),
    };
    match outcome {
        Ok(value) => value,
        Err(err) => {
            tracing::warn!(
                "share payload resolution failed for type {share_type} ref {ref_id}: {err}"
            );
            None
        }
    }
}

fn split_csv(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn parse_links(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if let Ok(list) = serde_json::from_str::<Vec<String>>(trimmed) {
        return list
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
    }
    split_csv(trimmed)
}

/// Letter grade thresholds — mirrors `idk_core::grading::letter_grade`.
fn letter_grade(percentage: f64) -> &'static str {
    match percentage {
        p if p >= 90.0 => "A+",
        p if p >= 85.0 => "A",
        p if p >= 80.0 => "A-",
        p if p >= 75.0 => "B+",
        p if p >= 70.0 => "B",
        p if p >= 65.0 => "B-",
        p if p >= 60.0 => "C+",
        p if p >= 55.0 => "C",
        p if p >= 50.0 => "C-",
        p if p >= 40.0 => "D",
        _ => "F",
    }
}

async fn resolve_mock_paper(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    // ref_id is normally a pyq_papers.id owned through its course.
    let mut rows = db
        .query(
            "SELECT p.id, p.title, p.year, p.exam_type, p.total_marks, c.name, c.code \
             FROM pyq_papers p JOIN courses c ON c.id = p.course_id \
             WHERE p.id = ?1 AND c.user_id = ?2 LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut paper_id = String::new();
    let mut meta: Option<(String, i64, String, i64, String, String)> = None;
    if let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        paper_id = row.get::<String>(0).unwrap_or_default();
        meta = Some((
            row.get::<String>(1).unwrap_or_default(),
            row.get::<i64>(2).unwrap_or(0),
            row.get::<String>(3).unwrap_or_default(),
            row.get::<i64>(4).unwrap_or(0),
            row.get::<String>(5).unwrap_or_default(),
            row.get::<String>(6).unwrap_or_default(),
        ));
    }

    // Fallback: ref_id may be a course id — pick its newest paper.
    if meta.is_none() {
        let mut crows = db
            .query(
                "SELECT p.id, p.title, p.year, p.exam_type, p.total_marks, c.name, c.code \
                 FROM courses c JOIN pyq_papers p ON p.course_id = c.id \
                 WHERE c.id = ?1 AND c.user_id = ?2 \
                 ORDER BY p.year DESC, p.rowid DESC LIMIT 1",
                libsql::params![ref_id.to_string(), owner_id.to_string()],
            )
            .await
            .map_err(|e| e.to_string())?;
        if let Some(row) = crows.next().await.map_err(|e| e.to_string())? {
            paper_id = row.get::<String>(0).unwrap_or_default();
            meta = Some((
                row.get::<String>(1).unwrap_or_default(),
                row.get::<i64>(2).unwrap_or(0),
                row.get::<String>(3).unwrap_or_default(),
                row.get::<i64>(4).unwrap_or(0),
                row.get::<String>(5).unwrap_or_default(),
                row.get::<String>(6).unwrap_or_default(),
            ));
        }
    }

    let Some((title, year, exam_type, total_marks, course_name, course_code)) = meta else {
        return Ok(None);
    };

    let mut qrows = db
        .query(
            "SELECT q.question_text, q.marks, q.year_seen, COALESCE(t.name, '') \
             FROM questions q LEFT JOIN topics t ON t.id = q.topic_id \
             WHERE q.pyq_paper_id = ?1 ORDER BY q.marks DESC, q.rowid ASC LIMIT 60",
            libsql::params![paper_id.clone()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let mut questions: Vec<Value> = Vec::new();
    while let Some(row) = qrows.next().await.map_err(|e| e.to_string())? {
        questions.push(json!({
            "question_text": row.get::<String>(0).unwrap_or_default(),
            "marks": row.get::<i64>(1).unwrap_or(0),
            "year_seen": row.get::<i64>(2).unwrap_or(0),
            "topic_name": row.get::<String>(3).unwrap_or_default(),
        }));
    }

    Ok(Some(json!({
        "paper_id": paper_id,
        "title": title,
        "year": year,
        "exam_type": exam_type,
        "total_marks": total_marks,
        "course_name": course_name,
        "course_code": course_code,
        "questions": questions,
    })))
}

async fn resolve_gap_report(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    let mut found: Option<(String, String, String, String)> = None;

    let mut rows = db
        .query(
            "SELECT id, course_name, report_json, created_at FROM gap_snapshots \
             WHERE id = ?1 AND user_id = ?2 LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        found = Some((
            row.get::<String>(0).unwrap_or_default(),
            row.get::<String>(1).unwrap_or_default(),
            row.get::<String>(2).unwrap_or_default(),
            row.get::<String>(3).unwrap_or_default(),
        ));
    }

    // Fallback: the owner's latest gap snapshot.
    if found.is_none() {
        let mut lrows = db
            .query(
                "SELECT id, course_name, report_json, created_at FROM gap_snapshots \
                 WHERE user_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
                libsql::params![owner_id.to_string()],
            )
            .await
            .map_err(|e| e.to_string())?;
        if let Some(row) = lrows.next().await.map_err(|e| e.to_string())? {
            found = Some((
                row.get::<String>(0).unwrap_or_default(),
                row.get::<String>(1).unwrap_or_default(),
                row.get::<String>(2).unwrap_or_default(),
                row.get::<String>(3).unwrap_or_default(),
            ));
        }
    }

    let Some((report_id, course_name, report_json, created_at)) = found else {
        return Ok(None);
    };

    let mut report: Value = match serde_json::from_str(&report_json) {
        Ok(v) => v,
        Err(_) => {
            tracing::warn!("gap snapshot {report_id} has invalid report_json");
            return Ok(None);
        }
    };
    if let Some(obj) = report.as_object_mut() {
        obj.insert("report_id".to_string(), json!(report_id));
        obj.insert("created_at".to_string(), json!(created_at));
        if !course_name.is_empty() && !obj.contains_key("course_name") {
            obj.insert("course_name".to_string(), json!(course_name));
        }
    }
    Ok(Some(report))
}

async fn resolve_streak(db: &DbPool, owner_id: &str) -> Result<Option<Value>, String> {
    let mut rows = db
        .query(
            "SELECT current_streak, best_streak, xp, level, last_activity_at \
             FROM streaks WHERE user_id = ?1 LIMIT 1",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let last_raw: String = row.get::<String>(4).unwrap_or_default();
    let last_date: String = last_raw.chars().take(10).collect();
    Ok(Some(json!({
        "current_streak": row.get::<i64>(0).unwrap_or(0),
        "best_streak": row.get::<i64>(1).unwrap_or(0),
        "xp": row.get::<i64>(2).unwrap_or(0),
        "level": row.get::<i64>(3).unwrap_or(0),
        "last_activity_date": if last_date.is_empty() { Value::Null } else { json!(last_date) },
    })))
}

async fn resolve_resume(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    let mut rows = db
        .query(
            "SELECT r.title, r.version, r.created_at, d.content \
             FROM resumes r LEFT JOIN resume_docs d ON d.resume_id = r.id \
             WHERE r.id = ?1 AND r.user_id = ?2 LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let content_raw: String = row.get::<String>(3).unwrap_or_default();
    let content: Value = match serde_json::from_str(&content_raw) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    Ok(Some(json!({
        "resume_id": ref_id,
        "title": row.get::<String>(0).unwrap_or_default(),
        "version": row.get::<i64>(1).unwrap_or(1),
        "created_at": row.get::<String>(2).unwrap_or_default(),
        "content": content,
    })))
}

async fn resolve_portfolio(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    // 1. If ref_id is one of the owner's resumes, use its stored document.
    let mut rrows = db
        .query(
            "SELECT d.content FROM resume_docs d JOIN resumes r ON r.id = d.resume_id \
             WHERE d.resume_id = ?1 AND r.user_id = ?2 LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    if let Some(row) = rrows.next().await.map_err(|e| e.to_string())? {
        let raw: String = row.get::<String>(0).unwrap_or_default();
        if let Ok(content) = serde_json::from_str::<Value>(&raw) {
            return Ok(Some(json!({
                "source": "resume",
                "name": content.get("name").cloned().unwrap_or(json!("")),
                "branch": content.get("branch").cloned().unwrap_or(json!("")),
                "year": content.get("year").cloned().unwrap_or(json!(0)),
                "skills": content.get("skills").cloned().unwrap_or(json!([])),
                "projects": content.get("projects").cloned().unwrap_or(json!([])),
                "links": content.get("links").cloned().unwrap_or(json!([])),
                "ats_score": content.get("ats_score").cloned().unwrap_or(json!(0)),
            })));
        }
    }

    // 2. Fall back to the owner's profile (name, skills, links).
    let mut urows = db
        .query(
            "SELECT name, branch, year, skills, links FROM users WHERE id = ?1 LIMIT 1",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = urows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let skills: Vec<String> = split_csv(&row.get::<String>(3).unwrap_or_default());
    let links: Vec<String> = parse_links(&row.get::<String>(4).unwrap_or_default());
    Ok(Some(json!({
        "source": "profile",
        "name": row.get::<String>(0).unwrap_or_default(),
        "branch": row.get::<String>(1).unwrap_or_default(),
        "year": row.get::<i64>(2).unwrap_or(0),
        "skills": skills,
        "projects": [],
        "links": links,
    })))
}

async fn resolve_opps(db: &DbPool, owner_id: &str) -> Result<Option<Value>, String> {
    let mut items: Vec<Value> = Vec::new();

    let mut rows = db
        .query(
            "SELECT o.title, o.description, o.opportunity_type, o.source_url, o.deadline, \
                    o.min_cgpa, o.eligible_branches, o.eligible_years, COALESCE(m.match_score, 0) \
             FROM opp_matches m JOIN opportunities o ON o.id = m.opportunity_id \
             WHERE m.user_id = ?1 ORDER BY m.match_score DESC, o.deadline ASC LIMIT 12",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        items.push(json!({
            "title": row.get::<String>(0).unwrap_or_default(),
            "description": row.get::<String>(1).unwrap_or_default(),
            "opportunity_type": row.get::<String>(2).unwrap_or_default(),
            "source_url": row.get::<String>(3).unwrap_or_default(),
            "deadline": row.get::<String>(4).unwrap_or_default(),
            "min_cgpa": row.get::<f64>(5).unwrap_or(0.0),
            "eligible_branches": row.get::<String>(6).unwrap_or_default(),
            "eligible_years": row.get::<String>(7).unwrap_or_default(),
            "match_score": row.get::<f64>(8).unwrap_or(0.0),
        }));
    }

    // No matched opportunities yet — fall back to the public catalog.
    if items.is_empty() {
        let mut crow = db
            .query(
                "SELECT title, description, opportunity_type, source_url, deadline, \
                        min_cgpa, eligible_branches, eligible_years \
                 FROM opportunities ORDER BY deadline ASC, rowid ASC LIMIT 8",
                libsql::params![0i64],
            )
            .await
            .map_err(|e| e.to_string())?;
        while let Some(row) = crow.next().await.map_err(|e| e.to_string())? {
            items.push(json!({
                "title": row.get::<String>(0).unwrap_or_default(),
                "description": row.get::<String>(1).unwrap_or_default(),
                "opportunity_type": row.get::<String>(2).unwrap_or_default(),
                "source_url": row.get::<String>(3).unwrap_or_default(),
                "deadline": row.get::<String>(4).unwrap_or_default(),
                "min_cgpa": row.get::<f64>(5).unwrap_or(0.0),
                "eligible_branches": row.get::<String>(6).unwrap_or_default(),
                "eligible_years": row.get::<String>(7).unwrap_or_default(),
                "match_score": 0.0,
            }));
        }
    }

    if items.is_empty() {
        return Ok(None);
    }
    Ok(Some(json!({ "opportunities": items })))
}

async fn resolve_campus_map(db: &DbPool, owner_id: &str) -> Result<Option<Value>, String> {
    let mut rows = db
        .query(
            "SELECT name FROM campus_maps WHERE user_id = ?1 ORDER BY rowid DESC LIMIT 1",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let map_name = match rows.next().await.map_err(|e| e.to_string())? {
        Some(row) => row
            .get::<String>(0)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        None => None,
    };
    let mut catalog = crate::campusmap::catalog_json();
    if let Some(obj) = catalog.as_object_mut() {
        obj.insert(
            "map_name".to_string(),
            match map_name {
                Some(name) => json!(name),
                None => Value::Null,
            },
        );
    }
    Ok(Some(catalog))
}

async fn resolve_guessr(db: &DbPool, owner_id: &str) -> Result<Option<Value>, String> {
    let mut rows = db
        .query(
            "SELECT COALESCE(SUM(score), 0), COUNT(*), COALESCE(MAX(score), 0), \
                    COALESCE(MIN(distance_meters), 0) \
             FROM guessr_rounds WHERE user_id = ?1",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let total_score: i64 = row.get::<i64>(0).unwrap_or(0);
    let rounds: i64 = row.get::<i64>(1).unwrap_or(0);
    if rounds == 0 {
        return Ok(None);
    }
    let best_score: i64 = row.get::<i64>(2).unwrap_or(0);
    let best_distance: f64 = row.get::<f64>(3).unwrap_or(0.0);

    let mut rrows = db
        .query(
            "SELECT COUNT(*) FROM (SELECT user_id, SUM(score) AS s FROM guessr_rounds \
             GROUP BY user_id HAVING s > ?1)",
            libsql::params![total_score],
        )
        .await
        .map_err(|e| e.to_string())?;
    let rank: i64 = match rrows.next().await.map_err(|e| e.to_string())? {
        Some(r) => r.get::<i64>(0).unwrap_or(0) + 1,
        None => 1,
    };

    Ok(Some(json!({
        "rounds": rounds,
        "total_score": total_score,
        "best_score": best_score,
        "best_distance_meters": best_distance,
        "rank": rank,
    })))
}

async fn resolve_sprint(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    let mut rows = db
        .query(
            "SELECT id, challenge_name, day_completed, total_days, project_url, \
                    is_completed, completed_at, created_at \
             FROM sprints WHERE id = ?1 AND user_id = ?2 LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let sprint_id: String = row.get::<String>(0).unwrap_or_default();
    let completed_at: Option<String> = row
        .get::<String>(6)
        .ok()
        .filter(|s| !s.is_empty());

    let mut lrows = db
        .query(
            "SELECT day, note, project_url, logged_at FROM sprint_logs \
             WHERE sprint_id = ?1 ORDER BY day ASC, rowid ASC LIMIT 14",
            libsql::params![sprint_id.clone()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let mut logs: Vec<Value> = Vec::new();
    while let Some(lrow) = lrows.next().await.map_err(|e| e.to_string())? {
        logs.push(json!({
            "day": lrow.get::<i64>(0).unwrap_or(0),
            "note": lrow.get::<String>(1).unwrap_or_default(),
            "project_url": lrow.get::<String>(2).unwrap_or_default(),
            "logged_at": lrow.get::<String>(3).unwrap_or_default(),
        }));
    }

    Ok(Some(json!({
        "id": sprint_id,
        "challenge_name": row.get::<String>(1).unwrap_or_default(),
        "day_completed": row.get::<i64>(2).unwrap_or(0),
        "total_days": row.get::<i64>(3).unwrap_or(0),
        "project_url": row.get::<String>(4).unwrap_or_default(),
        "is_completed": row.get::<i64>(5).unwrap_or(0) != 0,
        "completed_at": completed_at,
        "created_at": row.get::<String>(7).unwrap_or_default(),
        "logs": logs,
    })))
}

async fn resolve_viva(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    let mut rows = db
        .query(
            "SELECT v.mode, v.score, v.feedback, v.created_at, COALESCE(t.name, '') \
             FROM viva_sessions v LEFT JOIN topics t ON t.id = v.topic_id \
             WHERE v.id = ?1 AND v.user_id = ?2 LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let mode: String = row.get::<String>(0).unwrap_or_default();
    let score: f64 = row.get::<f64>(1).unwrap_or(0.0);
    let feedback_raw: String = row.get::<String>(2).unwrap_or_default();
    let created_at: String = row.get::<String>(3).unwrap_or_default();
    let topic_name_col: String = row.get::<String>(4).unwrap_or_default();

    let feedback: Value = serde_json::from_str(&feedback_raw).unwrap_or(Value::Null);
    let topic_name = feedback
        .get("topic_name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            if topic_name_col.is_empty() {
                "Viva session".to_string()
            } else {
                topic_name_col.clone()
            }
        });
    let results = feedback
        .get("results")
        .cloned()
        .unwrap_or_else(|| json!([]));

    Ok(Some(json!({
        "topic_name": topic_name,
        "mode": mode,
        "score": score,
        "letter_grade": letter_grade(score),
        "created_at": created_at,
        "graded": !feedback.is_null(),
        "results": results,
    })))
}

async fn resolve_toast(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    let mut rows = db
        .query(
            "SELECT s.title, s.filler_word_count, s.wpm, s.created_at, \
                    COALESCE(m.word_count, 0), COALESCE(m.duration_seconds, 0), \
                    COALESCE(m.toast_score, 0), COALESCE(m.filler_breakdown, '{}') \
             FROM speaking_sessions s LEFT JOIN toast_metrics m ON m.session_id = s.id \
             WHERE s.id = ?1 AND s.user_id = ?2 LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let breakdown_raw: String = row.get::<String>(7).unwrap_or_default();
    let breakdown: Value =
        serde_json::from_str(&breakdown_raw).unwrap_or_else(|_| json!({}));
    Ok(Some(json!({
        "title": row.get::<String>(0).unwrap_or_default(),
        "filler_word_count": row.get::<i64>(1).unwrap_or(0),
        "wpm": row.get::<f64>(2).unwrap_or(0.0),
        "created_at": row.get::<String>(3).unwrap_or_default(),
        "word_count": row.get::<i64>(4).unwrap_or(0),
        "duration_seconds": row.get::<f64>(5).unwrap_or(0.0),
        "toast_score": row.get::<f64>(6).unwrap_or(0.0),
        "filler_breakdown": breakdown,
    })))
}

async fn resolve_quests(db: &DbPool, owner_id: &str) -> Result<Option<Value>, String> {
    let mut tracks: Vec<Value> = Vec::new();
    let mut rows = db
        .query(
            "SELECT track_name, current_level, xp FROM quest_tracks \
             WHERE user_id = ?1 ORDER BY rowid ASC",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        let raw: String = row.get::<String>(0).unwrap_or_default();
        let xp: i64 = row.get::<i64>(2).unwrap_or(0);
        tracks.push(json!({
            "track_name": raw,
            "title": crate::quest::track_title(&raw),
            "current_level": row.get::<i64>(1).unwrap_or(1),
            "xp": xp,
            "xp_to_next_level": crate::quest::xp_to_next_level(xp),
        }));
    }

    let mut completed: Vec<Value> = Vec::new();
    let mut total_xp: i64 = 0;
    let mut crows = db
        .query(
            "SELECT quest_id, track, xp, completed_at FROM quest_completions \
             WHERE user_id = ?1 ORDER BY completed_at DESC, rowid DESC LIMIT 20",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    while let Some(row) = crows.next().await.map_err(|e| e.to_string())? {
        let qid: String = row.get::<String>(0).unwrap_or_default();
        let track_raw: String = row.get::<String>(1).unwrap_or_default();
        let xp: i64 = row.get::<i64>(2).unwrap_or(0);
        total_xp += xp;
        completed.push(json!({
            "quest_id": qid,
            "title": crate::quest::quest_title(&qid),
            "track": track_raw,
            "track_title": crate::quest::track_title(&track_raw),
            "xp": xp,
            "completed_at": row.get::<String>(3).unwrap_or_default(),
        }));
    }

    if tracks.is_empty() && completed.is_empty() {
        return Ok(None);
    }
    Ok(Some(json!({
        "tracks": tracks,
        "completed": completed,
        "total_xp": total_xp,
    })))
}

async fn resolve_passes(db: &DbPool, owner_id: &str) -> Result<Option<Value>, String> {
    let mut passes: Vec<Value> = Vec::new();
    let mut claimed_count: i64 = 0;
    let mut rows = db
        .query(
            "SELECT benefit_name, provider, claim_url, is_claimed, claimed_at \
             FROM passes WHERE user_id = ?1 ORDER BY rowid ASC LIMIT 30",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        let name: String = row.get::<String>(0).unwrap_or_default();
        let provider: String = row.get::<String>(1).unwrap_or_default();
        let claim_url: String = row.get::<String>(2).unwrap_or_default();
        let is_claimed = row.get::<i64>(3).unwrap_or(0) != 0;
        if is_claimed {
            claimed_count += 1;
        }
        let claimed_at: Option<String> = row.get::<String>(4).ok().filter(|s| !s.is_empty());
        let description = crate::pass::describe(&name);
        passes.push(json!({
            "benefit_name": name,
            "provider": provider,
            "claim_url": claim_url,
            "description": description,
            "is_claimed": is_claimed,
            "claimed_at": claimed_at,
        }));
    }
    if passes.is_empty() {
        return Ok(None);
    }
    let total = passes.len() as i64;
    Ok(Some(json!({
        "passes": passes,
        "total": total,
        "claimed_count": claimed_count,
    })))
}

async fn resolve_gig(
    db: &DbPool,
    ref_id: &str,
    owner_id: &str,
) -> Result<Option<Value>, String> {
    // Prefer the exact profile; otherwise fall back to the owner's newest one.
    let mut rows = db
        .query(
            "SELECT id, skill, packages, pricing, created_at FROM gig_profiles \
             WHERE user_id = ?2 AND (id = ?1 OR id IS NOT NULL) \
             ORDER BY CASE WHEN id = ?1 THEN 0 ELSE 1 END, created_at DESC, rowid DESC LIMIT 1",
            libsql::params![ref_id.to_string(), owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let packages_raw: String = row.get::<String>(2).unwrap_or_default();
    let packages: Vec<String> = serde_json::from_str(&packages_raw).unwrap_or_default();
    Ok(Some(json!({
        "profile_id": row.get::<String>(0).unwrap_or_default(),
        "skill": row.get::<String>(1).unwrap_or_default(),
        "packages": packages,
        "pricing": row.get::<String>(3).unwrap_or_default(),
        "created_at": row.get::<String>(4).unwrap_or_default(),
    })))
}

async fn resolve_cal(db: &DbPool) -> Result<Option<Value>, String> {
    let mut events: Vec<Value> = Vec::new();
    let mut rows = db
        .query(
            "SELECT club_name, title, description, starts_at, ends_at, location \
             FROM cal_events WHERE is_public = 1 ORDER BY starts_at ASC, rowid ASC LIMIT 12",
            libsql::params![1i64],
        )
        .await
        .map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        events.push(json!({
            "club_name": row.get::<String>(0).unwrap_or_default(),
            "title": row.get::<String>(1).unwrap_or_default(),
            "description": row.get::<String>(2).unwrap_or_default(),
            "starts_at": row.get::<String>(3).unwrap_or_default(),
            "ends_at": row.get::<String>(4).unwrap_or_default(),
            "location": row.get::<String>(5).unwrap_or_default(),
        }));
    }
    if events.is_empty() {
        return Ok(None);
    }
    Ok(Some(json!({ "events": events })))
}

async fn resolve_portal(db: &DbPool, owner_id: &str) -> Result<Option<Value>, String> {
    // Non-sensitive account summary only: no credentials, no portal user ID.
    let mut rows = db
        .query(
            "SELECT id, portal_name, sync_status, last_sync_at FROM portal_accounts \
             WHERE user_id = ?1 ORDER BY rowid ASC LIMIT 1",
            libsql::params![owner_id.to_string()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = rows.next().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let account_id: String = row.get::<String>(0).unwrap_or_default();
    let portal_name: String = row.get::<String>(1).unwrap_or_default();
    let sync_status: String = row.get::<String>(2).unwrap_or_default();
    let last_sync_at: Option<String> = row.get::<String>(3).ok().filter(|s| !s.is_empty());

    let mut crows = db
        .query(
            "SELECT COUNT(*) FROM portal_snapshots WHERE portal_account_id = ?1",
            libsql::params![account_id.clone()],
        )
        .await
        .map_err(|e| e.to_string())?;
    let snapshots: i64 = match crows.next().await.map_err(|e| e.to_string())? {
        Some(r) => r.get::<i64>(0).unwrap_or(0),
        None => 0,
    };

    Ok(Some(json!({
        "portal_name": portal_name,
        "sync_status": sync_status,
        "last_sync_at": last_sync_at,
        "snapshots": snapshots,
    })))
}
