//! VivaBot module endpoints (Phase G).
//!
//! POST /viva/session  -> start a mock viva: questions pulled from the user's PYQ
//!                        bank for the course/topic, topped up with generated prompts
//! POST /viva/grade    -> grade answers with a keyword/depth heuristic via
//!                        idk_core::grading (Relevance / Depth / Clarity rubric)
//! GET  /viva/sessions -> recent viva sessions (history)

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};
use idk_core::grading::{grade, grade_mock_attempt, GradeResult, RubricCriterion};

const DEFAULT_COUNT: usize = 3;
const MAX_COUNT: usize = 8;

#[derive(Deserialize, Validate)]
pub struct StartSessionRequest {
    #[validate(length(max = 128, message = "course_id must be at most 128 characters"))]
    pub course_id: Option<String>,
    #[validate(length(max = 200, message = "topic_name must be at most 200 characters"))]
    pub topic_name: Option<String>,
    #[validate(length(max = 16, message = "mode must be 'text' or 'voice'"))]
    pub mode: Option<String>,
    pub count: Option<usize>,
    #[validate(length(max = 16, message = "difficulty must be 'easy', 'moderate', or 'hard'"))]
    pub difficulty: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct VivaQuestion {
    pub question_text: String,
    pub marks: i64,
    pub source: String, // "pyq" | "generated"
}

#[derive(Serialize)]
pub struct StartSessionResponse {
    pub session_id: String,
    pub topic_name: String,
    pub mode: String,
    pub difficulty: String,
    pub generation_mode: String,
    pub questions: Vec<VivaQuestion>,
}

#[derive(Deserialize, Validate)]
pub struct GradeRequest {
    #[validate(length(min = 1, max = 128, message = "session_id is required (max 128 characters)"))]
    pub session_id: String,
    #[validate(length(max = 20, message = "answers must have at most 20 entries"))]
    pub answers: Vec<String>,
}

#[derive(Serialize)]
pub struct GradedAnswer {
    pub question_text: String,
    pub answer_text: String,
    pub result: GradeResult,
    pub key_terms: Vec<String>,
    pub matched_terms: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub follow_up_prompt: Option<String>,
}

#[derive(Serialize)]
pub struct GradeResponse {
    pub session_id: String,
    pub topic_name: String,
    pub mode: String,
    pub overall: GradeResult,
    pub answers: Vec<GradedAnswer>,
    pub next_difficulty: String,
}

#[derive(Serialize)]
pub struct VivaSessionSummary {
    pub id: String,
    pub topic_name: String,
    pub mode: String,
    pub score: f32,
    pub letter_grade: String,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct SessionsResponse {
    pub sessions: Vec<VivaSessionSummary>,
}

// ---------------------------------------------------------------------------
// Heuristic grading helpers
// ---------------------------------------------------------------------------

const STOPWORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "but", "if", "then", "else", "of", "in", "on", "at", "to",
    "for", "with", "by", "from", "as", "is", "are", "was", "were", "be", "been", "being", "it",
    "its", "this", "that", "these", "those", "what", "why", "how", "when", "where", "which",
    "who", "whom", "do", "does", "did", "explain", "describe", "define", "discuss", "state",
    "write", "short", "note", "notes", "list", "compare", "comparison", "difference",
    "differences", "between", "give", "example", "examples", "derive", "prove", "show", "draw",
    "neat", "diagram", "any", "two", "three", "following", "about", "into", "over", "under",
    "can", "could", "should", "would", "will", "shall", "may", "might", "must", "not", "no",
    "yes", "also", "each", "their", "there", "they", "them", "use", "used", "using", "your",
    "you", "we", "our", "own", "words", "detail", "brief", "briefly", "advantages",
    "disadvantages", "justify", "suitable",
];

fn tokenize(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase())
        .collect()
}

fn content_words(text: &str) -> Vec<String> {
    tokenize(text)
        .into_iter()
        .filter(|w| w.chars().count() >= 2 && !STOPWORDS.contains(&w.as_str()))
        .collect()
}

fn prefix4(w: &str) -> String {
    w.chars().take(4).collect()
}

/// Loose stem match: equal, or share a 4-char prefix for words of 4+ chars.
fn term_matches(term: &str, word: &str) -> bool {
    if term == word {
        return true;
    }
    term.chars().count() >= 4 && word.chars().count() >= 4 && prefix4(term) == prefix4(word)
}

fn question_key_terms(question: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for w in content_words(question) {
        if w.chars().count() >= 3 && !terms.contains(&w) {
            terms.push(w);
        }
        if terms.len() >= 8 {
            break;
        }
    }
    terms
}

/// Deterministic heuristic grade of one viva answer.
/// Returns (GradeResult, key_terms, matched_terms).
fn grade_answer(question: &str, answer: &str) -> (GradeResult, Vec<String>, Vec<String>) {
    let rubric = [
        RubricCriterion { name: "Relevance".to_string(), weight: 0.4, max_points: 10.0 },
        RubricCriterion { name: "Depth".to_string(), weight: 0.35, max_points: 10.0 },
        RubricCriterion { name: "Clarity".to_string(), weight: 0.25, max_points: 10.0 },
    ];

    let key_terms = question_key_terms(question);
    let ans_tokens = tokenize(answer);
    let ans_content = content_words(answer);
    let total_words = ans_tokens.len();

    let matched: Vec<String> = key_terms
        .iter()
        .filter(|t| ans_content.iter().any(|w| term_matches(t, w)))
        .cloned()
        .collect();

    let (relevance_pts, relevance_fb) = if total_words == 0 {
        (0.0, "No answer provided.".to_string())
    } else if key_terms.is_empty() {
        (6.0, format!("No key terms to match against — answered in {} words.", total_words))
    } else {
        let ratio = matched.len() as f32 / key_terms.len() as f32;
        let pts = (ratio * 10.0).min(10.0);
        let fb = if matched.is_empty() {
            format!("None of the expected key terms appeared ({}).", key_terms.join(", "))
        } else {
            format!(
                "Covered {}/{} key terms: {}.",
                matched.len(),
                key_terms.len(),
                matched.join(", ")
            )
        };
        (pts, fb)
    };

    let (depth_pts, depth_fb) = if total_words == 0 {
        (0.0, "No answer provided.".to_string())
    } else {
        let pts = (ans_content.len() as f32 / 25.0).min(1.0) * 10.0;
        let fb = if ans_content.len() >= 25 {
            format!("Good depth ({} content words).", ans_content.len())
        } else {
            format!("{} content words — aim for 25+ with an example.", ans_content.len())
        };
        (pts, fb)
    };

    let (clarity_pts, clarity_fb) = if total_words < 5 {
        (0.0, "Too brief — answer in full sentences.".to_string())
    } else {
        let mut distinct: Vec<&String> = Vec::new();
        for w in &ans_content {
            if !distinct.contains(&w) {
                distinct.push(w);
            }
        }
        let unique_ratio = if ans_content.is_empty() {
            0.0
        } else {
            distinct.len() as f32 / ans_content.len() as f32
        };
        let factor = (0.5 + 0.5 * unique_ratio).min(1.0);
        (
            factor * 10.0,
            format!("{} words, {} distinct content terms.", total_words, distinct.len()),
        )
    };

    let scores = vec![
        (0usize, relevance_pts, relevance_fb),
        (1usize, depth_pts, depth_fb),
        (2usize, clarity_pts, clarity_fb),
    ];
    (grade(&rubric, &scores), key_terms, matched)
}

fn recommend_next_difficulty(score_pct: f32) -> &'static str {
    if score_pct >= 80.0 {
        "hard"
    } else if score_pct >= 50.0 {
        "moderate"
    } else {
        "easy"
    }
}

fn build_follow_up(question: &str, key_terms: &[String], matched: &[String], pct: f32) -> Option<String> {
    if pct >= 75.0 {
        return None;
    }
    let missing: Vec<&String> = key_terms.iter().filter(|t| !matched.contains(t)).take(3).collect();
    if missing.is_empty() {
        return Some(format!(
            "Follow-up: Give one concrete example illustrating your answer to \"{}\".",
            question.chars().take(100).collect::<String>()
        ));
    }
    let joined = missing.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ");
    Some(format!(
        "Follow-up: How do {joined} fit into your explanation? Answer in 2–3 sentences with an example."
    ))
}

fn parse_llm_questions_json(raw: &str, max_count: usize) -> Vec<VivaQuestion> {
    let trimmed = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr.iter().take(max_count) {
        let text = item
            .get("question_text")
            .or_else(|| item.get("question"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if text.len() < 12 || text.len() > 360 {
            continue;
        }
        let marks = item
            .get("marks")
            .and_then(|v| v.as_i64())
            .unwrap_or(10)
            .clamp(2, 20);
        out.push(VivaQuestion {
            question_text: text.to_string(),
            marks,
            source: "llm".to_string(),
        });
    }
    out
}

async fn try_generate_llm_questions(
    topic: &str,
    difficulty: &str,
    needed: usize,
) -> Vec<VivaQuestion> {
    if needed == 0 {
        return Vec::new();
    }
    let Ok(api_key) = std::env::var("GEMINI_API_KEY") else {
        return Vec::new();
    };
    if api_key.trim().is_empty() {
        return Vec::new();
    }
    let model = std::env::var("GEMINI_MODEL").unwrap_or_else(|_| "gemini-2.0-flash".to_string());
    let prompt = format!(
        "Generate {needed} concise oral-viva questions on the topic \"{}\" at {} difficulty. \
         Return ONLY a JSON array of objects with keys \"question_text\" (string) and \"marks\" (integer 5-15).",
        topic.replace('"', ""),
        difficulty
    );
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        model.trim()
    );
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()
    else {
        return Vec::new();
    };
    let payload = json!({
        "contents": [{ "parts": [{ "text": prompt }] }],
        "generationConfig": { "temperature": 0.4, "responseMimeType": "application/json" }
    });
    let Ok(resp) = client
        .post(&url)
        .header("x-goog-api-key", api_key.trim())
        .json(&payload)
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(body) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let text = body
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    parse_llm_questions_json(text, needed)
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/// POST /viva/session — start a mock viva session.
pub async fn start_session(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<StartSessionRequest>,
) -> Result<Json<StartSessionResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let course_id = req.course_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let topic = req.topic_name.as_deref().map(str::trim).filter(|s| !s.is_empty());

    if course_id.is_none() && topic.is_none() {
        return Err(ApiError::bad_request("provide course_id or topic_name"));
    }

    let count = req.count.unwrap_or(DEFAULT_COUNT).clamp(1, MAX_COUNT);
    let mode = match req.mode.as_deref() {
        Some("voice") => "voice",
        _ => "text",
    }
    .to_string();

    // Difficulty defaults to "moderate" when not specified.
    let difficulty = match req.difficulty.as_deref() {
        Some("easy") => "easy",
        Some("hard") => "hard",
        _ => "moderate",
    };

    // Resolve the course (must belong to the user) for the label + question source.
    let course_name: Option<String> = if let Some(cid) = course_id {
        let mut rows = db
            .query(
                "SELECT name FROM courses WHERE id = ?1 AND user_id = ?2",
                libsql::params![cid.to_string(), user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load course", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read course row", e))?
        {
            Some(row) => Some(row.get::<String>(0).unwrap_or_default()),
            None => return Err(ApiError::not_found("course not found")),
        }
    } else {
        None
    };

    let topic_name = match topic {
        Some(t) => t.to_string(),
        None => course_name.clone().unwrap_or_else(|| "General".to_string()),
    };

    // Pull candidate questions from the user's PYQ bank.
    let mut questions: Vec<VivaQuestion> = Vec::new();
    {
        let mut rows = match (course_id, topic) {
            (Some(cid), Some(t)) => {
                db.query(
                    "SELECT q.question_text, q.marks FROM questions q \
                     JOIN pyq_papers p ON q.pyq_paper_id = p.id \
                     JOIN topics t ON q.topic_id = t.id \
                     WHERE p.course_id = ?1 AND LOWER(t.name) LIKE ?2 \
                     ORDER BY RANDOM() LIMIT ?3",
                    libsql::params![
                        cid.to_string(),
                        format!("%{}%", t.to_lowercase()),
                        count as i64
                    ],
                )
                .await
            }
            (Some(cid), None) => {
                db.query(
                    "SELECT q.question_text, q.marks FROM questions q \
                     JOIN pyq_papers p ON q.pyq_paper_id = p.id \
                     WHERE p.course_id = ?1 \
                     ORDER BY RANDOM() LIMIT ?2",
                    libsql::params![cid.to_string(), count as i64],
                )
                .await
            }
            (None, Some(t)) => {
                db.query(
                    "SELECT q.question_text, q.marks FROM questions q \
                     JOIN pyq_papers p ON q.pyq_paper_id = p.id \
                     JOIN courses c ON p.course_id = c.id \
                     JOIN topics t ON q.topic_id = t.id \
                     WHERE c.user_id = ?1 AND LOWER(t.name) LIKE ?2 \
                     ORDER BY RANDOM() LIMIT ?3",
                    libsql::params![
                        user_id.clone(),
                        format!("%{}%", t.to_lowercase()),
                        count as i64
                    ],
                )
                .await
            }
            (None, None) => unreachable!(),
        }
        .map_err(|e| ApiError::internal("failed to load question bank", e))?;

        while let Some(row) = rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read question row", e))?
        {
            let text = row.get::<String>(0).unwrap_or_default();
            if text.trim().is_empty() {
                continue;
            }
            let marks = row.get::<i64>(1).unwrap_or(0).max(1);
            questions.push(VivaQuestion { question_text: text, marks, source: "pyq".to_string() });
        }
    }

    // Top up with optional LLM-generated questions, then deterministic adaptive templates.
    let label = if topic_name.trim().is_empty() { "this topic" } else { topic_name.as_str() };
    let mut used_llm = false;
    let had_pyq = !questions.is_empty();
    if questions.len() < count {
        let needed = count - questions.len();
        let llm_qs = try_generate_llm_questions(label, difficulty, needed).await;
        if !llm_qs.is_empty() {
            used_llm = true;
            for q in llm_qs {
                if questions.len() >= count {
                    break;
                }
                if !questions.iter().any(|existing| existing.question_text == q.question_text) {
                    questions.push(q);
                }
            }
        }
    }

    // Adaptive difficulty-based question templates (safe fallback).
    let moderate_templates: &[&str] = match difficulty {
        "easy" => &[
            "What is {t} in simple terms?",
            "Name two key ideas in {t}.",
            "Give one example of {t}.",
            "Why do students study {t} in practice?",
        ],
        "moderate" => &[
            "Explain {t} in your own words — cover the core idea and why it matters.",
            "Describe the key components or steps of {t} with a concrete example.",
            "What are the common mistakes students make in {t}, and how do you avoid them?",
            "Compare two approaches or techniques related to {t} and say when each is used.",
            "Walk through a real-world application of {t}.",
            "If you had to teach {t} to a junior in 2 minutes, what would you say?",
        ],
        _ => &[
            "Analyze the trade-offs involved in {t} and justify your stance.",
            "Derive or prove a central result of {t} step by step.",
            "Critique a common implementation of {t} and propose a better alternative.",
            "How does {t} interact with adjacent concepts — where does it break down?",
            "Design a small system or experiment around {t} and explain your choices.",
        ],
    };

    for tpl in moderate_templates.iter() {
        if questions.len() >= count {
            break;
        }
        let text = tpl.replace("{t}", label);
        if questions.iter().any(|q| q.question_text == text) {
            continue;
        }
        questions.push(VivaQuestion { question_text: text, marks: 10, source: "generated".to_string() });
    }

    let generation_mode = match (had_pyq, used_llm) {
        (true, true) => "pyq+llm",
        (false, true) => "llm",
        (true, false) => "pyq+template",
        (false, false) => "template",
    }
    .to_string();

    let session_id = Uuid::new_v4().to_string();
    let meta = json!({
        "topic_name": topic_name,
        "difficulty": difficulty,
        "generation_mode": &generation_mode,
        "questions": &questions
    })
    .to_string();
    db.execute(
        "INSERT INTO viva_sessions (id, user_id, mode, score, transcript, feedback) VALUES (?1, ?2, ?3, 0, '', ?4)",
        libsql::params![session_id.clone(), user_id, mode.clone(), meta],
    )
    .await
    .map_err(|e| ApiError::internal("failed to create viva session", e))?;

    Ok(Json(StartSessionResponse {
        session_id,
        topic_name,
        mode,
        difficulty: difficulty.to_string(),
        generation_mode,
        questions,
    }))
}

/// POST /viva/grade — grade the answers for a session and persist the result.
pub async fn grade_handler(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<GradeRequest>,
) -> Result<Json<GradeResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let mut rows = db
        .query(
            "SELECT mode, feedback FROM viva_sessions WHERE id = ?1 AND user_id = ?2",
            libsql::params![req.session_id.clone(), user_id.clone()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load viva session", e))?;
    let row = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read viva session", e))?
        .ok_or_else(|| ApiError::not_found("viva session not found"))?;

    let mode_raw = row.get::<String>(0).unwrap_or_default();
    let mode = if mode_raw == "voice" { "voice".to_string() } else { "text".to_string() };
    let feedback_raw = row.get::<String>(1).unwrap_or_default();
    let meta: Value = serde_json::from_str(&feedback_raw).unwrap_or_else(|_| json!({}));
    let topic_name = meta
        .get("topic_name")
        .and_then(|v| v.as_str())
        .unwrap_or("General")
        .to_string();
    let questions: Vec<VivaQuestion> = meta
        .get("questions")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();

    if questions.is_empty() {
        return Err(ApiError::bad_request("this session has no questions"));
    }
    if req.answers.len() != questions.len() {
        return Err(ApiError::bad_request(format!(
            "expected {} answers, got {}",
            questions.len(),
            req.answers.len()
        )));
    }

    let mut graded: Vec<GradedAnswer> = Vec::new();
    let mut sum_pct = 0.0f32;
    let mut transcript_lines: Vec<String> = Vec::new();
    for (q, ans) in questions.iter().zip(req.answers.iter()) {
        let (result, key_terms, matched) = grade_answer(&q.question_text, ans);
        let follow_up_prompt = build_follow_up(&q.question_text, &key_terms, &matched, result.percentage);
        sum_pct += result.percentage;
        transcript_lines.push(format!("Q: {}\nA: {}\n", q.question_text, ans.trim()));
        graded.push(GradedAnswer {
            question_text: q.question_text.clone(),
            answer_text: ans.clone(),
            result,
            key_terms,
            matched_terms: matched,
            follow_up_prompt,
        });
    }

    let avg_pct = if graded.is_empty() { 0.0 } else { sum_pct / graded.len() as f32 };
    let overall = grade_mock_attempt(avg_pct.round() as i32, 100);
    let next_difficulty = recommend_next_difficulty(overall.percentage).to_string();

    let summary = json!({
        "topic_name": topic_name,
        "questions": questions,
        "results": graded
            .iter()
            .map(|g| json!({
                "question_text": g.question_text,
                "score": g.result.percentage,
                "letter_grade": g.result.letter_grade,
            }))
            .collect::<Vec<_>>(),
    })
    .to_string();

    db.execute(
        "UPDATE viva_sessions SET score = ?1, transcript = ?2, feedback = ?3 WHERE id = ?4 AND user_id = ?5",
        libsql::params![
            overall.percentage as f64,
            transcript_lines.join("\n"),
            summary,
            req.session_id.clone(),
            user_id.clone()
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to update viva session", e))?;

    let xp_amount = (15 + (overall.percentage / 5.0).round() as i32).max(15);
    let _ = crate::streak::award_xp(&db, &user_id, xp_amount).await;

    Ok(Json(GradeResponse {
        session_id: req.session_id,
        topic_name,
        mode,
        overall,
        answers: graded,
        next_difficulty,
    }))
}

/// GET /viva/sessions — recent viva sessions for the signed-in user.
pub async fn list_sessions(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<SessionsResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT id, mode, score, feedback, created_at FROM viva_sessions WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 20",
            libsql::params![user_id],
        )
        .await
        .map_err(|e| ApiError::internal("failed to list viva sessions", e))?;

    let mut sessions = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read viva session row", e))?
    {
        let score = row.get::<f64>(2).unwrap_or(0.0) as f32;
        let feedback_raw = row.get::<String>(3).unwrap_or_default();
        let topic_name = serde_json::from_str::<Value>(&feedback_raw)
            .ok()
            .and_then(|v| v.get("topic_name").and_then(|t| t.as_str()).map(str::to_string))
            .unwrap_or_else(|| "General".to_string());
        sessions.push(VivaSessionSummary {
            id: row.get::<String>(0).unwrap_or_default(),
            topic_name,
            mode: row.get::<String>(1).unwrap_or_default(),
            score,
            letter_grade: grade_mock_attempt(score.round() as i32, 100).letter_grade,
            created_at: row.get::<String>(4).unwrap_or_default(),
        });
    }

    Ok(Json(SessionsResponse { sessions }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_strict_llm_question_json() {
        let raw = "```json\n[{\"question_text\":\"Explain deadlock prevention using Coffman conditions.\",\"marks\":10},{\"question_text\":\"short\",\"marks\":10}]\n```";
        let qs = parse_llm_questions_json(raw, 3);
        assert_eq!(qs.len(), 1);
        assert_eq!(qs[0].source, "llm");
        assert_eq!(qs[0].marks, 10);
        assert!(parse_llm_questions_json("not json", 3).is_empty());
    }

    #[test]
    fn adaptive_difficulty_and_followup_work() {
        assert_eq!(recommend_next_difficulty(85.0), "hard");
        assert_eq!(recommend_next_difficulty(62.0), "moderate");
        assert_eq!(recommend_next_difficulty(35.0), "easy");
        let fu = build_follow_up(
            "Explain paging and thrashing",
            &["paging".to_string(), "thrashing".to_string()],
            &["paging".to_string()],
            40.0,
        );
        assert!(fu.unwrap().contains("thrashing"));
        assert!(build_follow_up("Q", &[], &[], 90.0).is_none());
    }
}
