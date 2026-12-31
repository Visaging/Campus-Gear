//! D3 — OCR pipeline: pending `file_uploads` → text → structured rows.
//!
//! 1. Download the uploaded file (`file_url`).
//! 2. Extract text locally: PDFs via `pdf-extract`, images via the local OCR
//!    chain — PaddleOCR PP-OCR models via RapidOCR (Python helper), then the
//!    `ocrs` crate (models loaded from `OCRS_MODEL_DIR`, default `./data/models`).
//! 3. When local OCR is unavailable, fall back to Gemini vision
//!    (`GEMINI_API_KEY`).
//! 4. Structure the text — Gemini JSON mode when a key is configured, else a
//!    deterministic heuristic parser:
//!      * `pyq_paper` → `courses` / `pyq_papers` / `questions` / `topics`
//!      * `syllabus`  → `syllabi` (+ `topics`) with `source_type = 'ocr'`
//! 5. Update `file_uploads` (`status`, `ocr_text`, `error`, `processed_at`).

use chrono::Utc;
use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
use rten::Model;
use serde::{Deserialize, Serialize};
use std::path::Path;

use crate::db::{BoxError, DbPool};
use crate::util::{collapse_whitespace, env_or, truncate_chars};

const PAPER_PROMPT: &str = "You are extracting exam questions from a previous-year question paper (PYQ). \
Return ONLY a JSON object with this exact shape: \
{\"title\": string, \"exam_type\": string, \"questions\": [{\"question_text\": string, \"marks\": number, \"topic_name\": string}]}. \
Keep the original question wording. Use 0 when no marks are shown and an empty string when the topic is unclear. \
Do not wrap the JSON in markdown.";

const SYLLABUS_PROMPT: &str = "You are extracting a course syllabus. \
Return ONLY a JSON object with this exact shape: \
{\"units\": [{\"unit_name\": string, \"topics\": [string]}]}. \
Split the content into units/modules as written; keep topic names short. \
Do not wrap the JSON in markdown.";

/// Minimal base64 encoder so we don't need an extra crate for Gemini inline data.
mod base64_helper {
    pub fn encode(input: &[u8]) -> String {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
        for chunk in input.chunks(3) {
            let b0 = chunk[0];
            let b1 = *chunk.get(1).unwrap_or(&0);
            let b2 = *chunk.get(2).unwrap_or(&0);
            out.push(TABLE[(b0 >> 2) as usize] as char);
            out.push(TABLE[(((b0 & 0b11) << 4) | (b1 >> 4)) as usize] as char);
            if chunk.len() > 1 {
                out.push(TABLE[(((b1 & 0b1111) << 2) | (b2 >> 6)) as usize] as char);
            } else {
                out.push('=');
            }
            if chunk.len() > 2 {
                out.push(TABLE[(b2 & 0b11_1111) as usize] as char);
            } else {
                out.push('=');
            }
        }
        out
    }
}

// ── Structured output types ────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ParsedQuestion {
    pub question_text: String,
    #[serde(default)]
    pub marks: i32,
    #[serde(default)]
    pub topic_name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ParsedPaper {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub exam_type: String,
    #[serde(default)]
    pub questions: Vec<ParsedQuestion>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ParsedUnit {
    pub unit_name: String,
    #[serde(default)]
    pub topics: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ParsedSyllabus {
    #[serde(default)]
    pub units: Vec<ParsedUnit>,
}

#[derive(Debug, Clone)]
struct PendingUpload {
    id: String,
    owner_id: String,
    upload_type: String,
    course_name: String,
    title: String,
    year: i64,
    #[allow(dead_code)]
    file_name: String,
    file_url: String,
}

// ── Entry point ────────────────────────────────────────────────────────────

/// Entry point for `ocr-pipeline [--status pending] [--limit N]`.
pub async fn run(db: &DbPool, status: &str, limit: Option<usize>) -> Result<(), BoxError> {
    let uploads = load_uploads(db, status, limit).await?;
    if uploads.is_empty() {
        tracing::info!(status, "ocr: no matching uploads");
        return Ok(());
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()?;
    let engine = load_ocr_engine();

    let mut processed = 0usize;
    let mut failed = 0usize;
    for upload in &uploads {
        match process_upload(db, &client, engine.as_ref(), upload).await {
            Ok(()) => processed += 1,
            Err(e) => {
                failed += 1;
                let message = truncate_chars(&e.to_string(), 500);
                tracing::warn!(upload_id = %upload.id, error = %message, "ocr: upload failed");
                if let Err(mark_err) = mark_failed(db, &upload.id, &message).await {
                    tracing::warn!(upload_id = %upload.id, error = %mark_err, "ocr: failed to record upload failure");
                }
            }
        }
    }

    tracing::info!(total = uploads.len(), processed, failed, "ocr: pipeline finished");
    Ok(())
}

async fn load_uploads(
    db: &DbPool,
    status: &str,
    limit: Option<usize>,
) -> Result<Vec<PendingUpload>, BoxError> {
    let mut sql = String::from(
        "SELECT id, owner_id, upload_type, course_name, title, year, file_name, file_url FROM file_uploads",
    );
    let mut params: Vec<libsql::Value> = Vec::new();
    if status != "any" && status != "all" {
        sql.push_str(" WHERE status = ?1");
        params.push(libsql::Value::Text(status.to_string()));
    }
    sql.push_str(" ORDER BY created_at ASC, rowid ASC");
    if let Some(n) = limit {
        sql.push_str(&format!(" LIMIT {}", n as i64));
    }

    let mut rows = db.query(&sql, params).await?;
    let mut uploads = Vec::new();
    while let Some(row) = rows.next().await? {
        uploads.push(PendingUpload {
            id: row.get::<String>(0).unwrap_or_default(),
            owner_id: row.get::<String>(1).unwrap_or_default(),
            upload_type: row.get::<String>(2).unwrap_or_default(),
            course_name: row.get::<String>(3).unwrap_or_default(),
            title: row.get::<String>(4).unwrap_or_default(),
            year: row.get::<i64>(5).unwrap_or(0),
            file_name: row.get::<String>(6).unwrap_or_default(),
            file_url: row.get::<String>(7).unwrap_or_default(),
        });
    }
    Ok(uploads)
}

fn load_ocr_engine() -> Option<OcrEngine> {
    let dir = env_or("OCRS_MODEL_DIR", "./data/models");
    let det_path = Path::new(&dir).join("text-detection.rten");
    let rec_path = Path::new(&dir).join("text-recognition.rten");
    if !det_path.exists() || !rec_path.exists() {
        tracing::info!(
            model_dir = %dir,
            "ocr: local ocrs models not found (set OCRS_MODEL_DIR); Gemini vision will be used when configured"
        );
        return None;
    }
    let detection = match Model::load_file(&det_path) {
        Ok(m) => m,
        Err(e) => {
            tracing::warn!(error = %e, path = %det_path.display(), "ocr: cannot load detection model");
            return None;
        }
    };
    let recognition = match Model::load_file(&rec_path) {
        Ok(m) => m,
        Err(e) => {
            tracing::warn!(error = %e, path = %rec_path.display(), "ocr: cannot load recognition model");
            return None;
        }
    };
    match OcrEngine::new(OcrEngineParams {
        detection_model: Some(detection),
        recognition_model: Some(recognition),
        ..Default::default()
    }) {
        Ok(engine) => {
            tracing::info!(model_dir = %dir, "ocr: local ocrs engine ready");
            Some(engine)
        }
        Err(e) => {
            tracing::warn!(error = ?e, "ocr: failed to build ocrs engine");
            None
        }
    }
}

async fn process_upload(
    db: &DbPool,
    client: &reqwest::Client,
    engine: Option<&OcrEngine>,
    upload: &PendingUpload,
) -> Result<(), BoxError> {
    tracing::info!(upload_id = %upload.id, upload_type = %upload.upload_type, "ocr: processing upload");
    let raw_text = extract_text(client, engine, upload).await?;
    if raw_text.trim().is_empty() {
        return Err("OCR produced no text".into());
    }
    let ocr_text = truncate_chars(&raw_text, 8000);

    if upload.upload_type == "syllabus" {
        let syllabus = structure_syllabus(client, &raw_text).await;
        if syllabus.units.is_empty() {
            return Err("could not extract any syllabus units or topics".into());
        }
        let (units, topics) = persist_syllabus(db, upload, &syllabus).await?;
        mark_processed(db, &upload.id, &ocr_text).await?;
        tracing::info!(upload_id = %upload.id, units, topics, "ocr: syllabus stored");
    } else {
        let paper = structure_paper(client, &raw_text).await;
        if paper.questions.is_empty() {
            return Err("could not extract any questions from the paper".into());
        }
        let questions = persist_paper(db, upload, &paper, &ocr_text).await?;
        mark_processed(db, &upload.id, &ocr_text).await?;
        tracing::info!(upload_id = %upload.id, questions, "ocr: pyq paper stored");
    }
    Ok(())
}

// ── Text extraction ────────────────────────────────────────────────────────

async fn extract_text(
    client: &reqwest::Client,
    engine: Option<&OcrEngine>,
    upload: &PendingUpload,
) -> Result<String, BoxError> {
    let resp = client
        .get(&upload.file_url)
        .header("User-Agent", "ProjectIdkWorker/1.0")
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("download failed with HTTP {status}").into());
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let bytes = resp.bytes().await?.to_vec();
    if bytes.is_empty() {
        return Err("downloaded file is empty".into());
    }

    let url_lower = upload.file_url.to_ascii_lowercase();
    let url_path = url_lower.split('?').next().unwrap_or("");
    let is_pdf = bytes.starts_with(b"%PDF")
        || content_type.contains("pdf")
        || url_path.ends_with(".pdf");

    if is_pdf {
        let text = pdf_extract::extract_text_from_mem(&bytes)
            .map_err(|e| format!("PDF text extraction failed: {e}"))?;
        let cleaned = collapse_lines(&text);
        if cleaned.is_empty() {
            return Err("PDF contained no extractable text (scan upload as an image instead)".into());
        }
        return Ok(cleaned);
    }

    let format = image::guess_format(&bytes).ok();
    let decoded = image::load_from_memory(&bytes)
        .map_err(|e| format!("unsupported image file: {e}"))?;
    let rgb = decoded.into_rgb8();

    // Primary local engine: PaddleOCR PP-OCR models via RapidOCR (helper script).
    match extract_with_paddleocr_cli(&bytes) {
        Ok(text) if !text.trim().is_empty() => return Ok(collapse_lines(&text)),
        Ok(_) => tracing::warn!(upload_id = %upload.id, "ocr: paddleocr (rapidocr) found no text; trying ocrs"),
        Err(e) => tracing::warn!(upload_id = %upload.id, error = %e, "ocr: paddleocr (rapidocr) unavailable; trying ocrs"),
    }

    if let Some(engine) = engine {
        match run_local_ocr(engine, &rgb) {
            Ok(text) if !text.trim().is_empty() => return Ok(collapse_lines(&text)),
            Ok(_) => tracing::warn!(upload_id = %upload.id, "ocr: local ocrs found no text; trying Gemini vision"),
            Err(e) => tracing::warn!(upload_id = %upload.id, error = %e, "ocr: local ocrs failed; trying Gemini vision"),
        }
    }

    if gemini_available() {
        let mime = mime_for(&content_type, format, url_path);
        let prompt = "Transcribe all text from this image exactly, preserving question numbering, marks in brackets, and line breaks. Return plain text only.";
        let text = gemini_vision_text(client, &bytes, &mime, prompt).await?;
        let cleaned = collapse_lines(&text);
        if cleaned.is_empty() {
            return Err("Gemini vision returned no text".into());
        }
        return Ok(cleaned);
    }

    Err("no OCR engine available: install the PaddleOCR helper (rapidocr-onnxruntime), ocrs models in OCRS_MODEL_DIR, or set GEMINI_API_KEY".into())
}

fn run_local_ocr(engine: &OcrEngine, rgb: &image::RgbImage) -> Result<String, BoxError> {
    let source = ImageSource::from_bytes(rgb.as_raw(), rgb.dimensions())
        .map_err(|e| format!("invalid image for OCR: {e}"))?;
    let input = engine
        .prepare_input(source)
        .map_err(|e| format!("OCR preprocessing failed: {e}"))?;
    engine
        .get_text(&input)
        .map_err(|e| -> BoxError { format!("OCR text extraction failed: {e}").into() })
}

// ── PaddleOCR helper (RapidOCR CLI) ───────────────────────────────────────

/// Paths where the Python OCR helper script may live (repo checkout — worker
/// runs from the repository root; `OCR_SCRIPT` overrides).
fn find_ocr_script() -> Option<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(p) = std::env::var("OCR_SCRIPT") {
        let p = p.trim().to_string();
        if !p.is_empty() {
            candidates.push(std::path::PathBuf::from(p));
        }
    }
    for p in ["/app/ocr/rapidocr_cli.py", "./infra/ocr/rapidocr_cli.py"] {
        candidates.push(std::path::PathBuf::from(p));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Python interpreters to try for the OCR helper, most specific first.
fn ocr_python_candidates() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Ok(p) = std::env::var("OCR_PYTHON") {
        let p = p.trim().to_string();
        if !p.is_empty() {
            out.push(p);
        }
    }
    for p in ["/opt/ocr/bin/python3", "python3", "python"] {
        if !out.iter().any(|x| x == p) {
            out.push(p.to_string());
        }
    }
    out
}

/// PaddleOCR PP-OCR models via RapidOCR (ONNX Runtime). Skipped gracefully
/// (Err) when Python or the `rapidocr-onnxruntime` package is unavailable —
/// the caller then falls through to `ocrs` and finally Gemini vision.
fn extract_with_paddleocr_cli(bytes: &[u8]) -> Result<String, BoxError> {
    let script = find_ocr_script()
        .ok_or("OCR helper script not found (infra/ocr/rapidocr_cli.py)")?;
    let ext = match image::guess_format(bytes) {
        Ok(image::ImageFormat::Png) => "png",
        Ok(image::ImageFormat::WebP) => "webp",
        _ => "jpg",
    };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("campusgear-ocr-{}-{}.{}", std::process::id(), stamp, ext));
    std::fs::write(&tmp, bytes).map_err(|e| format!("temp file write failed: {e}"))?;

    let mut last_err: Option<String> = None;
    for python in ocr_python_candidates() {
        let output = match std::process::Command::new(&python)
            .arg(&script)
            .arg(&tmp)
            .output()
        {
            Ok(o) => o,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                last_err = Some(format!("python interpreter '{python}' not found"));
                continue;
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                return Err(format!("failed to launch '{python}': {e}").into());
            }
        };
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout).to_string();
            let _ = std::fs::remove_file(&tmp);
            return Ok(text);
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        let excerpt: String = stderr.trim().chars().take(200).collect();
        if output.status.code() == Some(3) {
            // This interpreter has no OCR backend installed — try the next one.
            last_err = Some(format!("'{python}': no OCR backend installed ({excerpt})"));
            continue;
        }
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("'{python}' exited with {}: {excerpt}", output.status).into());
    }
    let _ = std::fs::remove_file(&tmp);
    Err(last_err
        .unwrap_or_else(|| "no python interpreter available".to_string())
        .into())
}

fn mime_for(content_type: &str, format: Option<image::ImageFormat>, url_path: &str) -> String {
    if content_type.starts_with("image/") {
        return content_type.split(';').next().unwrap_or("image/jpeg").trim().to_string();
    }
    match format {
        Some(image::ImageFormat::Png) => "image/png".to_string(),
        Some(image::ImageFormat::WebP) => "image/webp".to_string(),
        Some(image::ImageFormat::Gif) => "image/gif".to_string(),
        Some(image::ImageFormat::Jpeg) => "image/jpeg".to_string(),
        _ => {
            if url_path.ends_with(".png") {
                "image/png".to_string()
            } else if url_path.ends_with(".webp") {
                "image/webp".to_string()
            } else {
                "image/jpeg".to_string()
            }
        }
    }
}

// ── Gemini REST helpers ────────────────────────────────────────────────────

fn gemini_available() -> bool {
    std::env::var("GEMINI_API_KEY")
        .ok()
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

/// Gemini model fallback chain. Google shuts model names down regularly
/// (`gemini-2.0-flash` is retired), so try `GEMINI_MODEL` env (if set) first,
/// then these multimodal models until one answers.
fn gemini_models() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Ok(m) = std::env::var("GEMINI_MODEL") {
        let m = m.trim().to_string();
        if !m.is_empty() {
            out.push(m);
        }
    }
    for m in [
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash",
        "gemini-3.6-flash",
        "gemini-flash-latest",
    ] {
        if !out.iter().any(|x| x == m) {
            out.push(m.to_string());
        }
    }
    out
}

fn gemini_response_text(body: &serde_json::Value) -> String {
    body["candidates"][0]["content"]["parts"]
        .as_array()
        .map(|parts| {
            parts
                .iter()
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}

async fn gemini_call(
    client: &reqwest::Client,
    body: &serde_json::Value,
) -> Result<String, BoxError> {
    let api_key = std::env::var("GEMINI_API_KEY")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .ok_or("GEMINI_API_KEY is not configured")?;
    let mut last_err = String::from("no Gemini model candidates configured");
    for model in gemini_models() {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={}",
            api_key.trim()
        );
        let resp = client.post(&url).json(body).send().await?;
        let status = resp.status();
        let text = resp.text().await?;
        if !status.is_success() {
            last_err = format!(
                "Gemini request (model {model}) failed with HTTP {status}: {}",
                truncate_chars(&collapse_whitespace(&text), 200)
            );
            tracing::warn!(model = %model, status = %status, "ocr: Gemini request failed; trying next model");
            if matches!(status.as_u16(), 401 | 403) {
                break; // bad API key — other models will fail the same way
            }
            continue;
        }
        let value: serde_json::Value = serde_json::from_str(&text)?;
        let out = gemini_response_text(&value);
        if out.trim().is_empty() {
            last_err = format!("Gemini (model {model}) returned an empty response");
            continue;
        }
        return Ok(out);
    }
    Err(last_err.into())
}

async fn gemini_vision_text(
    client: &reqwest::Client,
    image_bytes: &[u8],
    mime: &str,
    prompt: &str,
) -> Result<String, BoxError> {
    let body = serde_json::json!({
        "contents": [{
            "parts": [
                {"text": prompt},
                {"inline_data": {"mime_type": mime, "data": base64_helper::encode(image_bytes)}}
            ]
        }],
        "generationConfig": {"temperature": 0.1}
    });
    gemini_call(client, &body).await
}

async fn gemini_json_text(
    client: &reqwest::Client,
    prompt: &str,
    raw_text: &str,
) -> Result<String, BoxError> {
    let body = serde_json::json!({
        "contents": [{
            "parts": [{"text": format!("{prompt}\n\n---\n{raw_text}")}]
        }],
        "generationConfig": {"temperature": 0.0, "responseMimeType": "application/json"}
    });
    gemini_call(client, &body).await
}

// ── Structuring (Gemini JSON or heuristics) ────────────────────────────────

async fn structure_paper(client: &reqwest::Client, raw: &str) -> ParsedPaper {
    if gemini_available() {
        match gemini_json_text(client, PAPER_PROMPT, raw).await {
            Ok(json_text) => match parse_paper_json(&json_text) {
                Ok(paper) if !paper.questions.is_empty() => return paper,
                Ok(_) => tracing::warn!("ocr: Gemini returned no questions; using heuristic parser"),
                Err(e) => tracing::warn!(error = %e, "ocr: Gemini paper JSON invalid; using heuristic parser"),
            },
            Err(e) => tracing::warn!(error = %e, "ocr: Gemini structuring failed; using heuristic parser"),
        }
    }
    heuristic_paper(raw)
}

async fn structure_syllabus(client: &reqwest::Client, raw: &str) -> ParsedSyllabus {
    if gemini_available() {
        match gemini_json_text(client, SYLLABUS_PROMPT, raw).await {
            Ok(json_text) => match parse_syllabus_json(&json_text) {
                Ok(syllabus) if !syllabus.units.is_empty() => return syllabus,
                Ok(_) => tracing::warn!("ocr: Gemini returned no syllabus units; using heuristic parser"),
                Err(e) => tracing::warn!(error = %e, "ocr: Gemini syllabus JSON invalid; using heuristic parser"),
            },
            Err(e) => tracing::warn!(error = %e, "ocr: Gemini syllabus structuring failed; using heuristic parser"),
        }
    }
    heuristic_syllabus(raw)
}

/// Pull the JSON object out of a model response (tolerates ``` fences / prose).
pub fn extract_json_object(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end <= start {
        return None;
    }
    Some(&raw[start..=end])
}

pub fn parse_paper_json(raw: &str) -> Result<ParsedPaper, BoxError> {
    let slice = extract_json_object(raw).ok_or("no JSON object found in response")?;
    let mut paper: ParsedPaper = serde_json::from_str(slice)?;
    paper.title = truncate_chars(&collapse_whitespace(&paper.title), 200);
    paper.exam_type = truncate_chars(&collapse_whitespace(&paper.exam_type), 60);
    paper.questions = paper
        .questions
        .into_iter()
        .filter_map(|mut q| {
            let text = collapse_whitespace(&q.question_text);
            if text.is_empty() {
                return None;
            }
            q.question_text = truncate_chars(&text, 1500);
            q.marks = q.marks.max(0);
            q.topic_name = truncate_chars(&collapse_whitespace(&q.topic_name), 80);
            Some(q)
        })
        .collect();
    Ok(paper)
}

pub fn parse_syllabus_json(raw: &str) -> Result<ParsedSyllabus, BoxError> {
    let slice = extract_json_object(raw).ok_or("no JSON object found in response")?;
    let mut syllabus: ParsedSyllabus = serde_json::from_str(slice)?;
    let mut units = Vec::new();
    for unit in syllabus.units {
        let mut topics: Vec<String> = Vec::new();
        for topic in unit.topics {
            let cleaned = truncate_chars(&collapse_whitespace(&topic), 120);
            if !cleaned.is_empty() && !topics.iter().any(|t| t.eq_ignore_ascii_case(&cleaned)) {
                topics.push(cleaned);
            }
        }
        let unit_name = collapse_whitespace(&unit.unit_name);
        if unit_name.is_empty() && topics.is_empty() {
            continue;
        }
        units.push(ParsedUnit {
            unit_name: if unit_name.is_empty() {
                format!("Unit {}", units.len() + 1)
            } else {
                truncate_chars(&unit_name, 120)
            },
            topics,
        });
    }
    syllabus.units = units.into_iter().take(30).collect();
    Ok(syllabus)
}

/// Deterministic PYQ paper parser used when Gemini is not configured.
pub fn heuristic_paper(raw: &str) -> ParsedPaper {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut questions: Vec<ParsedQuestion> = Vec::new();
    let mut current: Option<String> = None;

    let flush = |questions: &mut Vec<ParsedQuestion>, buffer: Option<String>| {
        if let Some(line) = buffer {
            if let Some(q) = finalize_question(&line) {
                questions.push(q);
            }
        }
    };

    for line in text.lines() {
        let cleaned = collapse_whitespace(line);
        if cleaned.is_empty() {
            continue;
        }
        if let Some(rest) = strip_question_number(&cleaned) {
            flush(&mut questions, current.take());
            current = Some(rest.to_string());
        } else if let Some(buf) = current.as_mut() {
            buf.push(' ');
            buf.push_str(&cleaned);
        }
        if questions.len() >= 200 {
            break;
        }
    }
    flush(&mut questions, current.take());

    ParsedPaper {
        title: String::new(),
        exam_type: String::new(),
        questions,
    }
}

fn finalize_question(line: &str) -> Option<ParsedQuestion> {
    let mut text = collapse_whitespace(line);
    if text.chars().count() < 4 {
        return None;
    }
    let marks = extract_marks(&mut text);
    let text = truncate_chars(&text, 1500);
    if text.is_empty() {
        return None;
    }
    Some(ParsedQuestion {
        question_text: text,
        marks,
        topic_name: String::new(),
    })
}

/// Recognises lines starting with `Q1.` / `12.` / `3)` / `(b)` question markers.
fn strip_question_number(line: &str) -> Option<&str> {
    let trimmed = line.trim();
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();

    // "Q. 1", "Q1", "Q 1." ...
    if lower.starts_with('q') {
        let mut idx = 1;
        while idx < bytes.len() && (bytes[idx] == b'.' || bytes[idx] == b')' || bytes[idx] == b' ') {
            idx += 1;
        }
        let digit_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx > digit_start {
            while idx < bytes.len() && (bytes[idx] == b'.' || bytes[idx] == b')' || bytes[idx] == b':') {
                idx += 1;
            }
            let rest = trimmed[idx..].trim_start();
            if !rest.is_empty() {
                return Some(rest);
            }
        }
        return None;
    }

    // "(a) ..." / "(ii) ..." / "(1) ..."
    if bytes[0] == b'(' {
        let mut idx = 1;
        while idx < bytes.len()
            && (bytes[idx].is_ascii_alphanumeric() || bytes[idx] == b'.')
        {
            idx += 1;
        }
        if idx > 1 && idx < bytes.len() && bytes[idx] == b')' {
            let rest = trimmed[idx + 1..].trim_start();
            if !rest.is_empty() {
                return Some(rest);
            }
        }
    }

    // "1." / "1)" / "1:" — only when followed by whitespace then a real sentence.
    let mut idx = 0;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        idx += 1;
    }
    if idx > 0 && idx < bytes.len() && matches!(bytes[idx], b'.' | b')' | b':') {
        let rest = trimmed[idx + 1..].trim_start();
        let rest = rest.strip_prefix('[').map(|s| s.trim_start()).unwrap_or(rest);
        let rest = rest.strip_prefix('(').map(|s| s.trim_start()).unwrap_or(rest);
        if rest.chars().count() >= 8 && rest.chars().next().map(|c| c.is_alphabetic()).unwrap_or(false) {
            return Some(rest);
        }
    }

    None
}

/// Extract `(5 marks)` / `[10]` style mark annotations from the end of a question.
fn extract_marks(text: &mut String) -> i32 {
    let mut out = text.clone();
    let Some(open) = out.rfind(['(', '[']) else {
        return 0;
    };
    let close = if out[open..].starts_with('(') { ')' } else { ']' };
    let Some(rel_close) = out[open..].find(close) else {
        return 0;
    };
    let close_idx = open + rel_close;
    if close_idx + 1 != out.len() {
        // Only trailing annotations like "(5 marks)" count as marks.
        return 0;
    }
    let inner = out[open + 1..close_idx].trim().to_string();
    let lower = inner.to_ascii_lowercase();
    let is_marks_tag = lower.contains("mark") || lower.contains("point");
    let is_bare_number = !lower.is_empty() && lower.chars().all(|c| c.is_ascii_digit());
    let marks = if is_marks_tag {
        first_number(&lower).unwrap_or(0)
    } else if is_bare_number {
        lower.parse::<i32>().unwrap_or(0)
    } else {
        return 0;
    };
    if marks <= 0 {
        return 0;
    }
    out.replace_range(open..=close_idx, "");
    *text = collapse_whitespace(&out);
    marks
}

fn first_number(s: &str) -> Option<i32> {
    let mut digits = String::new();
    for ch in s.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if !digits.is_empty() {
            break;
        }
    }
    digits.parse::<i32>().ok()
}

/// Deterministic syllabus parser used when Gemini is not configured.
pub fn heuristic_syllabus(raw: &str) -> ParsedSyllabus {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<String> = text
        .lines()
        .map(collapse_whitespace)
        .filter(|l| !l.is_empty())
        .collect();
    let has_headers = lines.iter().any(|line| is_unit_header(line));

    let mut units: Vec<ParsedUnit> = Vec::new();
    if has_headers {
        let mut current: Option<ParsedUnit> = None;
        for line in &lines {
            if is_unit_header(line) {
                if let Some(unit) = current.take() {
                    units.push(unit);
                }
                current = Some(ParsedUnit {
                    unit_name: truncate_chars(line, 120),
                    topics: Vec::new(),
                });
            } else if let Some(unit) = current.as_mut() {
                for topic in split_topics(line) {
                    push_topic(&mut unit.topics, topic);
                }
            }
        }
        if let Some(unit) = current.take() {
            units.push(unit);
        }
    } else {
        let mut topics: Vec<String> = Vec::new();
        for line in &lines {
            for topic in split_topics(line) {
                push_topic(&mut topics, topic);
            }
        }
        if !topics.is_empty() {
            units.push(ParsedUnit {
                unit_name: "General".to_string(),
                topics,
            });
        }
    }

    ParsedSyllabus {
        units: units.into_iter().take(30).collect(),
    }
}

fn is_unit_header(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    let trimmed = lower.trim_start_matches(|c: char| !c.is_alphanumeric());
    if !(trimmed.starts_with("unit") || trimmed.starts_with("module") || trimmed.starts_with("chapter"))
    {
        return false;
    }
    // Headers are short lines like "Unit 1: Introduction" or "Module II — Trees".
    let words = collapsed_word_count(line);
    words <= 9 && line.chars().count() <= 100
}

fn collapsed_word_count(line: &str) -> usize {
    line.split_whitespace().count()
}

fn split_topics(line: &str) -> Vec<String> {
    let stripped = strip_list_marker(line);
    if stripped.is_empty() {
        return Vec::new();
    }
    stripped
        .split([';', ',', '|', '•'])
        .map(collapse_whitespace)
        .filter(|s| s.chars().count() >= 2)
        .map(|s| truncate_chars(&s, 120))
        .collect()
}

fn strip_list_marker(line: &str) -> &str {
    let mut s = line.trim();
    s = s.trim_start_matches(['-', '–', '—', '•', '▪', '◦', '*', '·']);
    s = s.trim_start();
    let bytes = s.as_bytes();
    let mut idx = 0;
    while idx < bytes.len()
        && idx < 3
        && (bytes[idx].is_ascii_digit() || bytes[idx].is_ascii_alphabetic())
    {
        idx += 1;
    }
    if idx > 0 && idx < bytes.len() && (bytes[idx] == b'.' || bytes[idx] == b')') {
        s = s[idx + 1..].trim_start();
    }
    s
}

fn push_topic(topics: &mut Vec<String>, topic: String) {
    if topics.len() >= 50 {
        return;
    }
    if topic.is_empty() {
        return;
    }
    if topics.iter().any(|t| t.eq_ignore_ascii_case(&topic)) {
        return;
    }
    topics.push(topic);
}

/// Normalize OCR output: collapse whitespace per line, drop extra blank lines.
fn collapse_lines(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = Vec::new();
    for line in normalized.lines() {
        let cleaned = collapse_whitespace(line);
        if cleaned.is_empty() {
            if !lines.last().map(|l| l.is_empty()).unwrap_or(true) {
                lines.push(String::new());
            }
        } else {
            lines.push(cleaned);
        }
    }
    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines.join("\n")
}

// ── Persistence ────────────────────────────────────────────────────────────

async fn ensure_course(db: &DbPool, user_id: &str, course_name: &str) -> Result<String, BoxError> {
    let mut rows = db
        .query(
            "SELECT id FROM courses WHERE user_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
            libsql::params![user_id.to_string(), course_name.to_string()],
        )
        .await?;
    if let Some(row) = rows.next().await? {
        let id = row.get::<String>(0).unwrap_or_default();
        if !id.is_empty() {
            return Ok(id);
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO courses (id, user_id, code, name) VALUES (?1, ?2, ?3, ?4)",
        libsql::params![
            id.clone(),
            user_id.to_string(),
            String::new(),
            course_name.to_string()
        ],
    )
    .await?;
    tracing::info!(course_id = %id, course_name, "ocr: created course");
    Ok(id)
}

async fn ensure_default_syllabus(db: &DbPool, course_id: &str) -> Result<String, BoxError> {
    let mut rows = db
        .query(
            "SELECT id FROM syllabi WHERE course_id = ?1 ORDER BY unit_order ASC, rowid ASC LIMIT 1",
            libsql::params![course_id.to_string()],
        )
        .await?;
    if let Some(row) = rows.next().await? {
        let id = row.get::<String>(0).unwrap_or_default();
        if !id.is_empty() {
            return Ok(id);
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO syllabi (id, course_id, unit_name, unit_order, topics) VALUES (?1, ?2, 'General', 0, '[]')",
        libsql::params![id.clone(), course_id.to_string()],
    )
    .await?;
    Ok(id)
}

async fn ensure_topic(db: &DbPool, syllabus_id: &str, name: &str) -> Result<String, BoxError> {
    let name = truncate_chars(&collapse_whitespace(name), 80);
    let mut rows = db
        .query(
            "SELECT id FROM topics WHERE syllabus_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
            libsql::params![syllabus_id.to_string(), name.clone()],
        )
        .await?;
    if let Some(row) = rows.next().await? {
        let id = row.get::<String>(0).unwrap_or_default();
        if !id.is_empty() {
            return Ok(id);
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO topics (id, syllabus_id, name) VALUES (?1, ?2, ?3)",
        libsql::params![id.clone(), syllabus_id.to_string(), name],
    )
    .await?;
    Ok(id)
}

async fn persist_paper(
    db: &DbPool,
    upload: &PendingUpload,
    paper: &ParsedPaper,
    ocr_text: &str,
) -> Result<usize, BoxError> {
    let course_name = upload.course_name.trim();
    if course_name.is_empty() {
        return Err("upload is missing course_name".into());
    }
    let course_id = ensure_course(db, &upload.owner_id, course_name).await?;
    let syllabus_id = ensure_default_syllabus(db, &course_id).await?;

    let title = if !upload.title.trim().is_empty() {
        truncate_chars(upload.title.trim(), 200)
    } else if !paper.title.trim().is_empty() {
        truncate_chars(&collapse_whitespace(&paper.title), 200)
    } else if upload.year > 0 {
        format!("{course_name} PYQ {}", upload.year)
    } else {
        format!("{course_name} PYQ Paper")
    };
    let exam_type = if paper.exam_type.trim().is_empty() {
        "end_sem".to_string()
    } else {
        truncate_chars(&collapse_whitespace(&paper.exam_type), 60)
    };
    let paper_id = uuid::Uuid::new_v4().to_string();
    let total_marks: i64 = paper
        .questions
        .iter()
        .map(|q| i64::from(q.marks.max(0)))
        .sum();

    db.execute(
        "INSERT INTO pyq_papers (id, course_id, title, year, exam_type, total_marks, file_path, ocr_text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        libsql::params![
            paper_id.clone(),
            course_id.clone(),
            title,
            upload.year,
            exam_type,
            total_marks,
            upload.file_url.clone(),
            ocr_text.to_string()
        ],
    )
    .await?;

    let mut inserted = 0usize;
    for q in &paper.questions {
        let question_id = uuid::Uuid::new_v4().to_string();
        let question_text = truncate_chars(&q.question_text, 2000);
        let marks = i64::from(q.marks.max(0));
        if q.topic_name.trim().is_empty() {
            db.execute(
                "INSERT INTO questions (id, pyq_paper_id, question_text, marks, year_seen) VALUES (?1, ?2, ?3, ?4, ?5)",
                libsql::params![question_id, paper_id.clone(), question_text, marks, upload.year],
            )
            .await?;
        } else {
            let topic_id = ensure_topic(db, &syllabus_id, &q.topic_name).await?;
            db.execute(
                "INSERT INTO questions (id, pyq_paper_id, topic_id, question_text, marks, year_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                libsql::params![
                    question_id,
                    paper_id.clone(),
                    topic_id,
                    question_text,
                    marks,
                    upload.year
                ],
            )
            .await?;
        }
        inserted += 1;
    }

    db.execute(
        "UPDATE topics SET pyq_count = (SELECT COUNT(*) FROM questions WHERE topic_id = topics.id) WHERE syllabus_id = ?1",
        libsql::params![syllabus_id.clone()],
    )
    .await?;

    Ok(inserted)
}

async fn persist_syllabus(
    db: &DbPool,
    upload: &PendingUpload,
    parsed: &ParsedSyllabus,
) -> Result<(usize, usize), BoxError> {
    let course_name = upload.course_name.trim();
    if course_name.is_empty() {
        return Err("upload is missing course_name".into());
    }
    let course_id = ensure_course(db, &upload.owner_id, course_name).await?;

    // Replace any previous OCR-extracted syllabus for this course so re-runs stay clean.
    db.execute(
        "DELETE FROM topics WHERE syllabus_id IN (SELECT id FROM syllabi WHERE course_id = ?1 AND source_type = 'ocr')",
        libsql::params![course_id.clone()],
    )
    .await?;
    db.execute(
        "DELETE FROM syllabi WHERE course_id = ?1 AND source_type = 'ocr'",
        libsql::params![course_id.clone()],
    )
    .await?;

    let mut unit_count = 0usize;
    let mut topic_count = 0usize;
    for (idx, unit) in parsed.units.iter().enumerate() {
        let unit_name = if unit.unit_name.trim().is_empty() {
            format!("Unit {}", idx + 1)
        } else {
            truncate_chars(&collapse_whitespace(&unit.unit_name), 120)
        };
        let syllabus_id = uuid::Uuid::new_v4().to_string();
        let topics_json = serde_json::to_string(&unit.topics).unwrap_or_else(|_| "[]".to_string());
        db.execute(
            "INSERT INTO syllabi (id, course_id, unit_name, unit_order, topics, source_type) VALUES (?1, ?2, ?3, ?4, ?5, 'ocr')",
            libsql::params![
                syllabus_id.clone(),
                course_id.clone(),
                unit_name,
                (idx as i64) + 1,
                topics_json
            ],
        )
        .await?;
        unit_count += 1;
        for topic in &unit.topics {
            let name = truncate_chars(&collapse_whitespace(topic), 120);
            if name.is_empty() {
                continue;
            }
            let topic_id = uuid::Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO topics (id, syllabus_id, name) VALUES (?1, ?2, ?3)",
                libsql::params![topic_id, syllabus_id.clone(), name],
            )
            .await?;
            topic_count += 1;
        }
    }
    Ok((unit_count, topic_count))
}

async fn mark_processed(db: &DbPool, upload_id: &str, ocr_text: &str) -> Result<(), BoxError> {
    let now = Utc::now().to_rfc3339();
    db.execute(
        "UPDATE file_uploads SET status = 'processed', ocr_text = ?1, error = '', processed_at = ?2 WHERE id = ?3",
        libsql::params![ocr_text.to_string(), now, upload_id.to_string()],
    )
    .await?;
    Ok(())
}

async fn mark_failed(db: &DbPool, upload_id: &str, error: &str) -> Result<(), BoxError> {
    let now = Utc::now().to_rfc3339();
    db.execute(
        "UPDATE file_uploads SET status = 'failed', error = ?1, processed_at = ?2 WHERE id = ?3",
        libsql::params![error.to_string(), now, upload_id.to_string()],
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_encodes_known_vectors() {
        assert_eq!(base64_helper::encode(b""), "");
        assert_eq!(base64_helper::encode(b"f"), "Zg==");
        assert_eq!(base64_helper::encode(b"fo"), "Zm8=");
        assert_eq!(base64_helper::encode(b"foo"), "Zm9v");
        assert_eq!(base64_helper::encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn heuristic_paper_extracts_numbered_questions_and_marks() {
        let raw = "Q1. Explain the OSI model with a neat diagram. (10 marks)\n\
                   Q2. What is normalization? [5 marks]\n\
                   Q3. Define deadlock.\n\
                   (a) List the four necessary conditions for deadlock. (4)\n";
        let paper = heuristic_paper(raw);
        assert_eq!(paper.questions.len(), 4, "questions: {:?}", paper.questions);
        assert_eq!(paper.questions[0].marks, 10);
        assert!(paper.questions[0].question_text.starts_with("Explain the OSI model"));
        assert!(!paper.questions[0].question_text.to_ascii_lowercase().contains("marks"));
        assert_eq!(paper.questions[1].marks, 5);
        assert_eq!(paper.questions[2].marks, 0);
        assert_eq!(paper.questions[3].marks, 4);
    }

    #[test]
    fn heuristic_paper_joins_wrapped_lines() {
        let raw = "1. A long question that wraps\nonto a second line without a marker.\n2. Second question here (2 marks)";
        let paper = heuristic_paper(raw);
        assert_eq!(paper.questions.len(), 2);
        assert!(paper.questions[0]
            .question_text
            .contains("wraps onto a second line"));
        assert_eq!(paper.questions[1].marks, 2);
    }

    #[test]
    fn heuristic_syllabus_parses_units_and_topics() {
        let raw = "Unit 1: Introduction to DBMS\n\
                   - Database system architecture\n\
                   - ER model, Relational model\n\
                   Unit 2: SQL\n\
                   1. DDL and DML commands\n\
                   2. Joins and subqueries\n";
        let parsed = heuristic_syllabus(raw);
        assert_eq!(parsed.units.len(), 2, "units: {:?}", parsed.units);
        assert_eq!(parsed.units[0].unit_name, "Unit 1: Introduction to DBMS");
        assert!(parsed.units[0].topics.contains(&"ER model".to_string()));
        assert!(parsed.units[0]
            .topics
            .contains(&"Database system architecture".to_string()));
        assert_eq!(parsed.units[1].unit_name, "Unit 2: SQL");
        assert!(parsed.units[1].topics.contains(&"DDL and DML commands".to_string()));
    }

    #[test]
    fn heuristic_syllabus_without_headers_uses_general_unit() {
        let raw = "- Arrays\n- Linked lists\n- Stacks and queues\n";
        let parsed = heuristic_syllabus(raw);
        assert_eq!(parsed.units.len(), 1);
        assert_eq!(parsed.units[0].unit_name, "General");
        assert_eq!(parsed.units[0].topics.len(), 3);
    }

    #[test]
    fn parses_fenced_json_responses() {
        let paper_json = "```json\n{\"title\":\"Mid Sem\",\"exam_type\":\"mid_sem\",\"questions\":[{\"question_text\":\"Define paging.\",\"marks\":5,\"topic_name\":\"Memory\"}]}\n```";
        let paper = parse_paper_json(paper_json).unwrap();
        assert_eq!(paper.title, "Mid Sem");
        assert_eq!(paper.exam_type, "mid_sem");
        assert_eq!(paper.questions.len(), 1);
        assert_eq!(paper.questions[0].marks, 5);
        assert_eq!(paper.questions[0].topic_name, "Memory");

        let syl_json = "{\"units\":[{\"unit_name\":\"Unit 1\",\"topics\":[\"OS\",\"Processes\",\"os\"]}]}";
        let syl = parse_syllabus_json(syl_json).unwrap();
        assert_eq!(syl.units.len(), 1);
        assert_eq!(syl.units[0].topics, vec!["OS".to_string(), "Processes".to_string()]);
    }

    #[test]
    fn extract_json_object_handles_prose_and_errors() {
        assert_eq!(extract_json_object("prefix {\"a\": 1} suffix"), Some("{\"a\": 1}"));
        assert_eq!(extract_json_object("no json"), None);
        assert!(parse_paper_json("not json").is_err());
    }

    #[test]
    fn collapse_lines_cleans_ocr_output() {
        let raw = "  line one \r\n\r\n\r\nline   two\r\n\r\n";
        assert_eq!(collapse_lines(raw), "line one\n\nline two");
    }

    #[test]
    fn question_marker_stripping_is_conservative() {
        assert_eq!(strip_question_number("12. What is TCP?"), Some("What is TCP?"));
        assert_eq!(strip_question_number("Q3) Explain DNS"), Some("Explain DNS"));
        assert_eq!(strip_question_number("(b) Define latency"), Some("Define latency"));
        // Years and marks annotations at line start are not question markers.
        assert_eq!(strip_question_number("2027 was the year."), None);
        assert_eq!(strip_question_number("Plain sentence"), None);
        assert_eq!(strip_question_number("10 marks"), None);
    }
}
