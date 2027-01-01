//! Safe local extraction & deterministic parsing for PYQ and syllabus uploads.
//!
//! Enforces strict size and magic-byte validation, extracts text via pure-Rust
//! `pdf-extract` (PDF), UTF-8 (`.txt`/`.md`/`.csv`), and for images a local OCR
//! chain — fast engines (`tesseract` CLI, then `ocrs`/`rten` models) first, then
//! the heavier PaddleOCR PP-OCR models via RapidOCR (ONNX Runtime) as a fallback —
//! with Gemini vision as the last resort when `GEMINI_API_KEY` is set (free-tier
//! quota is only spent when local fails). RapidOCR can be skipped entirely by
//! setting `OCR_SKIP_PADDLEOCR=1`.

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
                _ => match extract_with_gemini_bytes(bytes, kind.mime()).await {
                    Ok(gemini_text) if !gemini_text.trim().is_empty() => Ok(gemini_text),
                    Ok(_) => Err(
                        "Could not extract text from this PDF — it has no embedded text (scanned image) and Gemini returned no text."
                            .to_string(),
                    ),
                    Err(e) => Err(format!(
                        "Could not extract text from this PDF — it has no embedded text (scanned image) and the Gemini fallback failed: {e}"
                    )),
                },
            }
        }
        img if img.is_image() => {
            let mut errors: Vec<String> = Vec::new();

            // 1. Local OCR first — offline and free: Tesseract → ocrs → RapidOCR
            //    (PaddleOCR PP-OCR via Python helper). Fast engines first; RapidOCR
            //    is the heavier one and runs last. Set OCR_SKIP_PADDLEOCR=1 to skip it.
            let owned = bytes.to_vec();
            let local = tokio::task::spawn_blocking(move || extract_image_local(&owned)).await;
            match local {
                Ok(Ok(text)) => {
                    let cleaned = clean_ocr_text(&text);
                    if !cleaned.trim().is_empty() {
                        return Ok(cleaned);
                    }
                    errors.push("local OCR: no readable text detected".to_string());
                }
                Ok(Err(e)) => errors.push(format!("local OCR: {e}")),
                Err(_) => errors.push("local OCR: task failed".to_string()),
            }

            // 2. Gemini vision as the last resort, only when configured.
            if !std::env::var("GEMINI_API_KEY").unwrap_or_default().trim().is_empty() {
                match extract_with_gemini_bytes(bytes, img.mime()).await {
                    Ok(text) if !text.trim().is_empty() => return Ok(text),
                    Ok(_) => errors.push("gemini: returned empty text".to_string()),
                    Err(e) => errors.push(format!("gemini: {e}")),
                }
            } else {
                errors.push("gemini: GEMINI_API_KEY not set".to_string());
            }

            Err(format!(
                "Could not read text from the image. Tried — {}. Upload a clear photo or a text-based PDF / .txt file, or fix the above engine errors.",
                errors.join(" | ")
            ))
        }
        _ => Err("Unsupported upload format.".to_string()),
    }
}

/// Local (offline) image OCR chain — fast engines first, heavier RapidOCR last.
///
/// 1. Tesseract CLI (when installed) — fast, good enough for clean scans.
/// 2. the pure-Rust `ocrs` models — no subprocess, reasonably fast.
/// 3. PaddleOCR PP-OCR models via RapidOCR (via the Python helper) — most
///    accurate on phone photos but slowest; skipped entirely when
///    `OCR_SKIP_PADDLEOCR=1`.
///
/// Returns Err listing the reason each engine failed.
fn extract_image_local(bytes: &[u8]) -> Result<String, String> {
    let mut errors: Vec<String> = Vec::new();

    match extract_image_with_tesseract(bytes) {
        Ok(text) if !text.trim().is_empty() => return Ok(text),
        Ok(_) => errors.push("tesseract: no text found".to_string()),
        Err(e) => errors.push(format!("tesseract: {e}")),
    }

    match extract_image_with_ocrs(bytes) {
        Ok(text) if !text.trim().is_empty() => return Ok(text),
        Ok(_) => errors.push("ocrs: no text found".to_string()),
        Err(e) => errors.push(format!("ocrs: {e}")),
    }

    if std::env::var("OCR_SKIP_PADDLEOCR")
        .unwrap_or_default()
        .eq_ignore_ascii_case("1")
    {
        errors.push("paddleocr: skipped via OCR_SKIP_PADDLEOCR=1".to_string());
        return Err(errors.join("; "));
    }

    match extract_image_with_paddleocr(bytes) {
        Ok(text) if !text.trim().is_empty() => Ok(text),
        Ok(_) => {
            errors.push("paddleocr: no text found".to_string());
            Err(errors.join("; "))
        }
        Err(e) => {
            errors.push(format!("paddleocr: {e}"));
            Err(errors.join("; "))
        }
    }
}

/// Paths where the Python OCR helper script may live (image: `/app/ocr`,
/// repo checkout: `infra/ocr`). `OCR_SCRIPT` overrides.
fn find_ocr_script() -> Option<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(p) = std::env::var("OCR_SCRIPT") {
        let p = p.trim().to_string();
        if !p.is_empty() {
            candidates.push(std::path::PathBuf::from(p));
        }
    }
    for p in [
        "/app/ocr/rapidocr_cli.py",
        "./infra/ocr/rapidocr_cli.py",
        "../infra/ocr/rapidocr_cli.py",
    ] {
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

/// PaddleOCR PP-OCR models via RapidOCR (ONNX Runtime) — the primary local OCR
/// engine. Same models as PaddleOCR (far more accurate than Tesseract on phone
/// photos of exam papers) but ~10x lighter since it skips the PaddlePaddle
/// runtime. Runs the `rapidocr_cli.py` helper under Python; the helper also
/// accepts the official `paddleocr` package when only that is installed.
fn extract_image_with_paddleocr(bytes: &[u8]) -> Result<String, String> {
    let script = find_ocr_script()
        .ok_or_else(|| "OCR helper script not found (set OCR_SCRIPT to rapidocr_cli.py)".to_string())?;
    let ext = match image::guess_format(bytes) {
        Ok(image::ImageFormat::Png) => "png",
        Ok(image::ImageFormat::WebP) => "webp",
        _ => "jpg",
    };
    // Downscale big photos before handing them to the Python helper — same
    // reason as Tesseract: less RAM and far less inference time on the free tier.
    let (payload, ext): (Vec<u8>, &str) = match image::load_from_memory(bytes) {
        Ok(img) if img.width().max(img.height()) > OCR_MAX_DIMENSION => {
            let mut buf = Vec::new();
            let encoded = fit_for_ocr(img).write_to(
                &mut std::io::Cursor::new(&mut buf),
                image::ImageFormat::Jpeg,
            );
            match encoded {
                Ok(()) => (buf, "jpg"),
                Err(_) => (bytes.to_vec(), ext),
            }
        }
        _ => (bytes.to_vec(), ext),
    };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("campusgear-ocr-{}-{}.{}", std::process::id(), stamp, ext));
    std::fs::write(&tmp, &payload).map_err(|e| format!("temp file write failed: {e}"))?;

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
                return Err(format!("failed to launch '{python}': {e}"));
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
        return Err(format!("'{python}' exited with {}: {excerpt}", output.status));
    }
    let _ = std::fs::remove_file(&tmp);
    Err(last_err.unwrap_or_else(|| "no python interpreter available".to_string()))
}

/// Max dimension (px) fed to the local OCR engines. Phone photos (4000×3000+)
/// are slow and memory-hungry on the 0.5 vCPU / 512 MB free-tier container;
/// downscaling to 2000 px keeps ~240 DPI on an A4 page while cutting OCR time
/// and peak RAM dramatically.
const OCR_MAX_DIMENSION: u32 = 2000;

/// Downscale an oversized image to `OCR_MAX_DIMENSION` on its longest side,
/// preserving aspect ratio. Smaller images pass through untouched.
fn fit_for_ocr(img: image::DynamicImage) -> image::DynamicImage {
    let max_dim = img.width().max(img.height());
    if max_dim <= OCR_MAX_DIMENSION {
        return img;
    }
    let scale = OCR_MAX_DIMENSION as f32 / max_dim as f32;
    let w = ((img.width() as f32 * scale).round() as u32).max(1);
    let h = ((img.height() as f32 * scale).round() as u32).max(1);
    img.resize(w, h, image::imageops::FilterType::Triangle)
}

/// Best-effort Tesseract pass (secondary local engine). Works when the
/// `tesseract` binary is installed (e.g. `apt-get install tesseract-ocr` in
/// the Docker image); skipped gracefully when absent, falling through to
/// `ocrs` / Gemini.
fn extract_image_with_tesseract(bytes: &[u8]) -> Result<String, String> {
    // Preprocess before OCR: grayscale + downscale big photos (slow and
    // memory-hungry on the free-tier container) + upscale small images
    // (screenshots, low-res photos). All noticeably improve Tesseract
    // accuracy/speed.
    let img = image::load_from_memory(bytes).map_err(|e| format!("cannot decode image: {e}"))?;
    let mut gray = fit_for_ocr(img).to_luma8();
    if gray.width() < 1600 && gray.height() < 1600 {
        gray = image::imageops::resize(
            &gray,
            gray.width() * 2,
            gray.height() * 2,
            image::imageops::FilterType::Lanczos3,
        );
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("campusgear-ocr-{}-{}.png", std::process::id(), stamp));
    gray.save_with_format(&tmp, image::ImageFormat::Png)
        .map_err(|e| format!("temp file write failed: {e}"))?;

    // Page-segmentation modes: 3 = auto (default), 6 = single uniform block.
    // Retry with 6 when 3 reads nothing (helps layouts without clear margins).
    // `--dpi 300` avoids the low-accuracy fallback when the PNG has no DPI info.
    let mut last_err: Option<String> = None;
    for psm in ["3", "6"] {
        let output = std::process::Command::new("tesseract")
            .arg(&tmp)
            .arg("stdout")
            .arg("-l")
            .arg("eng")
            .arg("--dpi")
            .arg("300")
            .arg("--psm")
            .arg(psm)
            .output();
        let output = match output {
            Ok(o) => o,
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                return Err(format!("not installed ({e})"));
            }
        };
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout).to_string();
            if !text.trim().is_empty() {
                let _ = std::fs::remove_file(&tmp);
                return Ok(text);
            }
            last_err = Some(format!("psm {psm}: no text found"));
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let excerpt: String = stderr.trim().chars().take(200).collect();
            last_err = Some(format!("psm {psm}: exit {} {excerpt}", output.status));
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err(last_err.unwrap_or_else(|| "no text found".to_string()))
}

fn extract_image_with_ocrs(bytes: &[u8]) -> Result<String, String> {
    use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
    use rten::Model;

    let dir = std::env::var("OCRS_MODEL_DIR").unwrap_or_else(|_| "./data/models".to_string());
    let det_path = Path::new(&dir).join("text-detection.rten");
    let rec_path = Path::new(&dir).join("text-recognition.rten");
    if !det_path.is_file() || !rec_path.is_file() {
        return Err(format!("OCR models not present in OCRS_MODEL_DIR ({dir})"));
    }
    let det = Model::load_file(&det_path).map_err(|e| e.to_string())?;
    let rec = Model::load_file(&rec_path).map_err(|e| e.to_string())?;
    let engine = OcrEngine::new(OcrEngineParams {
        detection_model: Some(det),
        recognition_model: Some(rec),
        ..Default::default()
    })
    .map_err(|e| e.to_string())?;

    let img = fit_for_ocr(
        image::load_from_memory(bytes).map_err(|e| e.to_string())?,
    )
    .into_rgb8();
    let img_source = ImageSource::from_bytes(img.as_raw(), img.dimensions()).map_err(|e| e.to_string())?;
    let ocr_input = engine.prepare_input(img_source).map_err(|e| e.to_string())?;
    engine.get_text(&ocr_input).map_err(|e| e.to_string())
}

/// Send a file to Gemini (vision for images, native PDF support for PDFs) and
/// return the transcription.
///
/// Google retires model names regularly (`gemini-2.0-flash` is shut down), so
/// requests walk the candidate chain: `GEMINI_MODEL` env (if set) then the
/// built-in defaults. Retired models (HTTP 404), rate limits and server errors
/// move on to the next candidate; auth errors (401/403) stop immediately
/// because the key itself is bad. The final error names the model and HTTP
/// status so callers can see exactly why Gemini failed.
async fn extract_with_gemini_bytes(bytes: &[u8], mime: &str) -> Result<String, String> {
    let key = std::env::var("GEMINI_API_KEY").unwrap_or_default();
    if key.trim().is_empty() {
        return Err("GEMINI_API_KEY not set".to_string());
    }
    let body = serde_json::json!({
        "contents": [{
            "parts": [
                {"text": "Transcribe all readable exam questions or syllabus text verbatim, preserving question numbers and marks."},
                {"inline_data": {"mime_type": mime, "data": BASE64.encode(bytes)}}
            ]
        }],
        "generationConfig": {"temperature": 0.1}
    });
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;

    let mut last_err = String::from("no Gemini model candidates configured");
    for model in crate::llm::gemini_model_candidates() {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        );
        let resp = match client
            .post(&url)
            .header("x-goog-api-key", key.trim())
            .json(&body)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(model = %model, error = %e, "Gemini vision request failed; trying next model");
                last_err = format!("{model} request failed: {e}");
                continue;
            }
        };
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let excerpt: String = text.trim().chars().take(200).collect();
            tracing::warn!(model = %model, status = %status, "Gemini vision returned an error; trying next model");
            last_err = format!("{model} returned HTTP {status}: {excerpt}");
            if matches!(status.as_u16(), 401 | 403) {
                break; // bad/unauthorised API key — other models will fail the same way
            }
            continue;
        }
        let val: serde_json::Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(e) => {
                last_err = format!("{model} returned unreadable JSON: {e}");
                continue;
            }
        };
        let out = val["candidates"][0]["content"]["parts"][0]["text"]
            .as_str()
            .unwrap_or("")
            .to_string();
        if !out.trim().is_empty() {
            return Ok(out);
        }
        last_err = format!("{model} returned empty text");
    }
    Err(last_err)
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
