//! ToastTech module endpoints (Phase G).
//!
//! POST /toast/record  -> analyse a spoken transcript: word count, WPM, filler
//!                        words, toast score + coaching tips; stored in
//!                        speaking_sessions + toast_metrics
//! GET  /toast/metrics -> aggregates + recent speaking sessions

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

const SINGLE_FILLERS: &[&str] = &[
    "um", "umm", "ummm", "uh", "uhh", "uhhh", "er", "erm", "ah", "hmm", "like", "basically",
    "actually", "literally", "matlab",
];

const PHRASE_FILLERS: &[&str] = &["you know", "i mean", "sort of", "kind of", "you see"];

#[derive(Deserialize, Validate)]
pub struct RecordRequest {
    #[validate(length(max = 200, message = "title must be at most 200 characters"))]
    pub title: Option<String>,
    #[validate(range(min = 0.0, max = 86400.0, message = "duration_seconds must be greater than 0"))]
    pub duration_seconds: f64,
    #[validate(length(min = 1, max = 100000, message = "transcript is required and must contain at least one word"))]
    pub transcript: String,
}

#[derive(Serialize)]
pub struct RecordResponse {
    pub session_id: String,
    pub title: String,
    pub word_count: usize,
    pub duration_seconds: f64,
    pub wpm: f64,
    pub filler_word_count: i64,
    pub filler_rate_pct: f64,
    pub filler_breakdown: Map<String, Value>,
    pub toast_score: f64,
    pub pause_estimate_sec: f64,
    pub tips: Vec<String>,
}

#[derive(Serialize)]
pub struct ToastSessionItem {
    pub id: String,
    pub title: String,
    pub word_count: usize,
    pub duration_seconds: f64,
    pub wpm: f64,
    pub filler_word_count: i64,
    pub filler_rate_pct: f64,
    pub filler_breakdown: Value,
    pub toast_score: f64,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct MetricsResponse {
    pub sessions_count: usize,
    pub avg_wpm: f64,
    pub avg_filler_rate_pct: f64,
    pub best_toast_score: f64,
    pub total_speaking_seconds: f64,
    pub sessions: Vec<ToastSessionItem>,
}

fn tokenize(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase())
        .collect()
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// Count filler words and phrases over the token stream.
/// Returns (total, breakdown map).
fn count_fillers(tokens: &[String]) -> (i64, Map<String, Value>) {
    let mut breakdown = Map::new();
    let mut total: i64 = 0;

    for f in SINGLE_FILLERS {
        let c = tokens.iter().filter(|t| t.as_str() == *f).count() as i64;
        if c > 0 {
            total += c;
            breakdown.insert((*f).to_string(), json!(c));
        }
    }

    for p in PHRASE_FILLERS {
        let parts: Vec<&str> = p.split(' ').collect();
        let mut c: i64 = 0;
        let mut i = 0usize;
        while i + parts.len() <= tokens.len() {
            let hit = tokens[i..i + parts.len()]
                .iter()
                .zip(parts.iter())
                .all(|(t, part)| t.as_str() == *part);
            if hit {
                c += 1;
                i += parts.len();
            } else {
                i += 1;
            }
        }
        if c > 0 {
            total += c;
            breakdown.insert((*p).to_string(), json!(c));
        }
    }

    (total, breakdown)
}

/// Toast score (0-100): 50% pace (ideal 120-160 wpm) + 50% filler rate (0% = 100, 20%+ = 0).
fn toast_score(wpm: f64, filler_count: i64, word_count: usize) -> f64 {
    let pace = if wpm < 120.0 {
        (wpm / 120.0).max(0.0) * 100.0
    } else if wpm > 160.0 {
        (160.0 / wpm) * 100.0
    } else {
        100.0
    };
    let filler_rate = if word_count == 0 {
        0.0
    } else {
        filler_count as f64 / word_count as f64
    };
    let fillers = (1.0 - filler_rate / 0.20).clamp(0.0, 1.0) * 100.0;
    round1(0.5 * pace + 0.5 * fillers)
}

/// POST /toast/record — analyse + store one speaking session.
pub async fn record(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<RecordRequest>,
) -> Result<Json<RecordResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    if !req.duration_seconds.is_finite() || req.duration_seconds <= 0.0 {
        return Err(ApiError::bad_request("duration_seconds must be greater than 0"));
    }
    let tokens = tokenize(&req.transcript);
    if tokens.is_empty() {
        return Err(ApiError::bad_request("transcript is required and must contain at least one word"));
    }

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled speech")
        .to_string();

    let word_count = tokens.len();
    let wpm = round1(word_count as f64 / (req.duration_seconds / 60.0));
    let (filler_count, breakdown) = count_fillers(&tokens);
    let filler_rate_pct = round1(filler_count as f64 / word_count as f64 * 100.0);
    let score = toast_score(wpm, filler_count, word_count);
    // Estimate silent pause time using baseline natural speaking pace (~165 wpm active speech).
    let expected_active_sec = (word_count as f64 / 165.0) * 60.0;
    let pause_estimate_sec = round1((req.duration_seconds - expected_active_sec).max(0.0));

    // Coaching tips.
    let mut tips: Vec<String> = Vec::new();
    if wpm < 100.0 {
        tips.push(format!("Pace is slow ({:.0} wpm) — aim for 120-160 wpm.", wpm));
    } else if wpm > 180.0 {
        tips.push(format!("Pace is rushed ({:.0} wpm) — slow down to 120-160 wpm.", wpm));
    } else if wpm < 120.0 {
        tips.push(format!("Slightly slow ({:.0} wpm) — a bit more energy gets you into 120-160.", wpm));
    } else if wpm > 160.0 {
        tips.push(format!("Slightly fast ({:.0} wpm) — pause at key points to land in 120-160.", wpm));
    } else {
        tips.push(format!("Pace is on point ({:.0} wpm).", wpm));
    }
    if pause_estimate_sec >= 8.0 {
        tips.push(format!(
            "Estimated ~{:.1}s of pauses — tighten long gaps with brief transition phrases.",
            pause_estimate_sec
        ));
    }
    if filler_count == 0 {
        tips.push("No filler words detected — clean delivery!".to_string());
    } else {
        let top = breakdown
            .iter()
            .max_by_key(|(_, v)| v.as_i64().unwrap_or(0))
            .map(|(k, _)| k.clone())
            .unwrap_or_default();
        tips.push(format!(
            "{} filler occurrence(s) — biggest culprit: '{}'. Try a silent pause instead.",
            filler_count, top
        ));
    }

    let breakdown_json = Value::Object(breakdown.clone()).to_string();
    let session_id = Uuid::new_v4().to_string();

    db.execute(
        "INSERT INTO speaking_sessions (id, user_id, title, filler_word_count, wpm, pause_map, audio_path) VALUES (?1, ?2, ?3, ?4, ?5, '[]', '')",
        libsql::params![
            session_id.clone(),
            user_id.clone(),
            title.clone(),
            filler_count,
            wpm
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert speaking session", e))?;

    db.execute(
        "INSERT INTO toast_metrics (session_id, user_id, word_count, duration_seconds, toast_score, filler_breakdown) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        libsql::params![
            session_id.clone(),
            user_id,
            word_count as i64,
            req.duration_seconds,
            score,
            breakdown_json
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert toast metrics", e))?;

    Ok(Json(RecordResponse {
        session_id,
        title,
        word_count,
        duration_seconds: req.duration_seconds,
        wpm,
        filler_word_count: filler_count,
        filler_rate_pct,
        filler_breakdown: breakdown,
        toast_score: score,
        pause_estimate_sec,
        tips,
    }))
}

/// GET /toast/metrics — aggregate speaking metrics + recent sessions.
pub async fn metrics(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<MetricsResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT s.id, s.title, s.filler_word_count, s.wpm, s.created_at, m.toast_score, m.word_count, m.duration_seconds, m.filler_breakdown \
             FROM speaking_sessions s \
             JOIN toast_metrics m ON m.session_id = s.id \
             WHERE s.user_id = ?1 \
             ORDER BY s.created_at DESC, s.rowid DESC \
             LIMIT 50",
            libsql::params![user_id],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load toast metrics", e))?;

    let mut sessions: Vec<ToastSessionItem> = Vec::new();
    let mut total_wpm = 0.0f64;
    let mut total_filler_rate = 0.0f64;
    let mut best_score = 0.0f64;
    let mut total_seconds = 0.0f64;

    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read toast metrics row", e))?
    {
        let word_count = row.get::<i64>(6).unwrap_or(0).max(0) as usize;
        let duration_seconds = row.get::<f64>(7).unwrap_or(0.0);
        let filler_count = row.get::<i64>(2).unwrap_or(0);
        let wpm = row.get::<f64>(3).unwrap_or(0.0);
        let score = row.get::<f64>(5).unwrap_or(0.0);
        let filler_rate_pct = if word_count > 0 {
            round1(filler_count as f64 / word_count as f64 * 100.0)
        } else {
            0.0
        };
        let breakdown_raw = row.get::<String>(8).unwrap_or_default();
        let breakdown: Value =
            serde_json::from_str(&breakdown_raw).unwrap_or_else(|_| json!({}));

        total_wpm += wpm;
        total_filler_rate += filler_rate_pct;
        total_seconds += duration_seconds;
        if score > best_score {
            best_score = score;
        }

        sessions.push(ToastSessionItem {
            id: row.get::<String>(0).unwrap_or_default(),
            title: row.get::<String>(1).unwrap_or_default(),
            word_count,
            duration_seconds: round1(duration_seconds),
            wpm,
            filler_word_count: filler_count,
            filler_rate_pct,
            filler_breakdown: breakdown,
            toast_score: score,
            created_at: row.get::<String>(4).unwrap_or_default(),
        });
    }

    let count = sessions.len();
    let avg_wpm = if count > 0 { round1(total_wpm / count as f64) } else { 0.0 };
    let avg_filler_rate_pct = if count > 0 {
        round1(total_filler_rate / count as f64)
    } else {
        0.0
    };

    Ok(Json(MetricsResponse {
        sessions_count: count,
        avg_wpm,
        avg_filler_rate_pct,
        best_toast_score: round1(best_score),
        total_speaking_seconds: round1(total_seconds),
        sessions,
    }))
}
