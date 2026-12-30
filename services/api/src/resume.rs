//! FirstResume module endpoints (Phase G).
//!
//! POST /resume/generate -> builds an ATS-friendly resume document from the
//!                          user's profile + optional overrides, stores it
//!                          in `resumes` + `resume_docs`
//! GET  /resumes         -> recent generated resumes (summaries)
//! GET  /resume/{id}     -> full generated resume document

use axum::{
    extract::{Path, State},
    http::HeaderMap,
    Json,
};
use serde_json::Value;

use crate::llm::LLM;
use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CustomTemplate {
    pub name: String,
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default)]
    pub section_order: Vec<String>,
    #[serde(default)]
    pub header_note: String,
}

fn default_accent_color() -> String {
    "#1d4ed8".to_string()
}

fn default_font_family() -> String {
    "sans".to_string()
}

const ALLOWED_SECTIONS: &[&str] = &["summary", "education", "skills", "projects", "experience", "links"];

pub fn sanitize_custom_template(raw: CustomTemplate) -> CustomTemplate {
    let name = raw.name.trim().chars().take(48).collect::<String>();
    let name = if name.is_empty() { "Custom".to_string() } else { name };

    let ac = raw.accent_color.trim();
    let accent_color = if ac.len() == 7 && ac.starts_with('#') && ac[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        ac.to_ascii_lowercase()
    } else {
        default_accent_color()
    };

    let font_family = match raw.font_family.trim().to_ascii_lowercase().as_str() {
        "serif" => "serif",
        "mono" => "mono",
        _ => "sans",
    }
    .to_string();

    let mut section_order: Vec<String> = Vec::new();
    for s in raw.section_order {
        let lower = s.trim().to_ascii_lowercase();
        if ALLOWED_SECTIONS.contains(&lower.as_str()) && !section_order.contains(&lower) {
            section_order.push(lower);
        }
    }
    for s in ALLOWED_SECTIONS {
        if !section_order.iter().any(|x| x == s) {
            section_order.push((*s).to_string());
        }
    }

    let header_note = raw.header_note.trim().chars().take(120).collect::<String>();

    CustomTemplate {
        name,
        accent_color,
        font_family,
        section_order,
        header_note,
    }
}

#[derive(Deserialize, Validate)]
pub struct GenerateRequest {
    #[validate(length(max = 150, message = "title must be at most 150 characters"))]
    pub title: Option<String>,
    #[validate(length(max = 2000, message = "education must be at most 2000 characters"))]
    pub education: Option<String>,
    #[validate(length(max = 1000, message = "skills must be at most 1000 characters"))]
    pub skills: Option<String>,
    #[validate(length(max = 20, message = "projects must have at most 20 entries"))]
    pub projects: Option<Vec<String>>,
    #[validate(length(max = 20, message = "experience must have at most 20 entries"))]
    pub experience: Option<Vec<String>>,
    #[validate(length(max = 32, message = "template must be at most 32 characters"))]
    pub template: Option<String>,
    pub custom_template: Option<CustomTemplate>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ResumeContent {
    pub name: String,
    pub email: String,
    pub branch: String,
    pub year: i64,
    pub cgpa: f64,
    pub summary: String,
    pub education: Vec<String>,
    pub skills: Vec<String>,
    pub projects: Vec<String>,
    pub experience: Vec<String>,
    pub links: Vec<String>,
    #[serde(default = "default_template")]
    pub template: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_template: Option<CustomTemplate>,
    pub ats_score: i64,
    pub ats_tips: Vec<String>,
}

#[derive(Serialize)]
pub struct AutofillResponse {
    pub name: String,
    pub email: String,
    pub branch: String,
    pub year: i64,
    pub semester: i64,
    pub cgpa: f64,
    pub program: String,
    pub education_lines: Vec<String>,
    pub qualifications: Vec<serde_json::Value>,
    pub skills: String,
    pub links: Vec<String>,
}

fn default_template() -> String {
    "classic".to_string()
}

#[derive(Serialize)]
pub struct ResumeFull {
    pub id: String,
    pub title: String,
    pub version: i64,
    pub template: String,
    pub created_at: String,
    pub content: ResumeContent,
}

#[derive(Serialize)]
pub struct ResumeFullResponse {
    pub resume: ResumeFull,
}

#[derive(Serialize)]
pub struct ResumeSummary {
    pub id: String,
    pub title: String,
    pub version: i64,
    pub ats_score: i64,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct ResumeListResponse {
    pub resumes: Vec<ResumeSummary>,
}

struct UserRow {
    name: String,
    email: String,
    branch: String,
    year: i64,
    cgpa: f64,
    skills: String,
    links: String,
}

async fn load_user(db: &DbPool, user_id: &str) -> Result<Option<UserRow>, ApiError> {
    let mut rows = db
        .query(
            "SELECT name, email, branch, year, cgpa, skills, links FROM users WHERE id = ?1 LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load user", e))?;
    match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read user row", e))?
    {
        Some(row) => Ok(Some(UserRow {
            name: row.get::<String>(0).unwrap_or_default(),
            email: row.get::<String>(1).unwrap_or_default(),
            branch: row.get::<String>(2).unwrap_or_default(),
            year: row.get::<i64>(3).unwrap_or(0),
            cgpa: row.get::<f64>(4).unwrap_or(0.0),
            skills: row.get::<String>(5).unwrap_or_default(),
            links: row.get::<String>(6).unwrap_or_default(),
        })),
        None => Ok(None),
    }
}

fn split_csv(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn clean_list(items: &[String]) -> Vec<String> {
    items
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(10)
        .collect()
}

fn ats_check(
    name: &str,
    email: &str,
    skills: &[String],
    projects: &[String],
    education: &[String],
    experience: &[String],
    links: &[String],
) -> (i64, Vec<String>) {
    let mut score = 0i64;
    let mut tips: Vec<String> = Vec::new();
    if !name.trim().is_empty() && !email.trim().is_empty() {
        score += 20;
    } else {
        tips.push("Add your name and email so recruiters can reach you.".to_string());
    }
    if skills.len() >= 3 {
        score += 20;
    } else {
        tips.push("List at least 3 skills (e.g. Python, SQL, Git).".to_string());
    }
    if projects.len() >= 2 {
        score += 20;
    } else {
        tips.push("Add 2+ projects with a one-line outcome each.".to_string());
    }
    if !education.is_empty() {
        score += 20;
    } else {
        tips.push("Add your degree, branch and graduation year.".to_string());
    }
    if !experience.is_empty() || !links.is_empty() {
        score += 20;
    } else {
        tips.push("Add an internship, club role or portfolio link.".to_string());
    }
    (score, tips)
}

#[derive(Default)]
struct PortalMeta {
    program: String,
    branch: String,
    semester: i64,
    cgpa: f64,
    qualifications: Vec<serde_json::Value>,
}

fn extract_portal_meta(payloads: &[serde_json::Value]) -> PortalMeta {
    let mut meta = PortalMeta::default();
    let mut seen_quals = std::collections::HashSet::new();

    for val in payloads {
        let profile = val.get("profile");
        if meta.program.is_empty() {
            if let Some(p) = val
                .get("program")
                .or_else(|| val.get("course"))
                .or_else(|| profile.and_then(|pr| pr.get("program")))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                meta.program = p.to_string();
            }
        }
        if meta.branch.is_empty() {
            if let Some(b) = val
                .get("branch")
                .or_else(|| profile.and_then(|pr| pr.get("branch")))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                meta.branch = b.to_string();
            }
        }
        if meta.semester == 0 {
            if let Some(s) = val
                .get("semester")
                .or_else(|| profile.and_then(|pr| pr.get("semester")))
                .and_then(|v| {
                    v.as_i64()
                        .or_else(|| v.as_str().and_then(|t| t.trim().parse::<i64>().ok()))
                })
                .filter(|s| (1..=12).contains(s))
            {
                meta.semester = s;
            }
        }
        if meta.cgpa <= 0.0 {
            if let Some(c) = val
                .get("cgpa")
                .or_else(|| profile.and_then(|pr| pr.get("cgpa")))
                .and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_str().and_then(|t| t.trim().parse::<f64>().ok()))
                })
                .filter(|c| *c > 0.0 && *c <= 10.0)
            {
                meta.cgpa = c;
            }
        }
        let quals = val
            .get("qualifications")
            .and_then(|v| v.as_array())
            .or_else(|| profile.and_then(|pr| pr.get("qualifications")).and_then(|v| v.as_array()));
        if let Some(arr) = quals {
            for q in arr {
                let exam = q.get("exam").and_then(|v| v.as_str()).unwrap_or("").trim();
                let inst = q.get("institution").and_then(|v| v.as_str()).unwrap_or("").trim();
                if exam.is_empty() && inst.is_empty() {
                    continue;
                }
                let key = format!("{}|{}", exam.to_ascii_lowercase(), inst.to_ascii_lowercase());
                if seen_quals.insert(key) {
                    meta.qualifications.push(q.clone());
                }
            }
        }
    }
    meta
}

fn build_education_lines(user: &UserRow, meta: &PortalMeta) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut primary: Vec<String> = Vec::new();

    let branch_or_prog = if !meta.program.is_empty() {
        meta.program.clone()
    } else if !user.branch.trim().is_empty() {
        user.branch.trim().to_string()
    } else if !meta.branch.is_empty() {
        meta.branch.clone()
    } else {
        String::new()
    };
    if !branch_or_prog.is_empty() {
        primary.push(branch_or_prog);
    }
    if user.year > 0 {
        primary.push(format!("Year {}", user.year));
    }
    if meta.semester > 0 {
        primary.push(format!("Semester {}", meta.semester));
    }
    let cgpa = if user.cgpa > 0.0 { user.cgpa } else { meta.cgpa };
    if cgpa > 0.0 {
        primary.push(format!("CGPA {:.2}", cgpa));
    }
    if !primary.is_empty() {
        primary.push("Chandigarh University".to_string());
        lines.push(primary.join(" · "));
    }

    for q in &meta.qualifications {
        let mut parts: Vec<String> = Vec::new();
        if let Some(exam) = q.get("exam").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(exam.to_string());
        }
        if let Some(inst) = q.get("institution").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(inst.to_string());
        }
        if let Some(yr) = q.get("year").and_then(|v| v.as_i64()).filter(|y| *y > 1950) {
            parts.push(yr.to_string());
        }
        if let Some(score) = q.get("score").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(score.to_string());
        }
        if !parts.is_empty() {
            lines.push(parts.join(" · "));
        }
    }
    lines.truncate(6);
    lines
}

async fn load_portal_meta(db: &DbPool, user_id: &str) -> PortalMeta {
    let mut payloads: Vec<serde_json::Value> = Vec::new();
    if let Ok(mut rows) = db
        .query(
            "SELECT ps.payload FROM portal_snapshots ps \
             JOIN portal_accounts pa ON ps.portal_account_id = pa.id \
             WHERE pa.user_id = ?1 \
             ORDER BY ps.captured_at DESC, ps.rowid DESC LIMIT 15",
            libsql::params![user_id.to_string()],
        )
        .await
    {
        while let Ok(Some(row)) = rows.next().await {
            let raw = row.get::<String>(0).unwrap_or_default();
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                payloads.push(val);
            }
        }
    }
    extract_portal_meta(&payloads)
}

/// GET /resume/autofill — merge profile + CUIMS portal snapshot metadata.
pub async fn autofill(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<AutofillResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    let user = load_user(&db, &user_id)
        .await?
        .ok_or_else(|| ApiError::not_found("user not found"))?;
    let meta = load_portal_meta(&db, &user_id).await;
    let education_lines = build_education_lines(&user, &meta);
    let links: Vec<String> = serde_json::from_str::<Vec<String>>(&user.links).unwrap_or_default();
    let branch = if !user.branch.trim().is_empty() {
        user.branch.trim().to_string()
    } else {
        meta.branch.clone()
    };
    let cgpa = if user.cgpa > 0.0 { user.cgpa } else { meta.cgpa };

    Ok(Json(AutofillResponse {
        name: user.name,
        email: user.email,
        branch,
        year: user.year,
        semester: meta.semester,
        cgpa,
        program: meta.program,
        education_lines,
        qualifications: meta.qualifications,
        skills: user.skills,
        links,
    }))
}

/// POST /resume/ai-summary -> generate an AI-enhanced professional summary from user details.
/// GET  /resume/{id}     -> full generated resume document

#[derive(Deserialize, Validate)]
pub struct AiSummaryRequest {
    #[validate(length(min = 1, max = 2000, message = "details are required"))]
    pub details: String,
}

#[derive(Serialize)]
pub struct AiSummaryResponse {
    pub summary: String,
}

/// POST /resume/ai-summary — generate an AI-enhanced professional summary from user details.
pub async fn generate_ai_summary(
    _headers: HeaderMap,
    Json(req): Json<AiSummaryRequest>,
) -> Result<Json<AiSummaryResponse>, ApiError> {
    validate_body(&req)?;

    let llm = LLM::from_env();

    if !llm.is_available() {
        return Ok(Json(AiSummaryResponse {
            summary: "AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI-generated resume summaries.".to_string(),
        }));
    }

    let prompt = format!(
        "Write a 2-3 sentence professional resume summary for a student based on these details: \"{}\". \
         Keep it concise, ATS-friendly, and tailored for entry-level roles. \
         Return ONLY JSON: {{\"summary\": \"the summary text\"}}",
        req.details.trim()
    );

    let Some(Value::Object(obj)) = llm.generate_json(&prompt).await else {
        return Ok(Json(AiSummaryResponse {
            summary: "Could not generate AI summary. Please try again later.".to_string(),
        }));
    };

    let summary = obj.get("summary")
        .and_then(|v| v.as_str())
        .unwrap_or("No summary generated.")
        .to_string();

    Ok(Json(AiSummaryResponse { summary }))
}

/// POST /resume/generate — build + store a new resume version.
pub async fn generate(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<GenerateRequest>,
) -> Result<Json<ResumeFullResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let user = load_user(&db, &user_id)
        .await?
        .ok_or_else(|| ApiError::not_found("user not found"))?;
    let portal_meta = load_portal_meta(&db, &user_id).await;

    let name = if user.name.trim().is_empty() { "Student".to_string() } else { user.name.trim().to_string() };
    let branch = if !user.branch.trim().is_empty() {
        user.branch.trim().to_string()
    } else {
        portal_meta.branch.clone()
    };
    let cgpa = if user.cgpa > 0.0 { user.cgpa } else { portal_meta.cgpa };

    let skills: Vec<String> = match req.skills.as_deref() {
        Some(raw) if !raw.trim().is_empty() => split_csv(raw),
        _ => split_csv(&user.skills),
    };

    let education: Vec<String> = match req.education.as_deref() {
        Some(raw) if !raw.trim().is_empty() => raw
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .take(6)
            .collect(),
        _ => build_education_lines(&user, &portal_meta),
    };

    let projects = clean_list(&req.projects.unwrap_or_default());
    let experience = clean_list(&req.experience.unwrap_or_default());
    let links: Vec<String> = serde_json::from_str::<Vec<String>>(&user.links)
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let role = if branch.is_empty() {
        "Student".to_string()
    } else {
        format!("{branch} student")
    };
    let summary = if skills.is_empty() {
        format!("{role} — eager to learn and build.")
    } else {
        let top = skills.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
        format!("{role} skilled in {top}.")
    };

    let custom_template = req.custom_template.map(sanitize_custom_template);
    let template = match req.template.as_deref().map(|s| s.trim().to_lowercase()).as_deref() {
        Some("modern") => "modern",
        Some("minimal") => "minimal",
        Some("tech") => "tech",
        Some("custom") if custom_template.is_some() => "custom",
        _ => {
            if custom_template.is_some() {
                "custom"
            } else {
                "classic"
            }
        }
    }
    .to_string();

    let (ats_score, ats_tips) =
        ats_check(&name, &user.email, &skills, &projects, &education, &experience, &links);

    let content = ResumeContent {
        name: name.clone(),
        email: user.email.clone(),
        branch,
        year: user.year,
        cgpa,
        summary,
        education,
        skills,
        projects,
        experience,
        links,
        template: template.clone(),
        custom_template,
        ats_score,
        ats_tips,
    };

    let version: i64 = {
        let mut rows = db
            .query(
                "SELECT COALESCE(MAX(version), 0) + 1 FROM resumes WHERE user_id = ?1",
                libsql::params![user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to compute resume version", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read version row", e))?
        {
            Some(row) => row.get::<i64>(0).unwrap_or(1),
            None => 1,
        }
    };

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Resume v{version}"));

    let id = Uuid::new_v4().to_string();
    let created_at = Utc::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let content_json = serde_json::to_string(&content)
        .map_err(|e| ApiError::internal("failed to serialise resume", e))?;

    db.execute(
        "INSERT INTO resumes (id, user_id, title, pdf_path, version, created_at) VALUES (?1, ?2, ?3, '', ?4, ?5)",
        libsql::params![id.clone(), user_id.clone(), title.clone(), version, created_at.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert resume", e))?;

    db.execute(
        "INSERT OR REPLACE INTO resume_docs (resume_id, content, template) VALUES (?1, ?2, ?3)",
        libsql::params![id.clone(), content_json, template.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert resume content", e))?;

    Ok(Json(ResumeFullResponse {
        resume: ResumeFull {
            id,
            title,
            version,
            template,
            created_at,
            content,
        },
    }))
}

/// GET /resumes — recent resume summaries for the user.
pub async fn list(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ResumeListResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT r.id, r.title, r.version, r.created_at, d.content \
             FROM resumes r LEFT JOIN resume_docs d ON d.resume_id = r.id \
             WHERE r.user_id = ?1 \
             ORDER BY r.created_at DESC, r.rowid DESC \
             LIMIT 20",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load resumes", e))?;

    let mut resumes: Vec<ResumeSummary> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read resume row", e))?
    {
        let content_raw: String = row.get::<String>(4).unwrap_or_default();
        let ats_score = serde_json::from_str::<ResumeContent>(&content_raw)
            .map(|c| c.ats_score)
            .unwrap_or(0);
        resumes.push(ResumeSummary {
            id: row.get::<String>(0).unwrap_or_default(),
            title: row.get::<String>(1).unwrap_or_default(),
            version: row.get::<i64>(2).unwrap_or(0),
            created_at: row.get::<String>(3).unwrap_or_default(),
            ats_score,
        });
    }

    Ok(Json(ResumeListResponse { resumes }))
}

/// GET /resume/{id} — full generated resume document.
pub async fn detail(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ResumeFullResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT r.id, r.title, r.version, r.created_at, d.content \
             FROM resumes r LEFT JOIN resume_docs d ON d.resume_id = r.id \
             WHERE r.id = ?1 AND r.user_id = ?2 LIMIT 1",
            libsql::params![id, user_id],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load resume", e))?;

    let row = match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read resume row", e))?
    {
        Some(row) => row,
        None => return Err(ApiError::not_found("resume not found")),
    };

    let content_raw: String = row.get::<String>(4).unwrap_or_default();
    let content: ResumeContent = serde_json::from_str(&content_raw)
        .map_err(|e| ApiError::internal("failed to parse resume content", e))?;

    Ok(Json(ResumeFullResponse {
        resume: ResumeFull {
            id: row.get::<String>(0).unwrap_or_default(),
            title: row.get::<String>(1).unwrap_or_default(),
            version: row.get::<i64>(2).unwrap_or(0),
            template: content.template.clone(),
            created_at: row.get::<String>(3).unwrap_or_default(),
            content,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sanitizes_custom_template_safely() {
        let tpl = sanitize_custom_template(CustomTemplate {
            name: "  My Template ".to_string(),
            accent_color: "red; background:url(evil)".to_string(),
            font_family: "comic-sans".to_string(),
            section_order: vec!["skills".to_string(), "script".to_string(), "projects".to_string()],
            header_note: "Seeking SDE Internships".to_string(),
        });
        assert_eq!(tpl.name, "My Template");
        assert_eq!(tpl.accent_color, "#1d4ed8");
        assert_eq!(tpl.font_family, "sans");
        assert_eq!(tpl.section_order[0], "skills");
        assert_eq!(tpl.section_order[1], "projects");
        assert!(!tpl.section_order.iter().any(|s| s == "script"));
        assert_eq!(tpl.section_order.len(), ALLOWED_SECTIONS.len());
    }

    #[test]
    fn merges_portal_qualifications_and_cgpa() {
        let user = UserRow {
            name: "Akshat".to_string(),
            email: "a@cu.edu".to_string(),
            branch: "CSE".to_string(),
            year: 1,
            cgpa: 0.0,
            skills: "Rust, Python".to_string(),
            links: "[]".to_string(),
        };
        let payloads = vec![json!({
            "profile": {
                "program": "B.E. Computer Science",
                "branch": "CSE",
                "semester": 2,
                "cgpa": 8.75,
                "qualifications": [
                    {"exam": "12th", "institution": "CBSE", "year": 2025, "score": "92%"},
                    {"exam": "10th", "institution": "CBSE", "year": 2023, "score": "94%"}
                ]
            }
        })];
        let meta = extract_portal_meta(&payloads);
        let edu = build_education_lines(&user, &meta);
        assert!(edu[0].contains("B.E. Computer Science"));
        assert!(edu[0].contains("8.75"));
        assert_eq!(edu.len(), 3);
        assert!(edu[1].contains("12th"));
        assert!(edu[2].contains("10th"));
    }
}
