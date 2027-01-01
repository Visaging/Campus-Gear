//! PYQ Oracle module endpoints (Phase G v1 — manual paper/question entry).
//!
//! POST /pyq/upload         -> add a paper + questions (manual v1; OCR/AI extraction later)
//! POST /pyq/syllabus       -> upload syllabus topics for a course (upload-only)
//! GET  /pyq                -> list the user's courses with paper/question counts
//! GET  /pyq/{course_id}    -> course detail: papers, questions, topic likelihood (via idk_core)
//! GET  /pyq/topics/{course_id} -> topic vs syllabus likelihood comparison

use std::collections::HashMap;

use axum::{
    extract::{Path, State},
    http::HeaderMap,
    Json,
};
use chrono::Datelike;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;
use validator::Validate;

use crate::llm::LLM;
use crate::pyq_match::{match_questions, TopicMatch};
use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

// ── Request / response types ────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct UploadQuestion {
    pub question_text: String,
    #[serde(default)]
    pub marks: i32,
    #[serde(default)]
    pub topic_name: String,
}

#[derive(Deserialize, Validate)]
pub struct UploadRequest {
    #[validate(length(min = 1, max = 120, message = "course_name is required (max 120 characters)"))]
    pub course_name: String,
    #[serde(default)]
    #[validate(length(max = 32, message = "course_code must be at most 32 characters"))]
    pub course_code: String,
    #[serde(default)]
    #[validate(length(max = 200, message = "title must be at most 200 characters"))]
    pub title: String,
    #[serde(default)]
    pub year: i32,
    #[serde(default)]
    #[validate(length(max = 40, message = "exam_type must be at most 40 characters"))]
    pub exam_type: String,
    #[serde(default)]
    pub questions: Vec<UploadQuestion>,
}

#[derive(Serialize)]
pub struct UploadResponse {
    pub course_id: String,
    pub paper_id: String,
    pub questions_added: usize,
    pub topics_created: usize,
}

// ── Syllabus upload (upload-only, no questions) ────────────────────────────

#[derive(Deserialize, Serialize)]
pub struct SyllabusTopic {
    pub name: String,
    #[serde(default)]
    pub unit_order: i32,
}

#[derive(Deserialize, Validate)]
pub struct UploadSyllabusRequest {
    #[validate(length(min = 1, max = 120, message = "course_name is required (max 120 characters)"))]
    pub course_name: String,
    #[serde(default)]
    #[validate(length(max = 32, message = "course_code must be at most 32 characters"))]
    pub course_code: String,
    #[validate(length(min = 1, message = "at least one syllabus topic is required"))]
    pub topics: Vec<SyllabusTopic>,
}

#[derive(Serialize)]
pub struct UploadSyllabusResponse {
    pub course_id: String,
    pub syllabus_id: String,
    pub topics_created: usize,
}

// ── Topic vs syllabus likelihood ───────────────────────────────────────────

#[derive(Serialize)]
pub struct TopicLikelihood {
    pub topic_id: Option<String>,
    pub topic_name: String,
    pub syllabus_covered: bool,
    pub pyq_count: i32,
    pub year_weights: Vec<(i32, usize)>,
    pub likelihood: f32,
}

#[derive(Serialize)]
pub struct TopicsResponse {
    pub course_id: String,
    pub course_name: String,
    pub current_year: i32,
    pub topics: Vec<TopicLikelihood>,
}

#[derive(Serialize)]
pub struct CourseSummary {
    pub id: String,
    pub name: String,
    pub code: String,
    pub papers: i64,
    pub questions: i64,
}

#[derive(Serialize)]
pub struct CourseListResponse {
    pub courses: Vec<CourseSummary>,
}

#[derive(Serialize)]
pub struct CourseInfo {
    pub id: String,
    pub name: String,
    pub code: String,
}

#[derive(Serialize)]
pub struct PaperSummary {
    pub id: String,
    pub title: String,
    pub year: i32,
    pub exam_type: String,
    pub total_marks: i32,
    pub question_count: i64,
}

#[derive(Serialize)]
pub struct QuestionRow {
    pub id: String,
    pub question_text: String,
    pub marks: i32,
    pub year_seen: i32,
    pub topic_name: String,
}

#[derive(Serialize)]
pub struct TopicInsight {
    pub topic_id: Option<String>,
    pub topic_name: String,
    pub question_count: usize,
    pub total_marks: i32,
    pub year_weights: Vec<(i32, usize)>,
    pub likelihood: f32,
    pub syllabus_covered: bool,
}

#[derive(Deserialize, Validate)]
pub struct UploadFileRequest {
    #[validate(length(min = 1, max = 120, message = "course_name is required (max 120 characters)"))]
    pub course_name: String,
    #[serde(default)]
    #[validate(length(max = 32, message = "course_code must be at most 32 characters"))]
    pub course_code: String,
    #[serde(default)]
    #[validate(length(max = 200, message = "title must be at most 200 characters"))]
    pub title: String,
    #[serde(default)]
    pub year: i32,
    #[serde(default)]
    #[validate(length(max = 40, message = "exam_type must be at most 40 characters"))]
    pub exam_type: String,
    #[validate(length(min = 1, max = 200, message = "file_name is required"))]
    pub file_name: String,
    #[serde(default)]
    pub content_type: String,
    pub data_base64: String,
}

#[derive(Deserialize, Validate)]
pub struct UploadSyllabusFileRequest {
    #[validate(length(min = 1, max = 120, message = "course_name is required (max 120 characters)"))]
    pub course_name: String,
    #[serde(default)]
    #[validate(length(max = 32, message = "course_code must be at most 32 characters"))]
    pub course_code: String,
    #[validate(length(min = 1, max = 200, message = "file_name is required"))]
    pub file_name: String,
    #[serde(default)]
    pub content_type: String,
    pub data_base64: String,
}

#[derive(Serialize)]
pub struct CourseDetailResponse {
    pub course: CourseInfo,
    pub papers: Vec<PaperSummary>,
    pub questions: Vec<QuestionRow>,
    pub topics: Vec<TopicInsight>,
}

// ── Handlers ────────────────────────────────────────────────────────────────

/// GET /pyq — list the signed-in user's courses with PYQ counts.
pub async fn list_courses(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<CourseListResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT c.id, c.name, c.code,
                    (SELECT COUNT(*) FROM pyq_papers p WHERE p.course_id = c.id) AS papers,
                    (SELECT COUNT(*) FROM questions q JOIN pyq_papers p2 ON q.pyq_paper_id = p2.id WHERE p2.course_id = c.id) AS questions
             FROM courses c
             WHERE c.user_id = ?1 AND c.id NOT LIKE 'portal-sync-%'
             ORDER BY c.created_at DESC",
            libsql::params![user_id],
        )
        .await
        .map_err(|e| ApiError::internal("failed to list courses", e))?;

    let mut courses = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read course row", e))?
    {
        courses.push(CourseSummary {
            id: row.get::<String>(0).unwrap_or_default(),
            name: row.get::<String>(1).unwrap_or_default(),
            code: row.get::<String>(2).unwrap_or_default(),
            papers: row.get::<i64>(3).unwrap_or(0),
            questions: row.get::<i64>(4).unwrap_or(0),
        });
    }

    Ok(Json(CourseListResponse { courses }))
}

/// POST /pyq/upload — add a paper with questions manually (v1).
/// Creates the course + syllabus unit + topics on the fly if they don't exist.
pub async fn upload(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<UploadRequest>,
) -> Result<Json<UploadResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let course_name = req.course_name.trim().to_string();
    if course_name.is_empty() {
        return Err(ApiError::bad_request("course_name is required"));
    }
    if req.questions.is_empty() {
        return Err(ApiError::bad_request("at least one question is required"));
    }
    for (i, q) in req.questions.iter().enumerate() {
        if q.question_text.trim().is_empty() {
            return Err(ApiError::bad_request(format!(
                "question {}: question_text is required",
                i + 1
            )));
        }
        if q.marks < 0 {
            return Err(ApiError::bad_request(format!(
                "question {}: marks cannot be negative",
                i + 1
            )));
        }
    }
    if req.year != 0 && !(1950..=2100).contains(&req.year) {
        return Err(ApiError::bad_request("year must be between 1950 and 2100"));
    }

    // 1. Find or create the course (per user, name match case-insensitive).
    let course_id = {
        let mut rows = db
            .query(
                "SELECT id FROM courses WHERE user_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
                libsql::params![user_id.clone(), course_name.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up course", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read course row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO courses (id, user_id, code, name) VALUES (?1, ?2, ?3, ?4)",
                    libsql::params![
                        id.clone(),
                        user_id.clone(),
                        req.course_code.trim().to_string(),
                        course_name.clone()
                    ],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert course", e))?;
                id
            }
        }
    };

    // 2. Ensure a syllabus exists for the course (topics hang off a syllabus row).
    let syllabus_id = {
        let mut rows = db
            .query(
                "SELECT id FROM syllabi WHERE course_id = ?1 LIMIT 1",
                libsql::params![course_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up syllabus", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read syllabus row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO syllabi (id, course_id, unit_name, unit_order) VALUES (?1, ?2, 'General', 0)",
                    libsql::params![id.clone(), course_id.clone()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert syllabus", e))?;
                id
            }
        }
    };

    // 3. Resolve topic rows for questions that carry a topic name.
    let mut topics_created = 0usize;
    let mut topic_ids: Vec<Option<String>> = Vec::with_capacity(req.questions.len());
    let mut topic_cache: HashMap<String, String> = HashMap::new(); // lowercase name -> topic id

    for q in &req.questions {
        let name = q.topic_name.trim().to_string();
        if name.is_empty() {
            topic_ids.push(None);
            continue;
        }
        let key = name.to_lowercase();
        if let Some(id) = topic_cache.get(&key) {
            topic_ids.push(Some(id.clone()));
            continue;
        }
        let mut rows = db
            .query(
                "SELECT id FROM topics WHERE syllabus_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
                libsql::params![syllabus_id.clone(), name.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up topic", e))?;
        let topic_id = match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read topic row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO topics (id, syllabus_id, name) VALUES (?1, ?2, ?3)",
                    libsql::params![id.clone(), syllabus_id.clone(), name.clone()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert topic", e))?;
                topics_created += 1;
                id
            }
        };
        topic_cache.insert(key, topic_id.clone());
        topic_ids.push(Some(topic_id));
    }

    // 4. Insert the paper.
    let paper_id = Uuid::new_v4().to_string();
    let total_marks: i64 = req.questions.iter().map(|q| q.marks as i64).sum();
    let title = if req.title.trim().is_empty() {
        format!("{} {}", course_name, req.year)
    } else {
        req.title.trim().to_string()
    };
    db.execute(
        "INSERT INTO pyq_papers (id, course_id, title, year, exam_type, total_marks) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        libsql::params![
            paper_id.clone(),
            course_id.clone(),
            title,
            req.year as i64,
            req.exam_type.trim().to_string(),
            total_marks
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert paper", e))?;

    // 5. Insert the questions.
    for (i, q) in req.questions.iter().enumerate() {
        let qid = Uuid::new_v4().to_string();
        match &topic_ids[i] {
            Some(tid) => {
                db.execute(
                    "INSERT INTO questions (id, pyq_paper_id, topic_id, question_text, marks, year_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    libsql::params![
                        qid,
                        paper_id.clone(),
                        tid.clone(),
                        q.question_text.trim().to_string(),
                        q.marks as i64,
                        req.year as i64
                    ],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert question", e))?;
            }
            None => {
                db.execute(
                    "INSERT INTO questions (id, pyq_paper_id, question_text, marks, year_seen) VALUES (?1, ?2, ?3, ?4, ?5)",
                    libsql::params![
                        qid,
                        paper_id.clone(),
                        q.question_text.trim().to_string(),
                        q.marks as i64,
                        req.year as i64
                    ],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert question", e))?;
            }
        }
    }

    // 6. Refresh pyq_count on the course's topics.
    db.execute(
        "UPDATE topics SET pyq_count = (SELECT COUNT(*) FROM questions WHERE topic_id = topics.id) WHERE syllabus_id = ?1",
        libsql::params![syllabus_id.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to refresh topic counts", e))?;

    Ok(Json(UploadResponse {
        course_id,
        paper_id,
        questions_added: req.questions.len(),
        topics_created,
    }))
}

/// POST /pyq/syllabus — upload-only syllabus topics for a course.
/// No questions/papers are created; only course + syllabus + topic rows.
pub async fn upload_syllabus(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<UploadSyllabusRequest>,
) -> Result<Json<UploadSyllabusResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    validate_body(&req)?;

    let course_name = req.course_name.trim().to_string();
    let course_code = req.course_code.trim().to_string();

    if course_name.is_empty() {
        return Err(ApiError::bad_request("course_name is required"));
    }

    // 1. Find or create the course (per user, name match case-insensitive).
    let course_id = {
        let mut rows = db
            .query(
                "SELECT id FROM courses WHERE user_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
                libsql::params![user_id.clone(), course_name.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up course", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read course row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO courses (id, user_id, code, name) VALUES (?1, ?2, ?3, ?4)",
                    libsql::params![
                        id.clone(),
                        user_id.clone(),
                        course_code.clone(),
                        course_name.clone()
                    ],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert course", e))?;
                id
            }
        }
    };

    // 2. Find or create a syllabus for the course.
    let syllabus_id = {
        let mut rows = db
            .query(
                "SELECT id FROM syllabi WHERE course_id = ?1 LIMIT 1",
                libsql::params![course_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up syllabus", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read syllabus row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO syllabi (id, course_id, unit_name, unit_order) VALUES (?1, ?2, 'General', 0)",
                    libsql::params![id.clone(), course_id.clone()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert syllabus", e))?;
                id
            }
        }
    };

    // 3. Upsert topics under this syllabus.
    let mut topics_created = 0usize;
    for topic in &req.topics {
        let name = topic.name.trim();
        if name.is_empty() {
            continue;
        }
        let mut rows = db
            .query(
                "SELECT id FROM topics WHERE syllabus_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
                libsql::params![syllabus_id.clone(), name.to_string()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up topic", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read topic row", e))?
        {
            Some(_row) => {} // topic already exists
            None => {
                db.execute(
                    "INSERT INTO topics (id, syllabus_id, name, pyq_count) VALUES (?1, ?2, ?3, 0)",
                    libsql::params![
                        Uuid::new_v4().to_string(),
                        syllabus_id.clone(),
                        name.to_string(),
                    ],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert topic", e))?;
                topics_created += 1;
            }
        }
    }

    if topics_created > 0 {
        let _ = crate::streak::award_xp(&db, &user_id, 25).await;
    }

    Ok(Json(UploadSyllabusResponse {
        course_id,
        syllabus_id,
        topics_created,
    }))
}

/// GET /pyq/topics/{course_id} — topic vs syllabus likelihood comparison.
/// Returns each topic with its PYQ count, year weights and likelihood score.
pub async fn topics_likelihood(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Path(course_id): Path<String>,
) -> Result<Json<TopicsResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    // Verify course ownership.
    let course_name = {
        let mut rows = db
            .query(
                "SELECT name FROM courses WHERE id = ?1 AND user_id = ?2 LIMIT 1",
                libsql::params![course_id.clone(), user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up course", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read course row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => return Err(ApiError::not_found("course not found")),
        }
    };

    // 1. Fetch all topics for this course's syllabus.
    let mut topics = Vec::new();
    let mut rows = db
        .query(
            "SELECT id, name FROM topics WHERE syllabus_id = (SELECT id FROM syllabi WHERE course_id = ?1 LIMIT 1) ORDER BY name",
            libsql::params![course_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to fetch topics", e))?;
    while let Some(row) = rows.next().await.map_err(|e| ApiError::internal("failed to read topic row", e))? {
        let topic_id: String = row.get::<String>(0).unwrap_or_default();
        let topic_name: String = row.get::<String>(1).unwrap_or_default();

        // 2. PYQ count for this topic.
        let pyq_count: i32 = {
            let mut count_rows = db
                .query(
                    "SELECT COUNT(*) FROM questions q JOIN pyq_papers p ON q.pyq_paper_id = p.id WHERE q.topic_id = ?1 AND p.course_id = ?2",
                    libsql::params![topic_id.clone(), course_id.clone()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to count questions", e))?;
            count_rows
                .next()
                .await
                .map_err(|e| ApiError::internal("failed to read count row", e))?
                .map(|r| r.get::<i64>(0).unwrap_or(0) as i32)
                .unwrap_or(0)
        };

        // 3. Year weights from PYQs for this topic.
        let mut year_weights: Vec<(i32, usize)> = Vec::new();
        let mut yr_rows = db
            .query(
                "SELECT q.year_seen, COUNT(*) FROM questions q JOIN pyq_papers p ON q.pyq_paper_id = p.id WHERE q.topic_id = ?1 AND p.course_id = ?2 GROUP BY q.year_seen ORDER BY q.year_seen DESC",
                libsql::params![topic_id.clone(), course_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to fetch year weights", e))?;
        while let Some(yr) = yr_rows.next().await.map_err(|e| ApiError::internal("failed to read year row", e))? {
            year_weights.push((yr.get::<i32>(0).unwrap_or(0), yr.get::<i64>(1).unwrap_or(0) as usize));
        }

        // 4. Likelihood: recent PYQ presence raises likelihood.
        let mut likelihood = if pyq_count > 0 { 0.6 } else { 0.1 };
        for (year, count) in &year_weights {
            if *year >= chrono::Utc::now().year() - 2 {
                likelihood += 0.15 * (*count as f32);
            }
        }
        likelihood = likelihood.min(1.0);

        topics.push(TopicLikelihood {
            topic_id: Some(topic_id),
            topic_name,
            syllabus_covered: true,
            pyq_count,
            year_weights,
            likelihood,
        });
    }

    Ok(Json(TopicsResponse {
        course_id,
        course_name,
        current_year: chrono::Utc::now().year(),
        topics,
    }))
}

/// GET /pyq/{course_id} — course detail with papers, questions and
/// topic likelihood scores computed by `idk_core::pyq_clustering`.
pub async fn course_detail(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Path(course_id): Path<String>,
) -> Result<Json<CourseDetailResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    // Course must exist and belong to the user.
    let mut rows = db
        .query(
            "SELECT id, name, code FROM courses WHERE id = ?1 AND user_id = ?2",
            libsql::params![course_id.clone(), user_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to look up course", e))?;
    let course = match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read course row", e))?
    {
        Some(row) => CourseInfo {
            id: row.get::<String>(0).unwrap_or_default(),
            name: row.get::<String>(1).unwrap_or_default(),
            code: row.get::<String>(2).unwrap_or_default(),
        },
        None => return Err(ApiError::not_found(format!("course '{course_id}' not found"))),
    };

    // Papers.
    let mut paper_rows = db
        .query(
            "SELECT p.id, p.title, p.year, p.exam_type, p.total_marks,
                    (SELECT COUNT(*) FROM questions q WHERE q.pyq_paper_id = p.id)
             FROM pyq_papers p
             WHERE p.course_id = ?1
             ORDER BY p.year DESC, p.created_at DESC",
            libsql::params![course_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to list papers", e))?;

    let mut papers = Vec::new();
    while let Some(row) = paper_rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read paper row", e))?
    {
        papers.push(PaperSummary {
            id: row.get::<String>(0).unwrap_or_default(),
            title: row.get::<String>(1).unwrap_or_default(),
            year: row.get::<i64>(2).unwrap_or(0) as i32,
            exam_type: row.get::<String>(3).unwrap_or_default(),
            total_marks: row.get::<i64>(4).unwrap_or(0) as i32,
            question_count: row.get::<i64>(5).unwrap_or(0),
        });
    }

    // Questions (with topic names) + core clustering input.
    let mut qrows = db
        .query(
            "SELECT q.id, q.question_text, q.marks, q.year_seen, COALESCE(t.name, ''), COALESCE(q.topic_id, '')
             FROM questions q
             JOIN pyq_papers p ON q.pyq_paper_id = p.id
             LEFT JOIN topics t ON q.topic_id = t.id
             WHERE p.course_id = ?1
             ORDER BY q.year_seen DESC, q.created_at DESC",
            libsql::params![course_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to list questions", e))?;

    let mut core_questions: Vec<idk_core::pyq_clustering::Question> = Vec::new();
    let mut topic_names: HashMap<String, String> = HashMap::new();
    let mut questions: Vec<QuestionRow> = Vec::new();

    while let Some(row) = qrows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read question row", e))?
    {
        let id = row.get::<String>(0).unwrap_or_default();
        let question_text = row.get::<String>(1).unwrap_or_default();
        let marks = row.get::<i64>(2).unwrap_or(0) as i32;
        let year_seen = row.get::<i64>(3).unwrap_or(0) as i32;
        let topic_name = row.get::<String>(4).unwrap_or_default();
        let topic_id_raw = row.get::<String>(5).unwrap_or_default();

        let topic_id = if topic_id_raw.is_empty() {
            None
        } else {
            Some(topic_id_raw)
        };
        if let Some(tid) = &topic_id {
            topic_names.insert(tid.clone(), topic_name.clone());
        }

        questions.push(QuestionRow {
            id: id.clone(),
            question_text,
            marks,
            year_seen,
            topic_name,
        });
        core_questions.push(idk_core::pyq_clustering::Question {
            id,
            pyq_paper_id: String::new(), // not needed when clustering by topic
            topic_id,
            question_text: String::new(), // not needed when clustering by topic
            marks,
            year_seen,
        });
    }

    // Cluster + likelihood via idk_core.
    let current_year = chrono::Utc::now().year();
    let clusters = idk_core::pyq_clustering::cluster_pyqs(&core_questions, &topic_names);
    let mut covered_ids = std::collections::HashSet::new();
    let mut topics: Vec<TopicInsight> = clusters
        .iter()
        .map(|c| {
            if let Some(tid) = &c.topic_id {
                covered_ids.insert(tid.clone());
            }
            TopicInsight {
                topic_id: c.topic_id.clone(),
                topic_name: c.topic_name.clone(),
                question_count: c.question_count,
                total_marks: c.total_marks,
                year_weights: c.year_weights.clone(),
                likelihood: idk_core::pyq_clustering::likelihood_score(c, current_year),
                syllabus_covered: c.topic_id.is_some(),
            }
        })
        .collect();

    // Include syllabus topics that have 0 PYQ questions yet so coverage gaps are visible.
    if let Ok(mut srows) = db
        .query(
            "SELECT t.id, t.name FROM topics t \
             JOIN syllabi s ON t.syllabus_id = s.id \
             WHERE s.course_id = ?1 ORDER BY t.name ASC",
            libsql::params![course_id.clone()],
        )
        .await
    {
        while let Ok(Some(row)) = srows.next().await {
            let tid = row.get::<String>(0).unwrap_or_default();
            let tname = row.get::<String>(1).unwrap_or_default();
            if !tid.is_empty() && !covered_ids.contains(&tid) {
                topics.push(TopicInsight {
                    topic_id: Some(tid),
                    topic_name: tname,
                    question_count: 0,
                    total_marks: 0,
                    year_weights: Vec::new(),
                    likelihood: 0.1,
                    syllabus_covered: true,
                });
            }
        }
    }

    Ok(Json(CourseDetailResponse {
        course,
        papers,
        questions,
        topics,
    }))
}

/// POST /pyq/upload-file — parse PDF/image/text PYQ file into questions + topics.
pub async fn upload_file(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<UploadFileRequest>,
) -> Result<Json<UploadResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let (bytes, kind) = crate::pyq_extract::decode_and_validate_upload(
        &req.file_name,
        &req.content_type,
        &req.data_base64,
    )
    .map_err(ApiError::bad_request)?;

    let extracted_text = crate::pyq_extract::extract_text_from_upload(&bytes, kind)
        .await
        .map_err(ApiError::unprocessable)?;

    // Collect existing syllabus topic names for smarter auto-tagging.
    let mut known_topics = Vec::new();
    if let Ok(mut rows) = db
        .query(
            "SELECT t.name FROM topics t \
             JOIN syllabi s ON t.syllabus_id = s.id \
             JOIN courses c ON s.course_id = c.id \
             WHERE c.user_id = ?1 AND c.name = ?2 COLLATE NOCASE",
            libsql::params![user_id, req.course_name.trim().to_string()],
        )
        .await
    {
        while let Ok(Some(row)) = rows.next().await {
            let t = row.get::<String>(0).unwrap_or_default();
            if !t.is_empty() {
                known_topics.push(t);
            }
        }
    }

    let parsed = crate::pyq_extract::parse_paper_text(&extracted_text, &known_topics);
    if parsed.is_empty() {
        return Err(ApiError::unprocessable(
            "No exam questions could be detected in that file. Try numbered lines like 'Q1. ... (10 marks)' or add manually.",
        ));
    }

    let year = if (1950..=2100).contains(&req.year) {
        req.year
    } else {
        chrono::Utc::now().year()
    };
    let forward = UploadRequest {
        course_name: req.course_name,
        course_code: req.course_code,
        title: if req.title.trim().is_empty() {
            req.file_name
        } else {
            req.title
        },
        year,
        exam_type: if req.exam_type.trim().is_empty() {
            "final".to_string()
        } else {
            req.exam_type
        },
        questions: parsed
            .into_iter()
            .map(|q| UploadQuestion {
                question_text: q.question_text,
                marks: q.marks,
                topic_name: q.topic_name,
            })
            .collect(),
    };
    upload(State(db), headers, Json(forward)).await
}

/// POST /pyq/syllabus-file — parse PDF/image/text syllabus file into topics.
pub async fn upload_syllabus_file(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<UploadSyllabusFileRequest>,
) -> Result<Json<UploadSyllabusResponse>, ApiError> {
    let _user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let (bytes, kind) = crate::pyq_extract::decode_and_validate_upload(
        &req.file_name,
        &req.content_type,
        &req.data_base64,
    )
    .map_err(ApiError::bad_request)?;

    let extracted_text = crate::pyq_extract::extract_text_from_upload(&bytes, kind)
        .await
        .map_err(ApiError::unprocessable)?;

    let parsed = crate::pyq_extract::parse_syllabus_text(&extracted_text);
    if parsed.is_empty() {
        return Err(ApiError::unprocessable(
            "No syllabus topics could be detected in that file. Try comma- or line-separated topics.",
        ));
    }

    let forward = UploadSyllabusRequest {
        course_name: req.course_name,
        course_code: req.course_code,
        topics: parsed
            .into_iter()
            .map(|t| SyllabusTopic {
                name: t.name,
                unit_order: t.unit_order,
            })
            .collect(),
    };
    upload_syllabus(State(db), headers, Json(forward)).await
}

#[derive(Deserialize, Validate)]
pub struct TopicSummaryRequest {
    #[validate(length(min = 1, max = 2000, message = "topic name is required"))]
    pub topic_name: String,
    #[validate(length(min = 1, max = 5000, message = "context is required"))]
    pub context: String,
}

#[derive(Serialize)]
pub struct TopicSummaryResponse {
    pub summary: String,
}

/// POST /pyq/ai-topic-summary — generate an AI-powered summary for a topic based on PYQ context.
pub async fn generate_topic_summary(
    _headers: HeaderMap,
    Json(req): Json<TopicSummaryRequest>,
) -> Result<Json<TopicSummaryResponse>, ApiError> {
    validate_body(&req)?;

    let llm = LLM::from_env();

    if !llm.is_available() {
        return Ok(Json(TopicSummaryResponse {
            summary: "AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI topic summaries.".to_string(),
        }));
    }

    let prompt = format!(
        "Summarize the topic \"{}\" for a student exam prep context. PYQ context: {}. \
         Keep it concise, exam-focused, and highlight key concepts. \
         Return ONLY JSON: {{\"summary\": \"concise topic summary text\"}}",
        req.topic_name.trim(),
        req.context.trim()
    );

    let Some(Value::Object(obj)) = llm.generate_json(&prompt).await else {
        return Ok(Json(TopicSummaryResponse {
            summary: "Could not generate AI topic summary. Please try again later.".to_string(),
        }));
    };

    let summary = obj.get("summary")
        .and_then(|v| v.as_str())
        .unwrap_or("No summary generated.")
        .to_string();

    Ok(Json(TopicSummaryResponse { summary }))
}

#[derive(Deserialize, Validate)]
pub struct MockPaperRequest {
    #[validate(length(min = 1, max = 200, message = "course name is required"))]
    pub course_name: String,
    #[validate(length(min = 1, max = 5000, message = "syllabus topics are required"))]
    pub syllabus_topics: String,
    #[validate(range(min = 1, max = 10, message = "count must be 1-10"))]
    pub count: Option<usize>,
}

#[derive(Serialize)]
pub struct MockPaperResponse {
    pub questions: Vec<MockQuestion>,
}

#[derive(Serialize)]
pub struct MockQuestion {
    pub question_text: String,
    pub marks: i32,
    pub topic_name: String,
    pub difficulty: String,
}

/// POST /pyq/ai-mock-paper — generate AI-powered mock PYQ questions for exam prep.
pub async fn generate_mock_paper(
    _headers: HeaderMap,
    Json(req): Json<MockPaperRequest>,
) -> Result<Json<MockPaperResponse>, ApiError> {
    validate_body(&req)?;

    let count = req.count.unwrap_or(5).clamp(1, 10);
    let llm = LLM::from_env();

    if !llm.is_available() {
        return Ok(Json(MockPaperResponse {
            questions: vec![MockQuestion {
                question_text: "AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI mock papers.".to_string(),
                marks: 0,
                topic_name: "General".to_string(),
                difficulty: "easy".to_string(),
            }],
        }));
    }

    let prompt = format!(
        "Generate {} mock previous-year exam questions for the course \"{}\". \
         Syllabus topics: {}. \
         Each question needs: question_text, marks (1-20), topic_name (from syllabus), difficulty (easy/medium/hard). \
         Return ONLY JSON: {{\"questions\": [{{\"question_text\": \"...\", \"marks\": 10, \"topic_name\": \"...\", \"difficulty\": \"...\"}}]}}",
        count,
        req.course_name.trim(),
        req.syllabus_topics.trim()
    );

    let Some(Value::Object(obj)) = llm.generate_json(&prompt).await else {
        return Ok(Json(MockPaperResponse {
            questions: vec![],
        }));
    };

    let questions_arr = obj.get("questions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let questions: Vec<MockQuestion> = questions_arr
        .into_iter()
        .filter_map(|q| {
            let question_text = q.get("question_text")?.as_str()?.to_string();
            let marks = q.get("marks")?.as_i64()?.clamp(1, 20) as i32;
            let topic_name = q.get("topic_name")?.as_str()?.to_string();
            let difficulty = q.get("difficulty")?.as_str()?.to_string();
            Some(MockQuestion {
                question_text,
                marks,
                topic_name,
                difficulty,
            })
        })
        .collect();

    Ok(Json(MockPaperResponse { questions }))
}

/// POST /pyq/batch-upload — unified syllabus + multiple papers upload flow.
///
/// Creates/finds a course, parses the syllabus file into topics, then for each
/// uploaded paper: extracts text, parses questions, AI-matches each question
/// against the syllabus topics (with keyword fallback), inserts the paper
/// (storing file_name/file_type) and its questions (storing topic match
/// confidence + out_of_syllabus flag).
pub async fn batch_upload(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<BatchUploadRequest>,
) -> Result<Json<BatchUploadResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let course_name = req.course_name.trim().to_string();
    if course_name.is_empty() {
        return Err(ApiError::bad_request("course_name is required"));
    }
    if req.papers.is_empty() {
        return Err(ApiError::bad_request("at least one paper is required"));
    }
    if req.syllabus_file_name.trim().is_empty() {
        return Err(ApiError::bad_request("syllabus file is required"));
    }

    let year = if (1950..=2100).contains(&req.year) {
        req.year
    } else {
        chrono::Utc::now().year()
    };

    // ── 1. Find or create the course ──────────────────────────────
    let course_id = {
        let mut rows = db
            .query(
                "SELECT id FROM courses WHERE user_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
                libsql::params![user_id.clone(), course_name.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up course", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read course row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO courses (id, user_id, code, name) VALUES (?1, ?2, ?3, ?4)",
                    libsql::params![
                        id.clone(),
                        user_id.clone(),
                        req.course_code.trim().to_string(),
                        course_name.clone()
                    ],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert course", e))?;
                id
            }
        }
    };

    // ── 2. Find or create a syllabus for the course ───────────────
    let syllabus_id = {
        let mut rows = db
            .query(
                "SELECT id FROM syllabi WHERE course_id = ?1 LIMIT 1",
                libsql::params![course_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up syllabus", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read syllabus row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO syllabi (id, course_id, unit_name, unit_order) VALUES (?1, ?2, 'General', 0)",
                    libsql::params![id.clone(), course_id.clone()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert syllabus", e))?;
                id
            }
        }
    };

    // ── 3. Parse syllabus file into topics ────────────────────────
    let (bytes, kind) = crate::pyq_extract::decode_and_validate_upload(
        &req.syllabus_file_name,
        &req.syllabus_content_type,
        &req.syllabus_data_base64,
    )
    .map_err(ApiError::bad_request)?;
    let syllabus_text = crate::pyq_extract::extract_text_from_upload(&bytes, kind)
        .await
        .map_err(ApiError::unprocessable)?;
    let parsed_topics = crate::pyq_extract::parse_syllabus_text(&syllabus_text);
    if parsed_topics.is_empty() {
        return Err(ApiError::unprocessable(
            "No syllabus topics could be detected in the syllabus file.",
        ));
    }

    // Collect syllabus topic names (preserve order; dedupe case-insensitively).
    let mut topic_names: Vec<String> = Vec::new();
    let mut seen_lower: HashMap<String, ()> = HashMap::new();
    let mut topics_created = 0usize;
    for t in &parsed_topics {
        let name = t.name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let key = name.to_ascii_lowercase();
        if seen_lower.contains_key(&key) {
            continue;
        }
        seen_lower.insert(key, ());
        // Upsert topic row.
        let mut rows = db
            .query(
                "SELECT id FROM topics WHERE syllabus_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
                libsql::params![syllabus_id.clone(), name.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up topic", e))?;
        let topic_exists = rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read topic row", e))?
            .is_some();
        if !topic_exists {
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO topics (id, syllabus_id, name, pyq_count) VALUES (?1, ?2, ?3, 0)",
                libsql::params![id.clone(), syllabus_id.clone(), name.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert topic", e))?;
            topics_created += 1;
        }
        topic_names.push(name);
    }

    // ── 4. Build the LLM once (question matching runs with bounded concurrency) ──
    let llm = LLM::from_env();

    // ── 5. Process each paper ─────────────────────────────────────
    let mut papers_created = 0usize;
    let mut questions_added = 0usize;

    for paper in &req.papers {
        let file_name = paper.file_name.trim().to_string();
        if file_name.is_empty() {
            continue;
        }

        let (bytes, kind) = crate::pyq_extract::decode_and_validate_upload(
            &file_name,
            &paper.content_type,
            &paper.data_base64,
        )
        .map_err(ApiError::bad_request)?;
        let extracted_text = crate::pyq_extract::extract_text_from_upload(&bytes, kind)
            .await
            .map_err(ApiError::unprocessable)?;
        let parsed = crate::pyq_extract::parse_paper_text(&extracted_text, &topic_names);
        if parsed.is_empty() {
            continue; // skip papers with no detectable questions
        }

        let paper_title = if paper.title.trim().is_empty() {
            file_name.clone()
        } else {
            paper.title.trim().to_string()
        };
        let paper_year = if (1950..=2100).contains(&paper.year) {
            paper.year
        } else {
            year
        };
        let exam_type = if paper.exam_type.trim().is_empty() {
            "final".to_string()
        } else {
            paper.exam_type.trim().to_string()
        };

        // Insert paper (with file_name/file_type columns from migration 010).
        let paper_id = Uuid::new_v4().to_string();
        let total_marks: i64 = parsed.iter().map(|q| q.marks as i64).sum();
        db.execute(
            "INSERT INTO pyq_papers (id, course_id, title, year, exam_type, total_marks, file_name, file_type) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            libsql::params![
                paper_id.clone(),
                course_id.clone(),
                paper_title,
                paper_year as i64,
                exam_type,
                total_marks,
                file_name,
                kind.mime().to_string(),
            ],
        )
        .await
        .map_err(|e| ApiError::internal("failed to insert paper", e))?;
        papers_created += 1;

        // AI-match each question against syllabus topics (parallel, bounded).
        let question_texts: Vec<String> = parsed.iter().map(|q| q.question_text.clone()).collect();
        let matches = match_questions(&llm, &question_texts, &topic_names).await;

        // Insert questions with match confidence + out_of_syllabus flag.
        for (i, q) in parsed.iter().enumerate() {
            let qid = Uuid::new_v4().to_string();
            let m = matches.get(i).cloned().unwrap_or_else(|| TopicMatch {
                topic_name: "General".to_string(),
                confidence: 0.3,
                out_of_syllabus: false,
            });
            let topic_row = resolve_topic_id(&db, &syllabus_id, &m.topic_name).await;
            let is_out = if m.out_of_syllabus { 1 } else { 0 };
            db.execute(
                "INSERT INTO questions (id, pyq_paper_id, topic_id, question_text, marks, year_seen, topic_match_confidence, out_of_syllabus) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                libsql::params![
                    qid,
                    paper_id.clone(),
                    topic_row,
                    q.question_text.trim().to_string(),
                    q.marks as i64,
                    paper_year as i64,
                    m.confidence,
                    is_out,
                ],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert question", e))?;
            questions_added += 1;
        }
    }

    if papers_created == 0 {
        return Err(ApiError::unprocessable(
            "No papers with detectable questions were uploaded.",
        ));
    }

    // Refresh topic counts.
    let _ = db
        .execute(
            "UPDATE topics SET pyq_count = (SELECT COUNT(*) FROM questions WHERE topic_id = topics.id) WHERE syllabus_id = ?1",
            libsql::params![syllabus_id.clone()],
        )
        .await;

    Ok(Json(BatchUploadResponse {
        course_id,
        syllabus_id,
        topics_created,
        papers_created,
        questions_added,
    }))
}

/// Resolve an existing topic row under `syllabus_id` by name (case-insensitive),
/// inserting it if missing. Returns the topic id (or None on DB failure).
async fn resolve_topic_id(
    db: &DbPool,
    syllabus_id: &str,
    topic_name: &str,
) -> Option<String> {
    let name = topic_name.trim();
    if name.is_empty() {
        return None;
    }
    let mut rows = db
        .query(
            "SELECT id FROM topics WHERE syllabus_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
            libsql::params![syllabus_id.to_string(), name.to_string()],
        )
        .await
        .ok()?;
    let row = rows.next().await.ok()??;
    let id: Option<String> = row.get::<String>(0).ok();
    if id.is_some() {
        return id;
    }
    // Insert the matched (possibly new) topic so count refreshes work.
    let id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO topics (id, syllabus_id, name, pyq_count) VALUES (?1, ?2, ?3, 0)",
        libsql::params![id.clone(), syllabus_id.to_string(), name.to_string()],
    )
    .await
    .ok()?;
    Some(id)
}

/// Batch-upload request / response types.

#[derive(Deserialize, Validate)]
pub struct BatchUploadRequest {
    #[validate(length(min = 1, max = 120, message = "course_name is required (max 120 characters)"))]
    pub course_name: String,
    #[serde(default)]
    #[validate(length(max = 32, message = "course_code must be at most 32 characters"))]
    pub course_code: String,
    #[validate(length(min = 1, message = "at least one paper is required"))]
    pub papers: Vec<BatchPaper>,
    #[serde(default)]
    pub year: i32,
    #[serde(default)]
    #[validate(length(max = 40, message = "exam_type must be at most 40 characters"))]
    pub exam_type: String,
    #[validate(length(min = 1, max = 200, message = "syllabus file_name is required"))]
    pub syllabus_file_name: String,
    #[serde(default)]
    pub syllabus_content_type: String,
    pub syllabus_data_base64: String,
}

#[derive(Deserialize, Serialize, Validate)]
pub struct BatchPaper {
    #[validate(length(min = 1, max = 200, message = "paper file_name is required"))]
    pub file_name: String,
    #[serde(default)]
    pub content_type: String,
    pub data_base64: String,
    #[serde(default)]
    #[validate(length(max = 200, message = "title must be at most 200 characters"))]
    pub title: String,
    #[serde(default)]
    pub year: i32,
    #[serde(default)]
    #[validate(length(max = 40, message = "exam_type must be at most 40 characters"))]
    pub exam_type: String,
}

#[derive(Serialize)]
pub struct BatchUploadResponse {
    pub course_id: String,
    pub syllabus_id: String,
    pub topics_created: usize,
    pub papers_created: usize,
    pub questions_added: usize,
}
