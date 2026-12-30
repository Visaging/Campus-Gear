//! GapMap module endpoints (Phase G v1 — manual internal marks → gap report).
//!
//! POST /gap/marks   -> save internal marks for a course, run idk_core::gap_analysis,
//!                      persist the report (gap_reports + gap_snapshots)
//! GET  /gap/report  -> latest saved report (optional ?course_id=...)

use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};

use crate::llm::LLM;
use serde_json::Value;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};
use idk_core::gap_analysis::{analyze_gaps, GapReport, TopicCoverage};
use idk_core::weightage::{compute_weightage, TopicWeightageInput};

// ── Request / response types ────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct MarkEntry {
    pub topic_name: String,
    pub marks: f32,
    pub max_marks: f32,
}

#[derive(Deserialize, Validate)]
pub struct MarksRequest {
    #[validate(length(min = 1, max = 128, message = "course_id is required (max 128 characters)"))]
    pub course_id: String,
    #[serde(default)]
    pub topics: Vec<MarkEntry>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CategorySummary {
    pub category: String,
    pub avg_pct: f32,
    pub subject_count: usize,
    pub weak_count: usize,
    pub status: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SemesterSummary {
    pub semester: i64,
    pub avg_pct: f32,
    pub subject_count: usize,
    pub weak_count: usize,
}

#[derive(Serialize)]
pub struct ReportResponse {
    pub report_id: String,
    #[serde(flatten)]
    pub report: GapReport,
    #[serde(default)]
    pub categories: Vec<CategorySummary>,
    #[serde(default)]
    pub semesters: Vec<SemesterSummary>,
}

/// Map a subject name or code to a broad skill/academic category.
pub fn categorize_subject(name: &str) -> &'static str {
    let s = name.to_ascii_lowercase();
    if ["program", "python", "java", "c++", "data structure", "dsa", "algorithm", "coding", "software", "web", "sql", "dbms", "database", "oop", "javascript", "csh", "csp"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "Programming";
    }
    if ["communicat", "english", "soft skill", "presentation", "writing", "aptitude", "humanities", "ethics", "pch", "tgp"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "Communication";
    }
    if ["math", "calculus", "linear algebra", "matrix", "probabil", "stat", "discrete", "differential", "smt", "mth"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "Mathematics";
    }
    if ["physic", "optics", "quantum", "mechanic", "laser", "wave", "sph", "phy"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "Physics";
    }
    if ["electronic", "circuit", "digital", "analog", "microprocess", "vlsi", "signal", "ece", "ect", "bjt", "cmos", "embedded"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "Electronics";
    }
    if ["operating system", "network", "computer org", "architecture", "compiler", "cloud", "linux", "security", "crypto", "distributed"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "Systems";
    }
    if ["cad", "drawing", "workshop", "design", "graphic", "mechatronic", "manufactur"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "Design & Workshop";
    }
    "Core"
}

fn extract_sem_tag(topic_name: &str) -> Option<i64> {
    let re = regex_lite::Regex::new(r"(?i)sem(?:ester)?\s*(\d{1,2})\b").ok()?;
    re.captures(topic_name)?.get(1)?.as_str().parse::<i64>().ok().filter(|s| (1..=12).contains(s))
}

fn build_summaries(report: &GapReport) -> (Vec<CategorySummary>, Vec<SemesterSummary>) {
    use std::collections::BTreeMap;

    let mut cat_map: BTreeMap<String, (f32, usize, usize)> = BTreeMap::new();
    let mut sem_map: BTreeMap<i64, (f32, usize, usize)> = BTreeMap::new();

    for t in &report.weak_topics {
        let cat = categorize_subject(&t.topic_name).to_string();
        let entry = cat_map.entry(cat).or_insert((0.0, 0, 0));
        entry.0 += t.marks_pct;
        entry.1 += 1;
        entry.2 += 1;
        if let Some(sem) = extract_sem_tag(&t.topic_name) {
            let se = sem_map.entry(sem).or_insert((0.0, 0, 0));
            se.0 += t.marks_pct;
            se.1 += 1;
            se.2 += 1;
        }
    }
    for t in &report.strong_topics {
        let cat = categorize_subject(&t.topic_name).to_string();
        let entry = cat_map.entry(cat).or_insert((0.0, 0, 0));
        entry.0 += t.marks_pct;
        entry.1 += 1;
        if let Some(sem) = extract_sem_tag(&t.topic_name) {
            let se = sem_map.entry(sem).or_insert((0.0, 0, 0));
            se.0 += t.marks_pct;
            se.1 += 1;
        }
    }

    let mut categories: Vec<CategorySummary> = cat_map
        .into_iter()
        .map(|(category, (sum, count, weak_count))| {
            let avg = if count > 0 { ((sum / count as f32) * 10.0).round() / 10.0 } else { 0.0 };
            let status = if avg < 60.0 {
                "weak"
            } else if avg < 75.0 {
                "watch"
            } else {
                "strong"
            }
            .to_string();
            CategorySummary {
                category,
                avg_pct: avg,
                subject_count: count,
                weak_count,
                status,
            }
        })
        .collect();
    categories.sort_by(|a, b| a.avg_pct.partial_cmp(&b.avg_pct).unwrap_or(std::cmp::Ordering::Equal));

    let semesters: Vec<SemesterSummary> = sem_map
        .into_iter()
        .map(|(semester, (sum, count, weak_count))| SemesterSummary {
            semester,
            avg_pct: if count > 0 { ((sum / count as f32) * 10.0).round() / 10.0 } else { 0.0 },
            subject_count: count,
            weak_count,
        })
        .collect();

    (categories, semesters)
}

fn to_response(report_id: String, report: GapReport) -> ReportResponse {
    let (categories, semesters) = build_summaries(&report);
    ReportResponse {
        report_id,
        report,
        categories,
        semesters,
    }
}

/// Extract deduplicated (topic_id, name, marks, max_marks) across multiple
/// portal snapshot JSON payloads and semesters.
fn collect_portal_coverage(payloads: &[serde_json::Value]) -> Vec<TopicCoverage> {
    use std::collections::HashSet;

    let mut seen: HashSet<String> = HashSet::new();
    let mut coverage: Vec<TopicCoverage> = Vec::new();
    let mut idx = 0usize;

    for val in payloads {
        let default_sem = val
            .get("semester")
            .or_else(|| val.get("profile").and_then(|p| p.get("semester")))
            .and_then(|v| {
                v.as_i64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
            })
            .filter(|s| (1..=12).contains(s));

        for key in ["marks", "subjects", "courses", "records", "attendance"] {
            let Some(items) = val.get(key).and_then(|v| v.as_array()) else {
                continue;
            };
            for item in items {
                let raw_name = item
                    .get("subject")
                    .or_else(|| item.get("course_name"))
                    .or_else(|| item.get("course"))
                    .or_else(|| item.get("name"))
                    .or_else(|| item.get("title"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if raw_name.is_empty() {
                    continue;
                }
                let sem = item
                    .get("semester")
                    .and_then(|v| {
                        v.as_i64()
                            .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
                    })
                    .filter(|s| (1..=12).contains(s))
                    .or(default_sem);

                let (marks, max_marks, weightage) = if let Some(m) = item
                    .get("marks")
                    .or_else(|| item.get("obtained"))
                    .and_then(|v| v.as_f64())
                {
                    let mx = item
                        .get("max_marks")
                        .or_else(|| item.get("total"))
                        .and_then(|v| v.as_f64())
                        .unwrap_or(100.0)
                        .max(1.0);
                    (m as f32, mx as f32, 80.0)
                } else if let Some(pct) = item
                    .get("attendance_pct")
                    .or_else(|| item.get("percentage"))
                    .and_then(|v| v.as_f64())
                {
                    (pct as f32, 100.0, 65.0)
                } else if let (Some(att), Some(del)) = (
                    item.get("attended").and_then(|v| v.as_f64()),
                    item.get("delivered").and_then(|v| v.as_f64()).filter(|d| *d > 0.0),
                ) {
                    (att as f32, del as f32, 65.0)
                } else {
                    continue;
                };

                let dedup_key = format!("{}|{}", sem.unwrap_or(0), raw_name.to_ascii_lowercase());
                if !seen.insert(dedup_key) {
                    continue;
                }

                let display_name = match sem {
                    Some(s) if !raw_name.to_ascii_lowercase().contains("sem") => {
                        format!("{raw_name} · Sem {s}")
                    }
                    _ => raw_name.to_string(),
                };
                coverage.push(TopicCoverage {
                    topic_id: format!("portal:{idx}"),
                    topic_name: display_name,
                    internal_marks: Some(marks.clamp(0.0, max_marks)),
                    max_marks: Some(max_marks),
                    weightage_score: weightage,
                    pyq_count: 0,
                });
                idx += 1;
            }
        }
    }

    coverage
}

#[derive(Deserialize)]
pub struct ReportQuery {
    pub course_id: Option<String>,
}

// ── Handlers ────────────────────────────────────────────────────────────────

/// POST /gap/marks — replace the user's internal marks for a course and
/// generate + persist a fresh gap report.
pub async fn submit_marks(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<MarksRequest>,
) -> Result<Json<ReportResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    if req.topics.is_empty() {
        return Err(ApiError::bad_request(
            "at least one topic with marks is required",
        ));
    }
    for (i, t) in req.topics.iter().enumerate() {
        if t.topic_name.trim().is_empty() {
            return Err(ApiError::bad_request(format!(
                "topic {}: topic_name is required",
                i + 1
            )));
        }
        if t.max_marks.is_nan() || t.max_marks <= 0.0 {
            return Err(ApiError::bad_request(format!(
                "topic {}: max_marks must be greater than 0",
                i + 1
            )));
        }
        if t.marks < 0.0 || t.marks > t.max_marks {
            return Err(ApiError::bad_request(format!(
                "topic {}: marks must be between 0 and max_marks",
                i + 1
            )));
        }
    }

    // Course must exist and belong to the user.
    let mut rows = db
        .query(
            "SELECT name FROM courses WHERE id = ?1 AND user_id = ?2",
            libsql::params![req.course_id.clone(), user_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to look up course", e))?;
    let course_name = match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read course row", e))?
    {
        Some(row) => row.get::<String>(0).unwrap_or_default(),
        None => {
            return Err(ApiError::not_found(format!(
                "course '{}' not found",
                req.course_id
            )))
        }
    };

    // Replace previously saved marks for this user + course.
    db.execute(
        "DELETE FROM internal_marks WHERE user_id = ?1 AND course_id = ?2",
        libsql::params![user_id.clone(), req.course_id.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to clear old marks", e))?;

    // Save the marks and resolve each topic against the course's syllabus topics.
    let mut resolved: Vec<(String, String, i32)> = Vec::new(); // (topic_id, topic_name, pyq_count)
    for t in &req.topics {
        let topic_name = t.topic_name.trim().to_string();

        let mark_id = Uuid::new_v4().to_string();
        db.execute(
            "INSERT INTO internal_marks (id, user_id, course_id, topic_name, marks, max_marks) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            libsql::params![
                mark_id,
                user_id.clone(),
                req.course_id.clone(),
                topic_name.clone(),
                t.marks as f64,
                t.max_marks as f64
            ],
        )
        .await
        .map_err(|e| ApiError::internal("failed to save marks", e))?;

        let mut trows = db
            .query(
                "SELECT t.id FROM topics t JOIN syllabi s ON t.syllabus_id = s.id
                 WHERE s.course_id = ?1 AND t.name = ?2 COLLATE NOCASE LIMIT 1",
                libsql::params![req.course_id.clone(), topic_name.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up topic", e))?;

        let (topic_id, pyq_count) = match trows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read topic row", e))?
        {
            Some(row) => {
                let tid = row.get::<String>(0).unwrap_or_default();
                let mut crows = db
                    .query(
                        "SELECT COUNT(*) FROM questions WHERE topic_id = ?1",
                        libsql::params![tid.clone()],
                    )
                    .await
                    .map_err(|e| ApiError::internal("failed to count questions", e))?;
                let count = match crows
                    .next()
                    .await
                    .map_err(|e| ApiError::internal("failed to read count row", e))?
                {
                    Some(r) => r.get::<i64>(0).unwrap_or(0) as i32,
                    None => 0,
                };
                (tid, count)
            }
            // Topic not in any uploaded PYQ paper — synthetic id, zero PYQ history.
            None => (format!("adhoc:{}", topic_name.to_lowercase()), 0),
        };
        resolved.push((topic_id, topic_name, pyq_count));
    }

    // Weightage from idk_core (output order matches input order).
    let n = resolved.len() as i32;
    let inputs: Vec<TopicWeightageInput> = resolved
        .iter()
        .map(|(tid, name, count)| TopicWeightageInput {
            topic_id: tid.clone(),
            topic_name: name.clone(),
            unit_order: 0,
            pyq_count: *count,
            total_topics_in_unit: n,
        })
        .collect();
    let weightages = compute_weightage(&inputs);

    let coverage: Vec<TopicCoverage> = resolved
        .iter()
        .enumerate()
        .map(|(i, (tid, name, count))| TopicCoverage {
            topic_id: tid.clone(),
            topic_name: name.clone(),
            internal_marks: Some(req.topics[i].marks),
            max_marks: Some(req.topics[i].max_marks),
            weightage_score: weightages.get(i).map(|w| w.weightage_score).unwrap_or(0.0),
            pyq_count: *count,
        })
        .collect();

    let report = analyze_gaps(&req.course_id, &course_name, &coverage);

    // Persist: JSON columns in gap_reports (001 schema) + full snapshot (002).
    let report_id = Uuid::new_v4().to_string();
    let weak_json =
        serde_json::to_string(&report.weak_topics).unwrap_or_else(|_| "[]".to_string());
    let strong_json =
        serde_json::to_string(&report.strong_topics).unwrap_or_else(|_| "[]".to_string());
    let fix_json = serde_json::to_string(&report.fix_plan).unwrap_or_else(|_| "[]".to_string());
    db.execute(
        "INSERT INTO gap_reports (id, user_id, course_id, weak_topics, strong_topics, fix_plan) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        libsql::params![
            report_id.clone(),
            user_id.clone(),
            req.course_id.clone(),
            weak_json,
            strong_json,
            fix_json
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to save gap report", e))?;

    let report_json = serde_json::to_string(&report).unwrap_or_else(|_| "{}".to_string());
    db.execute(
        "INSERT INTO gap_snapshots (id, user_id, course_id, course_name, overall_coverage_pct, report_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        libsql::params![
            report_id.clone(),
            user_id.clone(),
            req.course_id.clone(),
            course_name.clone(),
            report.overall_coverage_pct as f64,
            report_json
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to save gap snapshot", e))?;

    let _ = crate::streak::award_xp(&db, &user_id, 20).await;

    Ok(Json(to_response(report_id, report)))
}

#[derive(Deserialize, Validate)]
pub struct FixPlanRequest {
    #[validate(length(min = 1, max = 5000, message = "topics text is required"))]
    pub topics: String,
    #[validate(range(min = 1, max = 10, message = "count must be 1-10"))]
    pub count: Option<usize>,
}

#[derive(Serialize)]
pub struct FixPlanResponse {
    pub plan: String,
}

/// POST /gap/fix-plan — generate an AI-powered study fix plan from weak topics.
pub async fn generate_fix_plan(
    _headers: HeaderMap,
    Json(req): Json<FixPlanRequest>,
) -> Result<Json<FixPlanResponse>, ApiError> {
    validate_body(&req)?;

    let count = req.count.unwrap_or(5).clamp(1, 10);
    let llm = LLM::from_env();

    if !llm.is_available() {
        return Ok(Json(FixPlanResponse {
            plan: "AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI-generated study plans.".to_string(),
        }));
    }

    let prompt = format!(
        "A student is weak in these topics: {topics}. \
         Generate a practical, step-by-step study fix plan with {count} prioritized actions. \
         For each action include: topic, what to do, resources to use, and time estimate. \
         Return ONLY JSON: {{\"plan\": \"detailed markdown-formatted study plan\"}}",
        topics = req.topics.trim(),
    );

    let Some(Value::Object(obj)) = llm.generate_json(&prompt).await else {
        return Ok(Json(FixPlanResponse {
            plan: "Could not generate AI plan. Please try again later.".to_string(),
        }));
    };

    let plan = obj.get("plan")
        .and_then(|v| v.as_str())
        .unwrap_or("No plan generated.")
        .to_string();

    Ok(Json(FixPlanResponse { plan }))
}

/// GET /gap/report — latest saved gap report for the user (optionally per course).
pub async fn latest_report(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<ReportQuery>,
) -> Result<Json<ReportResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = match &query.course_id {
        Some(course_id) => db
            .query(
                "SELECT id, report_json FROM gap_snapshots
                 WHERE user_id = ?1 AND course_id = ?2
                 ORDER BY created_at DESC, rowid DESC LIMIT 1",
                libsql::params![user_id, course_id.clone()],
            )
            .await,
        None => db
            .query(
                "SELECT id, report_json FROM gap_snapshots
                 WHERE user_id = ?1
                 ORDER BY created_at DESC, rowid DESC LIMIT 1",
                libsql::params![user_id],
            )
            .await,
    }
    .map_err(|e| ApiError::internal("failed to load gap report", e))?;

    match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read report row", e))?
    {
        Some(row) => {
            let report_id = row.get::<String>(0).unwrap_or_default();
            let report_json = row.get::<String>(1).unwrap_or_default();
            let report: GapReport = serde_json::from_str(&report_json)
                .map_err(|e| ApiError::internal("stored gap report is corrupt", e))?;
            Ok(Json(to_response(report_id, report)))
        }
        None => Err(ApiError::not_found(
            "no gap report yet — submit internal marks first",
        )),
    }
}

/// POST /gap/from-portal — auto-fetch marks/attendance from the user's latest
/// portal snapshot, categorize subjects, persist a gap report, and award XP.
pub async fn from_portal(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ReportResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT ps.payload FROM portal_snapshots ps \
             JOIN portal_accounts pa ON ps.portal_account_id = pa.id \
             WHERE pa.user_id = ?1 \
             ORDER BY ps.captured_at DESC, ps.rowid DESC LIMIT 25",
            libsql::params![user_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load portal snapshots", e))?;

    let mut payloads: Vec<serde_json::Value> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read portal snapshot", e))?
    {
        let raw = row.get::<String>(0).unwrap_or_default();
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            payloads.push(val);
        }
    }

    let coverage = collect_portal_coverage(&payloads);

    if coverage.is_empty() {
        return Err(ApiError::not_found(
            "no subject marks or attendance found in your portal snapshot — sync CUIMS first",
        ));
    }

    let course_id = format!("portal-sync-{user_id}");
    let course_name = "CUIMS Multi-Semester Analysis".to_string();
    // Ensure the synthetic per-user course row exists so the FK constraints on
    // gap_reports/gap_snapshots (and future internal_marks inserts) hold.
    db.execute(
        "INSERT OR IGNORE INTO courses (id, user_id, code, name) VALUES (?1, ?2, ?3, ?4)",
        libsql::params![course_id.clone(), user_id.clone(), "CUIMS", course_name.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to ensure portal course row", e))?;
    let report = analyze_gaps(&course_id, &course_name, &coverage);

    let report_id = Uuid::new_v4().to_string();
    let weak_json = serde_json::to_string(&report.weak_topics).unwrap_or_else(|_| "[]".to_string());
    let strong_json = serde_json::to_string(&report.strong_topics).unwrap_or_else(|_| "[]".to_string());
    let fix_json = serde_json::to_string(&report.fix_plan).unwrap_or_else(|_| "[]".to_string());
    db.execute(
        "INSERT INTO gap_reports (id, user_id, course_id, weak_topics, strong_topics, fix_plan) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        libsql::params![report_id.clone(), user_id.clone(), course_id.clone(), weak_json, strong_json, fix_json],
    )
    .await
    .map_err(|e| ApiError::internal("failed to save portal gap report", e))?;

    let report_json = serde_json::to_string(&report).unwrap_or_else(|_| "{}".to_string());
    db.execute(
        "INSERT INTO gap_snapshots (id, user_id, course_id, course_name, overall_coverage_pct, report_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        libsql::params![
            report_id.clone(),
            user_id.clone(),
            course_id,
            course_name,
            report.overall_coverage_pct as f64,
            report_json
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to save portal gap snapshot", e))?;

    let _ = crate::streak::award_xp(&db, &user_id, 20).await;

    Ok(Json(to_response(report_id, report)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn categorizes_subjects_accurately() {
        assert_eq!(categorize_subject("C Programming · Sem 1"), "Programming");
        assert_eq!(categorize_subject("Professional Communication Skills"), "Communication");
        assert_eq!(categorize_subject("Engineering Physics"), "Physics");
        assert_eq!(categorize_subject("Linear Algebra & Calculus"), "Mathematics");
        assert_eq!(categorize_subject("Digital Electronics"), "Electronics");
        assert_eq!(categorize_subject("Operating Systems"), "Systems");
    }

    #[test]
    fn aggregates_multiple_semesters_without_stopping_early() {
        let payloads = vec![
            json!({
                "semester": 2,
                "marks": [
                    {"subject": "Physics", "marks": 10, "max_marks": 20, "semester": 2},
                    {"subject": "Data Structures", "marks": 18, "max_marks": 20, "semester": 2}
                ]
            }),
            json!({
                "semester": 1,
                "marks": [
                    {"subject": "Physics", "marks": 11, "max_marks": 20, "semester": 1},
                    {"subject": "English Communication", "marks": 8, "max_marks": 20, "semester": 1}
                ]
            }),
        ];
        let cov = collect_portal_coverage(&payloads);
        assert_eq!(cov.len(), 4);
        let report = analyze_gaps("portal-sync", "CUIMS", &cov);
        let (cats, sems) = build_summaries(&report);
        assert_eq!(sems.len(), 2);
        assert_eq!(sems[0].semester, 1);
        assert_eq!(sems[1].semester, 2);
        assert!(cats.iter().any(|c| c.category == "Communication" && c.status == "weak"));
        assert!(cats.iter().any(|c| c.category == "Programming" && c.status == "strong"));
    }
}
