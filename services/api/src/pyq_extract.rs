//! Safe local extraction & deterministic parsing for PYQ and syllabus uploads.
//!
//! Enforces strict size and magic-byte validation, extracts text via pure-Rust
//! `pdf-extract` (PDF), UTF-8 (`.txt`/`.md`/`.csv`), or optional local `ocrs` +
//! `rten` models (PNG/JPEG/WebP), with optional `GEMINI_API_KEY` fallback.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const MAX_UPLOAD_RAW_BYTES: usize = 7 * 1024 * 1024; // 7 MB raw (~9.3 MB base64)

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UploadKind {
    Pdf,
    ImagePng,
    ImageJpeg,
    ImageWebp,
    PlainText,
}

impl UploadKind {
    pub fn mime(&self) -> &'static str {
        match self {
            UploadKind::Pdf => "application/pdf",
            UploadKind::ImagePng => "image/png",
            UploadKind::ImageJpeg => "image/jpeg",
            UploadKind::ImageWebp => "image/webp",
            UploadKind::PlainText => "text/plain",
        }
    }

    pub fn is_image(&self) -> bool {
        matches!(self, UploadKind::ImagePng | UploadKind::ImageJpeg | UploadKind::ImageWebp)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ParsedQuestion {
    pub question_text: String,
    pub marks: i32,
    pub topic_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ParsedSyllabusTopic {
    pub name: String,
    pub unit_order: i32,
}

pub fn decode_and_validate_upload(
    file_name: &str,
    declared_mime: &str,
    data_base64: &str,
) -> Result<(Vec<u8>, UploadKind), String> {
    let trimmed = data_base64.trim();
    if trimmed.is_empty() {
        return Err("File content is empty.".to_string());
    }
    // Strip optional data URI prefix (`data:application/pdf;base64,...`).
    let payload = match trimmed.split_once(";base64,") {
        Some((_, b64)) => b64.trim(),
        None => trimmed,
    };
    let bytes = BASE64
        .decode(payload)
        .map_err(|_| "Invalid base64 file encoding.".to_string())?;
    if bytes.is_empty() {
        return Err("Uploaded file is empty.".to_string());
    }
    if bytes.len() > MAX_UPLOAD_RAW_BYTES {
        return Err("Uploaded file exceeds the 7 MB limit.".to_string());
    }

    let kind = detect_kind_by_magic(&bytes, file_name, declared_mime)
        .ok_or_else(|| "Unsupported file type. Upload a PDF, PNG, JPEG, WebP, TXT, MD, or CSV file.".to_string())?;
    Ok((bytes, kind))
}

fn detect_kind_by_magic(bytes: &[u8], file_name: &str, declared_mime: &str) -> Option<UploadKind> {
    if bytes.starts_with(b"%PDF-") {
        return Some(UploadKind::Pdf);
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(UploadKind::ImagePng);
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(UploadKind::ImageJpeg);
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(UploadKind::ImageWebp);
    }
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = declared_mime.trim().to_ascii_lowercase();
    let looks_text_ext = matches!(ext.as_str(), "txt" | "md" | "csv");
    let looks_text_mime = mime.starts_with("text/");
    if (looks_text_ext || looks_text_mime) && !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok() {
        return Some(UploadKind::PlainText);
    }
    None
}

pub async fn extract_text_from_upload(bytes: &[u8], kind: UploadKind) -> Result<String, String> {
    match kind {
        UploadKind::PlainText => std::str::from_utf8(bytes)
            .map(|s| s.to_string())
            .map_err(|_| "Text file must be valid UTF-8.".to_string()),
        UploadKind::Pdf => {
            let owned = bytes.to_vec();
            let extracted = tokio::task::spawn_blocking(move || pdf_extract::extract_text_from_mem(&owned))
                .await
                .map_err(|_| "PDF extraction task failed.".to_string())?;
            match extracted {
                Ok(text) if !text.trim().is_empty() => Ok(text),
                _ => {
                    if let Ok(gemini_text) = extract_with_gemini_bytes(bytes, kind.mime()).await {
                        if !gemini_text.trim().is_empty() {
                            return Ok(gemini_text);
                        }
                    }
                    Err("Could not extract text from PDF (it may be scanned without OCR models or GEMINI_API_KEY configured).".to_string())
                }
            }
        }
        img if img.is_image() => {
            let owned = bytes.to_vec();
            if let Ok(Ok(text)) = tokio::task::spawn_blocking(move || extract_image_with_ocrs(&owned)).await {
                let cleaned = clean_ocr_text(&text);
                if !cleaned.trim().is_empty() {
                    return Ok(cleaned);
                }
            }
            if let Ok(gemini_text) = extract_with_gemini_bytes(bytes, img.mime()).await {
                if !gemini_text.trim().is_empty() {
                    return Ok(gemini_text);
                }
            }
            Err("No local OCR models found (OCRS_MODEL_DIR) and GEMINI_API_KEY is not configured. Upload a text-based PDF or .txt/.md file, or configure OCR models.".to_string())
        }
        _ => Err("Unsupported upload format.".to_string()),
    }
}

fn extract_image_with_ocrs(bytes: &[u8]) -> Result<String, String> {
    use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
    use rten::Model;

    let dir = std::env::var("OCRS_MODEL_DIR").unwrap_or_else(|_| "./data/models".to_string());
    let det_path = Path::new(&dir).join("text-detection.rten");
    let rec_path = Path::new(&dir).join("text-recognition.rten");
    if !det_path.is_file() || !rec_path.is_file() {
        return Err("OCR models not present".to_string());
    }
    let det = Model::load_file(&det_path).map_err(|e| e.to_string())?;
    let rec = Model::load_file(&rec_path).map_err(|e| e.to_string())?;
    let engine = OcrEngine::new(OcrEngineParams {
        detection_model: Some(det),
        recognition_model: Some(rec),
        ..Default::default()
    })
    .map_err(|e| e.to_string())?;

    let img = image::load_from_memory(bytes)
        .map_err(|e| e.to_string())?
        .into_rgb8();
    let img_source = ImageSource::from_bytes(img.as_raw(), img.dimensions()).map_err(|e| e.to_string())?;
    let ocr_input = engine.prepare_input(img_source).map_err(|e| e.to_string())?;
    engine.get_text(&ocr_input).map_err(|e| e.to_string())
}

async fn extract_with_gemini_bytes(bytes: &[u8], mime: &str) -> Result<String, String> {
    let key = std::env::var("GEMINI_API_KEY").unwrap_or_default();
    if key.trim().is_empty() {
        return Err("GEMINI_API_KEY not set".to_string());
    }
    let model = std::env::var("GEMINI_MODEL").unwrap_or_else(|_| "gemini-2.0-flash".to_string());
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    );
    let body = serde_json::json!({
        "contents": [{
            "parts": [
                {"text": "Transcribe all readable exam questions or syllabus text verbatim, preserving question numbers and marks."},
                {"inline_data": {"mime_type": mime, "data": BASE64.encode(bytes)}}
            ]
        }]
    });
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(url)
        .header("x-goog-api-key", key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Gemini returned HTTP {}", resp.status()));
    }
    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(val["candidates"][0]["content"]["parts"][0]["text"]
        .as_str()
        .unwrap_or("")
        .to_string())
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Clean local-OCR text from phone photos: strip exam-paper boilerplate and
/// garbled fragments so only readable question-ish sentences survive.
fn clean_ocr_text(text: &str) -> String {
    let noise_patterns = [
        "maximum marks", "max marks", "roll no", "rollnumber", "rollnumber",
        "time:", "duration", "instructions:", "instruction", "attempt all",
        "answer all", "part-a", "part b", "section a", "section b",
        "page no", "page:", "date:", "branch:", "semester:", "year:",
        "subject code", "subject:", "course code", "university",
        "college", "institute", "examination", "hall ticket",
    ];
    let mut kept: Vec<String> = Vec::new();
    for line in text.lines() {
        let cleaned = collapse_ws(line);
        if cleaned.is_empty() {
            continue;
        }
        let lower = cleaned.to_ascii_lowercase();
        // Drop lines that are exam boilerplate.
        if noise_patterns.iter().any(|p| lower.contains(p)) {
            continue;
        }
        // Drop lines that are mostly symbols/numbers (garbled OCR fragments).
        let letter_count = cleaned.chars().filter(|c| c.is_ascii_alphabetic()).count();
        let total = cleaned.chars().count();
        if total > 0 {
            let ratio = letter_count as f32 / total as f32;
            if ratio < 0.4 {
                continue;
            }
        }
        // Keep lines long enough to be a real question fragment.
        if cleaned.chars().count() >= 8 {
            kept.push(cleaned);
        }
    }
    kept.join("\n")
}

fn strip_question_marker(line: &str) -> Option<&str> {
    let t = line.trim();
    let b = t.as_bytes();
    if b.is_empty() {
        return None;
    }
    let lower = t.to_ascii_lowercase();
    if lower.starts_with('q') {
        let mut i = 1;
        while i < b.len() && matches!(b[i], b'.' | b')' | b' ') {
            i += 1;
        }
        let d0 = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i > d0 {
            while i < b.len() && matches!(b[i], b'.' | b')' | b':') {
                i += 1;
            }
            let rest = t[i..].trim_start();
            if !rest.is_empty() {
                return Some(rest);
            }
        }
        return None;
    }
    if b[0] == b'(' {
        let mut i = 1;
        while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'.') {
            i += 1;
        }
        if i > 1 && i < b.len() && b[i] == b')' {
            let rest = t[i + 1..].trim_start();
            if rest.chars().count() >= 6 {
                return Some(rest);
            }
        }
    }
    let mut i = 0;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    if i > 0 && i < b.len() && matches!(b[i], b'.' | b')' | b':') {
        let rest = t[i + 1..].trim_start();
        if rest.chars().count() >= 8 && rest.chars().next().map(|c| c.is_alphabetic()).unwrap_or(false) {
            return Some(rest);
        }
    }
    None
}

fn extract_trailing_marks(text: &mut String) -> i32 {
    let Some(open) = text.rfind(['(', '[']) else {
        return 0;
    };
    let close = if text.as_bytes()[open] == b'(' { ')' } else { ']' };
    let Some(rel) = text[open..].find(close) else {
        return 0;
    };
    let close_idx = open + rel;
    if close_idx + 1 != text.len() {
        return 0;
    }
    let inner = text[open + 1..close_idx].trim().to_ascii_lowercase();
    let is_tag = inner.contains("mark") || inner.contains("point");
    let is_num = !inner.is_empty() && inner.chars().all(|c| c.is_ascii_digit());
    let marks = if is_tag {
        inner
            .chars()
            .skip_while(|c| !c.is_ascii_digit())
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<i32>()
            .unwrap_or(0)
    } else if is_num {
        inner.parse::<i32>().unwrap_or(0)
    } else {
        0
    };
    if marks <= 0 {
        return 0;
    }
    text.replace_range(open..=close_idx, "");
    *text = collapse_ws(text);
    marks
}

fn guess_topic(question: &str, known_topics: &[String]) -> String {
    let ql = question.to_ascii_lowercase();
    for topic in known_topics {
        let tl = topic.to_ascii_lowercase();
        if tl.len() >= 3 && ql.contains(&tl) {
            return topic.clone();
        }
    }
    // Check meaningful words from the question.
    for kw in [
        ("deadlock", "Deadlocks"),
        ("paging", "Memory Management"),
        ("scheduling", "CPU Scheduling"),
        ("semaphore", "Synchronization"),
        ("normalization", "Normalization"),
        ("sql", "SQL & Queries"),
        ("binary tree", "Trees"),
        ("dijkstra", "Graphs"),
        ("recursion", "Recursion"),
        ("pointer", "Pointers"),
        ("sorting", "Sorting"),
        ("tcp", "Transport Layer"),
        ("http", "Application Layer"),
        ("matrix", "Matrices"),
        ("eigen", "Eigenvalues"),
        ("integral", "Calculus"),
        ("derivative", "Calculus"),
        ("quantum", "Quantum Mechanics"),
        ("laser", "Optics"),
    ] {
        if ql.contains(kw.0) {
            return kw.1.to_string();
        }
    }
    "General".to_string()
}

pub fn parse_paper_text(raw: &str, known_topics: &[String]) -> Vec<ParsedQuestion> {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut out: Vec<ParsedQuestion> = Vec::new();
    let mut current: Option<String> = None;

    let flush = |out: &mut Vec<ParsedQuestion>, buf: Option<String>| {
        if let Some(s) = buf {
            let mut q = collapse_ws(&s);
            if q.chars().count() < 6 {
                return;
            }
            let marks = extract_trailing_marks(&mut q);
            if q.len() > 1500 {
                q = q.chars().take(1500).collect();
            }
            let topic_name = guess_topic(&q, known_topics);
            out.push(ParsedQuestion {
                question_text: q,
                marks: if marks > 0 { marks } else { 5 },
                topic_name,
            });
        }
    };

    for line in text.lines() {
        let cleaned = collapse_ws(line);
        if cleaned.is_empty() {
            continue;
        }
        if let Some(rest) = strip_question_marker(&cleaned) {
            flush(&mut out, current.take());
            current = Some(rest.to_string());
        } else if let Some(buf) = current.as_mut() {
            buf.push(' ');
            buf.push_str(&cleaned);
        }
        if out.len() >= 150 {
            break;
        }
    }
    flush(&mut out, current.take());

    // Fallback: if no Q1./1. markers were detected, split on non-empty lines ending in '?'.
    if out.is_empty() {
        for line in text.lines() {
            let cleaned = collapse_ws(line);
            if cleaned.chars().count() >= 10 && cleaned.ends_with('?') {
                let mut q = cleaned;
                let marks = extract_trailing_marks(&mut q);
                out.push(ParsedQuestion {
                    topic_name: guess_topic(&q, known_topics),
                    question_text: q,
                    marks: if marks > 0 { marks } else { 5 },
                });
                if out.len() >= 50 {
                    break;
                }
            }
        }
    }
    // Fallback 2: split OCR text into sentences (by . ? !) and treat each
    // long enough sentence as a question. Phone photos rarely have clean Q1.
    // markers, so this catches OCR'd questions that flow across lines.
    if out.is_empty() {
        let mut buf = String::new();
        let push_sentence = |out: &mut Vec<ParsedQuestion>, s: &str, known_topics: &[String]| {
            let cleaned = collapse_ws(s);
            if cleaned.chars().count() >= 15 && cleaned.chars().count() <= 1500 {
                let mut q = cleaned;
                let marks = extract_trailing_marks(&mut q);
                out.push(ParsedQuestion {
                    topic_name: guess_topic(&q, known_topics),
                    question_text: q,
                    marks: if marks > 0 { marks } else { 5 },
                });
            }
        };
        for ch in text.chars() {
            if matches!(ch, '.' | '?' | '!') {
                push_sentence(&mut out, &buf, known_topics);
                buf.clear();
                if out.len() >= 150 {
                    break;
                }
            } else {
                buf.push(ch);
            }
        }
        push_sentence(&mut out, &buf, known_topics);
    }
    out
}

pub fn parse_syllabus_text(raw: &str) -> Vec<ParsedSyllabusTopic> {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut unit_order = 0i32;
    let mut seen = std::collections::HashSet::new();
    let mut topics = Vec::new();

    for line in text.lines() {
        let cleaned = collapse_ws(line);
        if cleaned.is_empty() {
            continue;
        }
        let lower = cleaned.to_ascii_lowercase();
        let trimmed_alpha = lower.trim_start_matches(|c: char| !c.is_alphanumeric());
        if (trimmed_alpha.starts_with("unit")
            || trimmed_alpha.starts_with("module")
            || trimmed_alpha.starts_with("chapter"))
            && cleaned.split_whitespace().count() <= 9
        {
            unit_order += 1;
            continue;
        }
        for part in cleaned.split([',', ';', '•', '|']) {
            let p = part
                .trim()
                .trim_start_matches(['-', '*', '·', ' '])
                .trim();
            if p.len() < 3 || p.len() > 100 {
                continue;
            }
            let key = p.to_ascii_lowercase();
            if seen.insert(key) {
                topics.push(ParsedSyllabusTopic {
                    name: p.to_string(),
                    unit_order: unit_order.max(1),
                });
                if topics.len() >= 120 {
                    return topics;
                }
            }
        }
    }
    topics
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_magic_bytes_and_rejects_executables() {
        let mz = BASE64.encode(b"MZ\x90\x00fake-exe");
        assert!(decode_and_validate_upload("paper.pdf", "application/pdf", &mz).is_err());

        let pdf = BASE64.encode(b"%PDF-1.4\nhello");
        let (_, kind) = decode_and_validate_upload("paper.pdf", "application/pdf", &pdf).unwrap();
        assert_eq!(kind, UploadKind::Pdf);

        let txt = BASE64.encode(b"Q1. Explain deadlock. (10 marks)");
        let (_, kind) = decode_and_validate_upload("paper.txt", "text/plain", &txt).unwrap();
        assert_eq!(kind, UploadKind::PlainText);
    }

    #[test]
    fn parses_pyq_paper_and_tags_topics() {
        let raw = "Q1. Explain CPU scheduling algorithms in detail. (10 marks)\n\
                   2) What is deadlock avoidance using Banker's algorithm? [8]\n";
        let known = vec!["Deadlock".to_string()];
        let qs = parse_paper_text(raw, &known);
        assert_eq!(qs.len(), 2);
        assert_eq!(qs[0].marks, 10);
        assert_eq!(qs[0].topic_name, "CPU Scheduling");
        assert_eq!(qs[1].marks, 8);
        assert_eq!(qs[1].topic_name, "Deadlock");
    }

    #[test]
    fn parses_syllabus_units_and_topics() {
        let raw = "Unit 1: Process Management\nCPU Scheduling, Deadlocks; Semaphores\n\
                   Unit 2: Memory\n- Paging\n- Virtual Memory";
        let topics = parse_syllabus_text(raw);
        assert_eq!(topics.len(), 5);
        assert_eq!(topics[0].name, "CPU Scheduling");
        assert_eq!(topics[0].unit_order, 1);
        assert_eq!(topics[3].name, "Paging");
        assert_eq!(topics[3].unit_order, 2);
    }
}
