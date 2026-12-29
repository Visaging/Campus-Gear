//! D5 — PDF generation with Typst: mock papers, formatted resumes, and
//! GapMap reports.
//!
//! Documents are compiled in-process with `typst` + `typst-pdf` (bundled
//! fonts from `typst-assets`), written under `PDF_OUTPUT_DIR` (default
//! `./data/generated`), optionally uploaded to Supabase Storage when
//! `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`)
//! are configured, and recorded in `generated_pdfs`.

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;

use crate::db::{BoxError, DbPool};
use crate::util::{collapse_whitespace, env_or, stable_id, truncate_chars, typst_escape};

// ── Typst world plumbing ───────────────────────────────────────────────────

fn bundled_fonts() -> &'static Vec<Font> {
    static FONTS: OnceLock<Vec<Font>> = OnceLock::new();
    FONTS.get_or_init(|| {
        typst_assets::fonts()
            .flat_map(|data| Font::iter(Bytes::new(data)).collect::<Vec<_>>())
            .collect()
    })
}

struct TypstWorld {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: &'static Vec<Font>,
    main: FileId,
    source: Source,
    text: String,
}

impl TypstWorld {
    fn new(markup: String) -> Self {
        let fonts = bundled_fonts();
        let book = LazyHash::new(FontBook::from_fonts(fonts.iter()));
        let main = FileId::new(RootedPath::new(
            VirtualRoot::Project,
            VirtualPath::new("main.typ").expect("main.typ is a valid virtual path"),
        ));
        let source = Source::new(main, markup.clone());
        Self {
            library: LazyHash::new(Library::default()),
            book,
            fonts,
            main,
            source,
            text: markup,
        }
    }
}

impl World for TypstWorld {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main {
            Ok(self.source.clone())
        } else {
            Err(FileError::NotFound(PathBuf::from("main.typ")))
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main {
            Ok(Bytes::from_string(self.text.clone()))
        } else {
            Err(FileError::NotFound(PathBuf::from("main.typ")))
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<typst::foundations::Duration>) -> Option<Datetime> {
        // Deterministic output: generated documents use fixed dates from data.
        None
    }
}

/// Compile Typst markup to PDF bytes.
pub fn render_pdf(markup: &str) -> Result<Vec<u8>, BoxError> {
    let world = TypstWorld::new(markup.to_string());
    let compiled = typst::compile::<PagedDocument>(&world);
    let document = compiled.output.map_err(|errors| {
        let details = errors
            .iter()
            .map(|e| e.message.to_string())
            .collect::<Vec<_>>()
            .join("; ");
        format!("typst compile failed: {details}")
    })?;
    let bytes = typst_pdf::pdf(&document, &typst_pdf::PdfOptions::default())
        .map_err(|errors| format!("typst pdf export failed: {errors:?}"))?;
    if !bytes.starts_with(b"%PDF") {
        return Err("typst produced a non-PDF byte stream".into());
    }
    Ok(bytes)
}

// ── Entry point ────────────────────────────────────────────────────────────

/// Entry point for `generate-pdfs [--kind all] [--limit N]`.
pub async fn run(db: &DbPool, kind: &str, limit: Option<usize>) -> Result<(), BoxError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .ok();

    let kinds: Vec<&str> = match kind {
        "all" => vec!["mock_paper", "resume", "gap_report"],
        other => vec![other],
    };

    let mut total = 0usize;
    for k in kinds {
        let result = match k {
            "mock_paper" => generate_mock_papers(db, client.as_ref(), limit).await,
            "resume" => generate_resumes(db, client.as_ref(), limit).await,
            "gap_report" => generate_gap_reports(db, client.as_ref(), limit).await,
            other => {
                tracing::warn!(
                    kind = other,
                    "pdf: unknown kind (expected all|mock_paper|resume|gap_report)"
                );
                Ok(0)
            }
        };
        match result {
            Ok(count) => {
                tracing::info!(kind = k, generated = count, "pdf: kind finished");
                total += count;
            }
            Err(e) => tracing::warn!(kind = k, error = %e, "pdf: kind failed"),
        }
    }

    tracing::info!(generated = total, "pdf: run finished");
    Ok(())
}

fn limit_sql(limit: Option<usize>) -> String {
    match limit {
        Some(n) => format!(" LIMIT {}", n as i64),
        None => String::new(),
    }
}

// ── Mock papers ────────────────────────────────────────────────────────────

struct PaperRow {
    id: String,
    owner_id: String,
    course_name: String,
    title: String,
    year: i64,
    exam_type: String,
}

async fn generate_mock_papers(
    db: &DbPool,
    client: Option<&reqwest::Client>,
    limit: Option<usize>,
) -> Result<usize, BoxError> {
    let sql = format!(
        "SELECT p.id, c.user_id, c.name, p.title, p.year, p.exam_type \
         FROM pyq_papers p JOIN courses c ON c.id = p.course_id \
         ORDER BY p.created_at ASC{}",
        limit_sql(limit)
    );
    let mut rows = db.query(&sql, Vec::<libsql::Value>::new()).await?;
    let mut papers = Vec::new();
    while let Some(row) = rows.next().await? {
        papers.push(PaperRow {
            id: row.get::<String>(0).unwrap_or_default(),
            owner_id: row.get::<String>(1).unwrap_or_default(),
            course_name: row.get::<String>(2).unwrap_or_default(),
            title: row.get::<String>(3).unwrap_or_default(),
            year: row.get::<i64>(4).unwrap_or(0),
            exam_type: row.get::<String>(5).unwrap_or_default(),
        });
    }

    let mut generated = 0usize;
    for paper in papers {
        if paper.id.is_empty() || paper.owner_id.is_empty() {
            continue;
        }
        let questions = load_questions(db, &paper.id).await?;
        if questions.is_empty() {
            tracing::info!(paper_id = %paper.id, "pdf: skipping mock paper with no questions");
            continue;
        }
        let markup = build_mock_paper_markup(
            &paper.course_name,
            &paper.title,
            paper.year,
            &paper.exam_type,
            &questions,
        );
        let title = format!("Mock Paper: {}", paper.title);
        match render_pdf(&markup) {
            Ok(bytes) => {
                match store_pdf(
                    db,
                    client,
                    "mock_paper",
                    &paper.owner_id,
                    &paper.id,
                    &title,
                    &bytes,
                )
                .await
                {
                    Ok(path) => {
                        generated += 1;
                        tracing::info!(paper_id = %paper.id, path = %path, bytes = bytes.len(), "pdf: mock paper generated");
                    }
                    Err(e) => tracing::warn!(paper_id = %paper.id, error = %e, "pdf: failed to store mock paper"),
                }
            }
            Err(e) => tracing::warn!(paper_id = %paper.id, error = %e, "pdf: mock paper render failed"),
        }
    }
    Ok(generated)
}

async fn load_questions(db: &DbPool, paper_id: &str) -> Result<Vec<(String, i64)>, BoxError> {
    let mut rows = db
        .query(
            "SELECT question_text, marks FROM questions WHERE pyq_paper_id = ?1 ORDER BY rowid ASC",
            libsql::params![paper_id.to_string()],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let text = row.get::<String>(0).unwrap_or_default();
        let marks = row.get::<i64>(1).unwrap_or(0);
        if !text.trim().is_empty() {
            out.push((text, marks));
        }
    }
    Ok(out)
}

/// Build Typst markup for a mock question paper.
pub fn build_mock_paper_markup(
    course_name: &str,
    title: &str,
    year: i64,
    exam_type: &str,
    questions: &[(String, i64)],
) -> String {
    let mut out = String::new();
    out.push_str("#set page(paper: \"a4\", margin: (x: 2cm, y: 2.2cm))\n");
    out.push_str("#set text(font: \"New Computer Modern\", size: 11pt)\n");
    out.push_str("#set par(justify: true, leading: 0.9em)\n\n");

    let heading = if title.trim().is_empty() {
        format!("{} Mock Paper", course_name.trim())
    } else {
        title.trim().to_string()
    };
    out.push_str(&format!(
        "#align(center)[#text(size: 16pt, weight: \"bold\")[{}]]\n",
        typst_escape(&collapse_whitespace(&heading))
    ));

    let mut meta: Vec<String> = Vec::new();
    if !course_name.trim().is_empty() {
        meta.push(typst_escape(&collapse_whitespace(course_name)));
    }
    if year > 0 {
        meta.push(typst_escape(&format!("Year {year}")));
    }
    if !exam_type.trim().is_empty() {
        meta.push(typst_escape(&humanize_exam(exam_type)));
    }
    if !meta.is_empty() {
        out.push_str(&format!("#align(center)[{}]\n", meta.join(" · ")));
    }

    let total: i64 = questions.iter().map(|(_, marks)| (*marks).max(0)).sum();
    out.push_str("\n#v(0.4em)\n");
    out.push_str(&format!(
        "#align(center)[#text(weight: \"bold\")[Total Marks: {total}]]\n"
    ));
    out.push_str("#v(0.4em)\n#line(length: 100%, stroke: 0.5pt)\n\n");
    out.push_str("#set enum(numbering: \"1.\", indent: 0.5em, spacing: 1em)\n");

    for (index, (text, marks)) in questions.iter().enumerate() {
        let cleaned = typst_escape(&collapse_whitespace(text));
        if *marks > 0 {
            out.push_str(&format!(
                "+ {cleaned} #h(1fr) #text(weight: \"bold\")[({marks})]\n"
            ));
        } else {
            out.push_str(&format!("+ {cleaned}\n"));
        }
        let _ = index;
    }
    out.push('\n');
    out
}

fn humanize_exam(exam_type: &str) -> String {
    let lower = exam_type.trim().to_ascii_lowercase();
    match lower.as_str() {
        "mid_sem" | "midsem" | "mid-sem" => "Mid Semester Examination".to_string(),
        "end_sem" | "endsem" | "end-sem" => "End Semester Examination".to_string(),
        "quiz" => "Quiz".to_string(),
        "unit_test" | "unit-test" => "Unit Test".to_string(),
        other => {
            if other.is_empty() {
                "Examination".to_string()
            } else {
                let mut chars = lower.chars();
                match chars.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                    None => String::new(),
                }
            }
        }
    }
}

// ── Resumes ────────────────────────────────────────────────────────────────

async fn generate_resumes(
    db: &DbPool,
    client: Option<&reqwest::Client>,
    limit: Option<usize>,
) -> Result<usize, BoxError> {
    let sql = format!(
        "SELECT r.id, r.user_id, r.title, d.content \
         FROM resumes r JOIN resume_docs d ON d.resume_id = r.id \
         ORDER BY r.created_at ASC{}",
        limit_sql(limit)
    );
    let mut rows = db.query(&sql, Vec::<libsql::Value>::new()).await?;
    let mut resumes = Vec::new();
    while let Some(row) = rows.next().await? {
        resumes.push((
            row.get::<String>(0).unwrap_or_default(),
            row.get::<String>(1).unwrap_or_default(),
            row.get::<String>(2).unwrap_or_default(),
            row.get::<String>(3).unwrap_or_default(),
        ));
    }

    let mut generated = 0usize;
    for (id, owner_id, doc_title, content_json) in resumes {
        if id.is_empty() || owner_id.is_empty() {
            continue;
        }
        let content: Value = match serde_json::from_str(&content_json) {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(resume_id = %id, error = %e, "pdf: resume content is not valid JSON; skipping");
                continue;
            }
        };
        let markup = build_resume_markup(&doc_title, &content);
        let title = format!("Resume: {doc_title}");
        match render_pdf(&markup) {
            Ok(bytes) => {
                match store_pdf(db, client, "resume", &owner_id, &id, &title, &bytes).await {
                    Ok(path) => {
                        generated += 1;
                        tracing::info!(resume_id = %id, path = %path, bytes = bytes.len(), "pdf: resume generated");
                    }
                    Err(e) => tracing::warn!(resume_id = %id, error = %e, "pdf: failed to store resume"),
                }
            }
            Err(e) => tracing::warn!(resume_id = %id, error = %e, "pdf: resume render failed"),
        }
    }
    Ok(generated)
}

fn json_string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(collapse_whitespace)
        .unwrap_or_default()
}

fn json_string_list(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| match item {
                    Value::String(s) => Some(collapse_whitespace(s)),
                    Value::Object(obj) => {
                        // Tolerate objects like {"text": "..."} or {"name": "..."}.
                        obj.get("text")
                            .or_else(|| obj.get("name"))
                            .or_else(|| obj.get("title"))
                            .and_then(|v| v.as_str())
                            .map(collapse_whitespace)
                    }
                    _ => None,
                })
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn json_number(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(|v| v.as_f64())
}

fn push_section(out: &mut String, heading: &str, items: &[String]) {
    let items: Vec<&String> = items.iter().filter(|s| !s.trim().is_empty()).collect();
    if items.is_empty() {
        return;
    }
    out.push_str(&format!("== {heading}\n"));
    for item in items {
        out.push_str(&format!(
            "- {}\n",
            typst_escape(&collapse_whitespace(item))
        ));
    }
    out.push('\n');
}

/// Build Typst markup for a resume PDF from the stored `ResumeContent` JSON.
pub fn build_resume_markup(doc_title: &str, content: &Value) -> String {
    let mut out = String::new();
    out.push_str("#set page(paper: \"a4\", margin: (x: 1.8cm, y: 1.6cm))\n");
    out.push_str("#set text(font: \"New Computer Modern\", size: 10.5pt)\n");
    out.push_str("#set par(leading: 0.85em)\n\n");

    let name = {
        let n = json_string(content, "name");
        if n.is_empty() {
            let t = collapse_whitespace(doc_title);
            if t.is_empty() {
                "Resume".to_string()
            } else {
                t
            }
        } else {
            n
        }
    };
    out.push_str(&format!(
        "#align(center)[#text(size: 20pt, weight: \"bold\")[{}]]\n",
        typst_escape(&name)
    ));

    let mut contact: Vec<String> = Vec::new();
    let email = json_string(content, "email");
    if !email.is_empty() {
        contact.push(email);
    }
    let branch = json_string(content, "branch");
    if !branch.is_empty() {
        contact.push(branch);
    }
    if let Some(year) = json_number(content, "year") {
        if year > 0.0 {
            contact.push(format!("Year {}", year as i64));
        }
    }
    if let Some(cgpa) = json_number(content, "cgpa") {
        if cgpa > 0.0 {
            contact.push(format!("CGPA {cgpa:.2}"));
        }
    }
    if !contact.is_empty() {
        let rendered = contact
            .iter()
            .map(|c| typst_escape(&collapse_whitespace(c)))
            .collect::<Vec<_>>()
            .join(" · ");
        out.push_str(&format!("#align(center)[{rendered}]\n"));
    }
    out.push_str("\n#line(length: 100%, stroke: 0.5pt)\n\n");

    let summary = json_string(content, "summary");
    if !summary.is_empty() {
        out.push_str("== Summary\n");
        out.push_str(&format!("{}\n\n", typst_escape(&summary)));
    }

    push_section(&mut out, "Education", &json_string_list(content, "education"));
    push_section(&mut out, "Skills", &json_string_list(content, "skills"));
    push_section(&mut out, "Projects", &json_string_list(content, "projects"));
    push_section(&mut out, "Experience", &json_string_list(content, "experience"));
    push_section(&mut out, "Links", &json_string_list(content, "links"));

    let score = json_number(content, "ats_score");
    let tips = json_string_list(content, "ats_tips");
    if let Some(score) = score {
        out.push_str("== ATS Score\n");
        out.push_str(&format!(
            "#text(weight: \"bold\")[{} / 100]\n",
            score.round() as i64
        ));
        for tip in &tips {
            out.push_str(&format!(
                "- {}\n",
                typst_escape(&collapse_whitespace(tip))
            ));
        }
        out.push('\n');
    }

    out
}

// ── GapMap reports ─────────────────────────────────────────────────────────

async fn generate_gap_reports(
    db: &DbPool,
    client: Option<&reqwest::Client>,
    limit: Option<usize>,
) -> Result<usize, BoxError> {
    let sql = format!(
        "SELECT id, user_id, course_name, overall_coverage_pct, report_json \
         FROM gap_snapshots ORDER BY created_at ASC{}",
        limit_sql(limit)
    );
    let mut rows = db.query(&sql, Vec::<libsql::Value>::new()).await?;
    let mut reports = Vec::new();
    while let Some(row) = rows.next().await? {
        reports.push((
            row.get::<String>(0).unwrap_or_default(),
            row.get::<String>(1).unwrap_or_default(),
            row.get::<String>(2).unwrap_or_default(),
            row.get::<f64>(3).unwrap_or(0.0),
            row.get::<String>(4).unwrap_or_default(),
        ));
    }

    let mut generated = 0usize;
    for (id, owner_id, course_name, coverage, report_json) in reports {
        if id.is_empty() || owner_id.is_empty() {
            continue;
        }
        let report: Value = match serde_json::from_str(&report_json) {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(snapshot_id = %id, error = %e, "pdf: gap report JSON invalid; skipping");
                continue;
            }
        };
        let markup = build_gap_report_markup(&course_name, coverage, &report);
        let title = format!(
            "Gap Report: {}",
            if course_name.trim().is_empty() {
                "Course"
            } else {
                course_name.trim()
            }
        );
        match render_pdf(&markup) {
            Ok(bytes) => {
                match store_pdf(db, client, "gap_report", &owner_id, &id, &title, &bytes).await {
                    Ok(path) => {
                        generated += 1;
                        tracing::info!(snapshot_id = %id, path = %path, bytes = bytes.len(), "pdf: gap report generated");
                    }
                    Err(e) => tracing::warn!(snapshot_id = %id, error = %e, "pdf: failed to store gap report"),
                }
            }
            Err(e) => tracing::warn!(snapshot_id = %id, error = %e, "pdf: gap report render failed"),
        }
    }
    Ok(generated)
}

fn value_string(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(s)) => collapse_whitespace(s),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn value_f64(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(|v| v.as_f64())
}

/// Build Typst markup for a GapMap report from the stored `GapReport` JSON.
pub fn build_gap_report_markup(course_name: &str, coverage_pct: f64, report: &Value) -> String {
    let mut out = String::new();
    out.push_str("#set page(paper: \"a4\", margin: (x: 1.9cm, y: 1.8cm))\n");
    out.push_str("#set text(font: \"New Computer Modern\", size: 10.5pt)\n");
    out.push_str("#set par(leading: 0.9em)\n\n");

    let course = if course_name.trim().is_empty() {
        value_string(report, "course_name")
    } else {
        collapse_whitespace(course_name)
    };
    let heading = if course.is_empty() {
        "GapMap Report".to_string()
    } else {
        format!("GapMap Report — {course}")
    };
    out.push_str(&format!(
        "#align(center)[#text(size: 17pt, weight: \"bold\")[{}]]\n",
        typst_escape(&heading)
    ));

    let coverage = if coverage_pct > 0.0 {
        coverage_pct
    } else {
        value_f64(report, "overall_coverage_pct").unwrap_or(0.0)
    };
    out.push_str(&format!(
        "#align(center)[Overall coverage: #text(weight: \"bold\")[{:.1}%]]\n",
        coverage
    ));
    out.push_str("\n#line(length: 100%, stroke: 0.5pt)\n\n");

    let weak = report
        .get("weak_topics")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let strong = report
        .get("strong_topics")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let fix_plan = report
        .get("fix_plan")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    // Weak topics table.
    out.push_str("== Weak Topics\n");
    if weak.is_empty() {
        out.push_str("_No weak topics detected._\n\n");
    } else {
        out.push_str("#table(\n  columns: (1fr, auto, auto, auto),\n  inset: 6pt,\n  align: (left, right, right, right),\n");
        out.push_str("  [*Topic*], [*Marks %*], [*Weight*], [*Priority*],\n");
        for topic in &weak {
            let name = value_string(topic, "topic_name");
            let marks = value_f64(topic, "marks_pct").unwrap_or(0.0);
            let weight = value_f64(topic, "weightage_score").unwrap_or(0.0);
            let priority = value_string(topic, "priority");
            out.push_str(&format!(
                "  [{}], [{marks:.1}], [{weight:.2}], [{}],\n",
                typst_escape(&name),
                typst_escape(&priority)
            ));
        }
        out.push_str(")\n\n");
    }

    // Strong topics table.
    out.push_str("== Strong Topics\n");
    if strong.is_empty() {
        out.push_str("_No strong topics recorded yet._\n\n");
    } else {
        out.push_str("#table(\n  columns: (1fr, auto, auto),\n  inset: 6pt,\n  align: (left, right, right),\n");
        out.push_str("  [*Topic*], [*Marks %*], [*Weight*],\n");
        for topic in &strong {
            let name = value_string(topic, "topic_name");
            let marks = value_f64(topic, "marks_pct").unwrap_or(0.0);
            let weight = value_f64(topic, "weightage_score").unwrap_or(0.0);
            out.push_str(&format!(
                "  [{}], [{marks:.1}], [{weight:.2}],\n",
                typst_escape(&name)
            ));
        }
        out.push_str(")\n\n");
    }

    // Fix plan.
    out.push_str("== Fix Plan\n");
    if fix_plan.is_empty() {
        out.push_str("_No fix plan steps available._\n\n");
    } else {
        let mut steps: Vec<&Value> = fix_plan.iter().collect();
        steps.sort_by_key(|step| {
            value_f64(step, "order")
                .map(|o| o as i64)
                .unwrap_or(i64::MAX)
        });
        out.push_str("#set enum(numbering: \"1.\", indent: 0.5em, spacing: 0.8em)\n");
        for step in steps {
            let topic = value_string(step, "topic_name");
            let action = value_string(step, "action");
            let hours = value_f64(step, "estimated_hours").unwrap_or(0.0);
            let mut line = String::new();
            if !topic.is_empty() {
                line.push_str(&format!("#text(weight: \"bold\")[{}]. ", typst_escape(&topic)));
            }
            line.push_str(&typst_escape(&action));
            if hours > 0.0 {
                line.push_str(&format!(
                    " #h(1fr) #text(size: 9pt)[~{hours:.1} h]"
                ));
            }
            out.push_str(&format!("+ {line}\n"));
        }
        out.push('\n');
    }

    out
}

// ── Storage (local file + optional Supabase upload + DB record) ────────────

fn supabase_config() -> Option<(String, String)> {
    let url = std::env::var("SUPABASE_URL")
        .ok()
        .map(|v| v.trim().trim_end_matches('/').to_string())
        .filter(|v| !v.is_empty())?;
    let key = std::env::var("SUPABASE_SERVICE_KEY")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| {
            std::env::var("SUPABASE_SERVICE_ROLE_KEY")
                .ok()
                .filter(|v| !v.trim().is_empty())
        })?;
    Some((url, key))
}

fn sanitize_filename(input: &str) -> String {
    input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect()
}

async fn store_pdf(
    db: &DbPool,
    client: Option<&reqwest::Client>,
    kind: &str,
    owner_id: &str,
    ref_id: &str,
    title: &str,
    bytes: &[u8],
) -> Result<String, BoxError> {
    let dir = env_or("PDF_OUTPUT_DIR", "./data/generated");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("cannot create PDF output dir '{dir}': {e}"))?;
    let filename = format!("{kind}_{}.pdf", sanitize_filename(ref_id));
    let path = Path::new(&dir).join(&filename);
    std::fs::write(&path, bytes).map_err(|e| format!("cannot write '{}': {e}", path.display()))?;
    let file_path = path.to_string_lossy().to_string();

    let mut remote_url = String::new();
    if let (Some(client), Some((base, key))) = (client, supabase_config()) {
        let bucket = env_or("SUPABASE_BUCKET", "generated");
        let object_path = format!("{kind}/{filename}");
        let upload_url = format!(
            "{base}/storage/v1/object/{bucket}/{object_path}"
        );
        let response = client
            .put(&upload_url)
            .header("Authorization", format!("Bearer {key}"))
            .header("apikey", key.clone())
            .header("Content-Type", "application/pdf")
            .header("x-upsert", "true")
            .body(bytes.to_vec())
            .send()
            .await;
        match response {
            Ok(resp) if resp.status().is_success() => {
                remote_url = format!(
                    "{base}/storage/v1/object/public/{bucket}/{object_path}"
                );
                tracing::info!(kind, ref_id, remote_url = %remote_url, "pdf: uploaded to Supabase Storage");
            }
            Ok(resp) => {
                let status = resp.status();
                let text = resp.text().await.unwrap_or_default();
                tracing::warn!(
                    kind,
                    ref_id,
                    %status,
                    body = %truncate_chars(text.trim(), 160),
                    "pdf: Supabase upload failed; keeping local copy only"
                );
            }
            Err(e) => {
                tracing::warn!(kind, ref_id, error = %e, "pdf: Supabase upload failed; keeping local copy only");
            }
        }
    }

    let id = stable_id("pdf", &format!("{kind}|{ref_id}|{owner_id}"));
    db.execute(
        "INSERT INTO generated_pdfs (id, owner_id, kind, ref_id, title, file_path, bytes, remote_url) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) \
         ON CONFLICT(id) DO UPDATE SET \
            title = excluded.title, \
            file_path = excluded.file_path, \
            bytes = excluded.bytes, \
            remote_url = excluded.remote_url, \
            created_at = datetime('now')",
        libsql::params![
            id,
            owner_id.to_string(),
            kind.to_string(),
            ref_id.to_string(),
            title.to_string(),
            file_path.clone(),
            bytes.len() as i64,
            remote_url
        ],
    )
    .await?;

    Ok(file_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn renders_mock_paper_pdf() {
        let questions = vec![
            (
                "Explain the OSI model with a diagram. Specials: # $ * _ [ ] < > @ \\ \" '".to_string(),
                10,
            ),
            ("What is normalization? [5 marks]".to_string(), 5),
            ("Define deadlock.".to_string(), 0),
        ];
        let markup = build_mock_paper_markup(
            "CS301 Database Systems",
            "Database Systems Mock Paper",
            2027,
            "end_sem",
            &questions,
        );
        let bytes = render_pdf(&markup).expect("mock paper should render");
        assert!(bytes.starts_with(b"%PDF"), "expected PDF magic bytes");
        assert!(bytes.len() > 1000, "pdf suspiciously small: {}", bytes.len());
    }

    #[test]
    fn renders_resume_pdf() {
        let content = json!({
            "name": "Ada Lovelace",
            "email": "ada@example.com",
            "branch": "CSE",
            "year": 3,
            "cgpa": 9.1,
            "summary": "Backend-leaning builder who likes #databases and $systems.",
            "education": ["B.Tech CSE — Example University (2024-2028)"],
            "skills": ["Rust", "TypeScript", "SQL"],
            "projects": ["Project Idk — study copilot"],
            "experience": ["Intern @ Acme Labs"],
            "links": ["https://github.com/ada"],
            "ats_score": 82,
            "ats_tips": ["Add measurable impact to projects"]
        });
        let markup = build_resume_markup("SDE Resume", &content);
        let bytes = render_pdf(&markup).expect("resume should render");
        assert!(bytes.starts_with(b"%PDF"));
        assert!(bytes.len() > 1000);
    }

    #[test]
    fn renders_gap_report_pdf_with_tables_and_escaping() {
        let report = json!({
            "course_id": "c1",
            "course_name": "CS301",
            "weak_topics": [
                {"topic_id": "t1", "topic_name": "Normalization #2 [BCNF]", "marks_pct": 42.5, "weightage_score": 2.4, "pyq_count": 3, "priority": "Critical"},
                {"topic_id": "t2", "topic_name": "Transactions", "marks_pct": 55.0, "weightage_score": 1.9, "pyq_count": 2, "priority": "High"}
            ],
            "strong_topics": [
                {"topic_id": "t3", "topic_name": "ER Model", "marks_pct": 88.0, "weightage_score": 1.5}
            ],
            "overall_coverage_pct": 61.25,
            "fix_plan": [
                {"topic_id": "t1", "topic_name": "Normalization", "action": "Revise 1NF→BCNF with $examples and practice 10 PYQs", "estimated_hours": 3.5, "order": 1},
                {"topic_id": "t2", "topic_name": "Transactions", "action": "Summarize ACID + isolation levels", "estimated_hours": 2.0, "order": 2}
            ]
        });
        let markup = build_gap_report_markup("CS301", 61.25, &report);
        let bytes = render_pdf(&markup).expect("gap report should render");
        assert!(bytes.starts_with(b"%PDF"));
        assert!(bytes.len() > 1000);
    }

    #[test]
    fn sanitizes_filenames() {
        assert_eq!(sanitize_filename("abc/def ghi?jkl"), "abc_def_ghi_jkl");
        assert!(sanitize_filename(&"x".repeat(200)).len() <= 65);
    }

    #[test]
    fn tolerates_minimal_json_documents() {
        let markup = build_resume_markup("", &json!({}));
        assert!(markup.contains("Resume"));
        let markup = build_gap_report_markup("", 0.0, &json!({}));
        assert!(markup.contains("GapMap Report"));
    }
}
