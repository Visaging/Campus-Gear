//! BuildSprint module endpoints (Phase G).
//!
//! GET  /sprints    -> user's sprints with recent day logs + challenge catalog
//! POST /sprint/join -> start a challenge
//! POST /sprint/day  -> log the next day of a sprint (auto-completes at total_days)

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;
use validator::Validate;

use crate::llm::LLM;
use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

/// One row of the sprint list query:
/// `(id, challenge_name, day_completed, total_days, project_url, is_completed, completed_at, created_at)`.
type SprintRow = (String, String, i64, i64, String, bool, Option<String>, String);

struct ChallengeDef {
    name: &'static str,
    description: &'static str,
    total_days: i64,
    /// One of: beginner | intermediate | experienced | hacker
    level: &'static str,
    category: &'static str,
    skills: &'static [&'static str],
}

const CHALLENGES: [ChallengeDef; 48] = [
    // ============================ BEGINNER ============================
    ChallengeDef {
        name: "7-day portfolio website",
        description: "Build a one-page personal site and publish it on GitHub Pages.",
        total_days: 7,
        level: "beginner",
        category: "Web",
        skills: &["HTML", "CSS"],
    },
    ChallengeDef {
        name: "7-day resume sprint",
        description: "Polish one resume section per day for a week.",
        total_days: 7,
        level: "beginner",
        category: "Career",
        skills: &["Resume"],
    },
    ChallengeDef {
        name: "7-day Git basics",
        description: "Learn one git command a day: init, status, add, commit, branch, push, pull request.",
        total_days: 7,
        level: "beginner",
        category: "Tools",
        skills: &["Git", "GitHub"],
    },
    ChallengeDef {
        name: "7-day Python basics",
        description: "Write a tiny Python program each day — variables, loops, lists, functions, files.",
        total_days: 7,
        level: "beginner",
        category: "Programming",
        skills: &["Python"],
    },
    ChallengeDef {
        name: "14-day HTML & CSS landing page",
        description: "Rebuild a landing page from a screenshot, one section every two days.",
        total_days: 14,
        level: "beginner",
        category: "Web",
        skills: &["HTML", "CSS"],
    },
    ChallengeDef {
        name: "14-day JavaScript starter",
        description: "Practice DOM, events, arrays and fetch by building a to-do app.",
        total_days: 14,
        level: "beginner",
        category: "Web",
        skills: &["JavaScript"],
    },
    ChallengeDef {
        name: "7-day terminal bootcamp",
        description: "Learn 10 shell commands a day and finish with your own cheat sheet.",
        total_days: 7,
        level: "beginner",
        category: "Tools",
        skills: &["Terminal"],
    },
    ChallengeDef {
        name: "14-day LinkedIn glow-up",
        description: "Headline, about, experience, projects, posts — one improvement per day.",
        total_days: 14,
        level: "beginner",
        category: "Career",
        skills: &["Networking"],
    },
    ChallengeDef {
        name: "7-day LeetCode easy streak",
        description: "Solve one easy problem a day and write down the pattern.",
        total_days: 7,
        level: "beginner",
        category: "DSA",
        skills: &["Arrays", "Strings"],
    },
    ChallengeDef {
        name: "14-day SQL basics",
        description: "Practice SELECT, WHERE, GROUP BY and JOIN on a sample database.",
        total_days: 14,
        level: "beginner",
        category: "Data",
        skills: &["SQL"],
    },
    ChallengeDef {
        name: "14-day Linux commands",
        description: "Explore one command a day and log what it does with an example.",
        total_days: 14,
        level: "beginner",
        category: "Systems",
        skills: &["Linux"],
    },
    ChallengeDef {
        name: "7-day Figma design basics",
        description: "Recreate one UI screen a day in Figma and log the share link.",
        total_days: 7,
        level: "beginner",
        category: "Design",
        skills: &["Figma"],
    },
    // ========================== INTERMEDIATE ==========================
    ChallengeDef {
        name: "30-day portfolio website",
        description: "Ship one section per day until your portfolio is live.",
        total_days: 30,
        level: "intermediate",
        category: "Web",
        skills: &["HTML", "CSS", "JavaScript"],
    },
    ChallengeDef {
        name: "30-day DSA streak",
        description: "Solve one problem a day and log the pattern you practised.",
        total_days: 30,
        level: "intermediate",
        category: "DSA",
        skills: &["DSA"],
    },
    ChallengeDef {
        name: "30-day open source",
        description: "Make one contribution a day — docs, issues or pull requests.",
        total_days: 30,
        level: "intermediate",
        category: "Open Source",
        skills: &["Git", "GitHub"],
    },
    ChallengeDef {
        name: "14-day React app",
        description: "Build a movie tracker with components, state and fetch.",
        total_days: 14,
        level: "intermediate",
        category: "Web",
        skills: &["React", "JavaScript"],
    },
    ChallengeDef {
        name: "14-day REST API with Node",
        description: "Build a CRUD API with Express and test every route in Postman.",
        total_days: 14,
        level: "intermediate",
        category: "Web",
        skills: &["Node.js", "Express"],
    },
    ChallengeDef {
        name: "14-day Python automation",
        description: "Automate file renaming, PDF merging and weekly email reports.",
        total_days: 14,
        level: "intermediate",
        category: "Systems",
        skills: &["Python"],
    },
    ChallengeDef {
        name: "30-day 30-minutes-a-day coding",
        description: "Code for 30 minutes daily and post a short update on what you built.",
        total_days: 30,
        level: "intermediate",
        category: "Career",
        skills: &["Consistency"],
    },
    ChallengeDef {
        name: "14-day Flutter weather app",
        description: "Build a weather app in Flutter, one screen per day.",
        total_days: 14,
        level: "intermediate",
        category: "Mobile",
        skills: &["Flutter", "Dart"],
    },
    ChallengeDef {
        name: "14-day pandas data analysis",
        description: "Clean, plot and summarize a Kaggle dataset with pandas.",
        total_days: 14,
        level: "intermediate",
        category: "Data",
        skills: &["Python", "pandas"],
    },
    ChallengeDef {
        name: "14-day TryHackMe basics",
        description: "Complete beginner rooms and log one security takeaway each day.",
        total_days: 14,
        level: "intermediate",
        category: "Security",
        skills: &["Security"],
    },
    ChallengeDef {
        name: "14-day ML starter with scikit-learn",
        description: "Train models on classic datasets and compare metrics.",
        total_days: 14,
        level: "intermediate",
        category: "AI/ML",
        skills: &["Python", "ML"],
    },
    ChallengeDef {
        name: "14-day AWS free tier tour",
        description: "Spin up S3, EC2, Lambda and a static site — log the bill each day (keep it zero).",
        total_days: 14,
        level: "intermediate",
        category: "DevOps",
        skills: &["AWS"],
    },
    // =========================== EXPERIENCED ===========================
    ChallengeDef {
        name: "30-day Rust CLI tool",
        description: "Build a small command-line tool in Rust, one feature per day.",
        total_days: 30,
        level: "experienced",
        category: "Systems",
        skills: &["Rust"],
    },
    ChallengeDef {
        name: "30-day full-stack SaaS clone",
        description: "Clone a small SaaS: auth, dashboard, billing stub and deploy.",
        total_days: 30,
        level: "experienced",
        category: "Web",
        skills: &["Next.js", "SQL"],
    },
    ChallengeDef {
        name: "30-day system design notes",
        description: "Write one page a day on a classic design problem — URL shortener to feed.",
        total_days: 30,
        level: "experienced",
        category: "Systems",
        skills: &["System Design"],
    },
    ChallengeDef {
        name: "30-day ML project",
        description: "Go from dataset to deployed model with a demo UI.",
        total_days: 30,
        level: "experienced",
        category: "AI/ML",
        skills: &["Python", "PyTorch"],
    },
    ChallengeDef {
        name: "30-day CTF challenge",
        description: "Solve one CTF challenge a day across web, crypto and forensics.",
        total_days: 30,
        level: "experienced",
        category: "Security",
        skills: &["CTF"],
    },
    ChallengeDef {
        name: "30-day Docker & Kubernetes lab",
        description: "Containerize an app, then run it on a local Kubernetes cluster.",
        total_days: 30,
        level: "experienced",
        category: "DevOps",
        skills: &["Docker", "Kubernetes"],
    },
    ChallengeDef {
        name: "30-day mobile app publish",
        description: "Build and ship an app to TestFlight or the Play internal track.",
        total_days: 30,
        level: "experienced",
        category: "Mobile",
        skills: &["React Native"],
    },
    ChallengeDef {
        name: "30-day data pipeline",
        description: "Ingest, transform, store and visualize a live dataset end to end.",
        total_days: 30,
        level: "experienced",
        category: "Data",
        skills: &["Python", "SQL"],
    },
    ChallengeDef {
        name: "30-day game in Godot",
        description: "Build a 2D platformer, one mechanic per day.",
        total_days: 30,
        level: "experienced",
        category: "Game Dev",
        skills: &["Godot"],
    },
    ChallengeDef {
        name: "30-day blockchain dApp",
        description: "Write, test and deploy a smart contract plus a frontend.",
        total_days: 30,
        level: "experienced",
        category: "Blockchain",
        skills: &["Solidity"],
    },
    ChallengeDef {
        name: "30-day technical blog",
        description: "Publish one short post a day about what you learned.",
        total_days: 30,
        level: "experienced",
        category: "Career",
        skills: &["Writing"],
    },
    ChallengeDef {
        name: "30-day open-source maintainer",
        description: "Triage issues, review PRs and cut a release for a project.",
        total_days: 30,
        level: "experienced",
        category: "Open Source",
        skills: &["Git", "Code Review"],
    },
    // ============================= HACKER =============================
    ChallengeDef {
        name: "30-day compiler in Rust",
        description: "Build a tiny expression compiler — lexer, parser, evaluator.",
        total_days: 30,
        level: "hacker",
        category: "Systems",
        skills: &["Rust", "Compilers"],
    },
    ChallengeDef {
        name: "30-day distributed key-value store",
        description: "Implement log replication and a toy Raft cluster.",
        total_days: 30,
        level: "hacker",
        category: "Systems",
        skills: &["Go", "Raft"],
    },
    ChallengeDef {
        name: "30-day OS from scratch",
        description: "Bootloader, interrupts and a shell running on QEMU.",
        total_days: 30,
        level: "hacker",
        category: "Systems",
        skills: &["C", "OS Dev"],
    },
    ChallengeDef {
        name: "30-day LLM from scratch",
        description: "Train a tiny GPT on a small corpus and sample text.",
        total_days: 30,
        level: "hacker",
        category: "AI/ML",
        skills: &["PyTorch", "Transformers"],
    },
    ChallengeDef {
        name: "30-day browser engine",
        description: "Parse HTML, build a DOM and render basic boxes.",
        total_days: 30,
        level: "hacker",
        category: "Web",
        skills: &["Rust", "Parsing"],
    },
    ChallengeDef {
        name: "30-day red-team lab",
        description: "Practice on HackTheBox boxes and write a report per day.",
        total_days: 30,
        level: "hacker",
        category: "Security",
        skills: &["Pentesting"],
    },
    ChallengeDef {
        name: "30-day high-performance API",
        description: "Push an API to 100k req/s and document every optimization.",
        total_days: 30,
        level: "hacker",
        category: "Systems",
        skills: &["Rust", "Benchmarking"],
    },
    ChallengeDef {
        name: "30-day competitive programming",
        description: "One Codeforces 1600+ problem per day plus editorial notes.",
        total_days: 30,
        level: "hacker",
        category: "DSA",
        skills: &["C++", "DSA"],
    },
    ChallengeDef {
        name: "30-day framework from scratch",
        description: "Build a mini React-like library with a virtual DOM.",
        total_days: 30,
        level: "hacker",
        category: "Web",
        skills: &["JavaScript"],
    },
    ChallengeDef {
        name: "30-day DevOps homelab",
        description: "Provision infra as code and monitor it with Grafana.",
        total_days: 30,
        level: "hacker",
        category: "DevOps",
        skills: &["Linux", "Terraform"],
    },
    ChallengeDef {
        name: "30-day reverse engineering",
        description: "Crack 30 crackmes and log each technique you used.",
        total_days: 30,
        level: "hacker",
        category: "Security",
        skills: &["Assembly", "Ghidra"],
    },
    ChallengeDef {
        name: "30-day 3D game with shaders",
        description: "Custom renderer, lighting and a playable demo.",
        total_days: 30,
        level: "hacker",
        category: "Game Dev",
        skills: &["GLSL", "C++"],
    },
];

#[derive(Serialize)]
pub struct SprintLogDto {
    pub id: String,
    pub day: i64,
    pub note: String,
    pub project_url: String,
    pub proof_hash: String,
    pub logged_at: String,
}

#[derive(Serialize)]
pub struct SprintDto {
    pub id: String,
    pub challenge_name: String,
    pub day_completed: i64,
    pub total_days: i64,
    pub project_url: String,
    pub is_completed: bool,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub logs: Vec<SprintLogDto>,
}

#[derive(Serialize)]
pub struct ChallengeDto {
    pub name: String,
    pub description: String,
    pub total_days: i64,
    pub level: String,
    pub category: String,
    pub skills: Vec<String>,
    pub resource_url: String,
}

fn resource_url_for(category: &str, name: &str) -> String {
    let q = name.replace(' ', "+");
    match category {
        "Web" => format!("https://www.youtube.com/results?search_query={q}+playlist+full+course"),
        "DSA" => "https://www.youtube.com/results?search_query=striver+a2z+dsa+playlist".to_string(),
        "Data" | "AI/ML" => format!("https://www.youtube.com/results?search_query={q}+tutorial"),
        "DevOps" | "Tools" | "Systems" => "https://roadmap.sh".to_string(),
        "Security" => "https://tryhackme.com".to_string(),
        _ => format!("https://www.youtube.com/results?search_query={q}"),
    }
}

#[derive(Serialize)]
pub struct SprintListResponse {
    pub sprints: Vec<SprintDto>,
    pub challenges: Vec<ChallengeDto>,
}

#[derive(Deserialize, Validate)]
pub struct JoinRequest {
    #[validate(length(min = 1, max = 100, message = "challenge_name is required (max 100 characters)"))]
    pub challenge_name: String,
    pub total_days: Option<i64>,
}

#[derive(Deserialize, Validate)]
pub struct LogDayRequest {
    #[validate(length(min = 1, max = 128, message = "sprint_id is required (max 128 characters)"))]
    pub sprint_id: String,
    #[validate(length(max = 1000, message = "note must be at most 1000 characters"))]
    pub note: Option<String>,
    #[validate(length(max = 500, message = "project_url must be at most 500 characters"))]
    pub project_url: Option<String>,
}

#[derive(Serialize)]
pub struct SprintResponse {
    pub sprint: SprintDto,
}

#[derive(Serialize)]
pub struct LogDayResponse {
    pub sprint: SprintDto,
    pub day_logged: i64,
    pub just_completed: bool,
    pub feedback: String,
    pub proof_hash: String,
}

fn analyze_sprint_note(note: &str, url: &str) -> String {
    let words = note.split_whitespace().count();
    let has_url = !url.trim().is_empty();
    if words >= 20 && has_url {
        "Strong verified log — clear reflection plus a proof link.".to_string()
    } else if words >= 10 && has_url {
        "Solid progress log with proof link. Add one takeaway or blocker next time.".to_string()
    } else if has_url {
        "Proof link recorded! Add a short note on what you built so your portfolio tells a story.".to_string()
    } else if words >= 15 {
        "Good written reflection — attach a GitHub/demo URL for verified completion proof.".to_string()
    } else {
        "Logged! Tip: include what you shipped + a repo/demo URL to earn stronger verification proof.".to_string()
    }
}

fn compute_proof_hash(sprint_id: &str, day: i64, note: &str, url: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    sprint_id.hash(&mut hasher);
    day.hash(&mut hasher);
    note.hash(&mut hasher);
    url.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

async fn load_logs(db: &DbPool, sprint_id: &str) -> Result<Vec<SprintLogDto>, ApiError> {
    let mut rows = db
        .query(
            "SELECT id, day, note, project_url, proof_hash, logged_at FROM sprint_logs WHERE sprint_id = ?1 ORDER BY day DESC, rowid DESC LIMIT 40",
            libsql::params![sprint_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load sprint logs", e))?;

    let mut logs: Vec<SprintLogDto> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read sprint log row", e))?
    {
        logs.push(SprintLogDto {
            id: row.get::<String>(0).unwrap_or_default(),
            day: row.get::<i64>(1).unwrap_or(0),
            note: row.get::<String>(2).unwrap_or_default(),
            project_url: row.get::<String>(3).unwrap_or_default(),
            proof_hash: row.get::<String>(4).unwrap_or_default(),
            logged_at: row.get::<String>(5).unwrap_or_default(),
        });
    }
    Ok(logs)
}

async fn load_sprint(db: &DbPool, sprint_id: &str, user_id: &str) -> Result<Option<SprintDto>, ApiError> {
    let row = {
        let mut rows = db
            .query(
                "SELECT id, challenge_name, day_completed, total_days, project_url, is_completed, completed_at, created_at \
                 FROM sprints WHERE id = ?1 AND user_id = ?2 LIMIT 1",
                libsql::params![sprint_id.to_string(), user_id.to_string()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load sprint", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read sprint row", e))?
        {
            Some(row) => row,
            None => return Ok(None),
        }
    };
    let logs = load_logs(db, sprint_id).await?;
    Ok(Some(SprintDto {
        id: row.get::<String>(0).unwrap_or_default(),
        challenge_name: row.get::<String>(1).unwrap_or_default(),
        day_completed: row.get::<i64>(2).unwrap_or(0),
        total_days: row.get::<i64>(3).unwrap_or(30),
        project_url: row.get::<String>(4).unwrap_or_default(),
        is_completed: row.get::<i64>(5).unwrap_or(0) != 0,
        completed_at: row.get::<String>(6).ok().filter(|s| !s.is_empty()),
        created_at: row.get::<String>(7).unwrap_or_default(),
        logs,
    }))
}

/// GET /sprints — user's sprints + challenge catalog.
pub async fn list(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<SprintListResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let rows = {
        let mut rows = db
            .query(
                "SELECT id, challenge_name, day_completed, total_days, project_url, is_completed, completed_at, created_at \
                 FROM sprints WHERE user_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 20",
                libsql::params![user_id.to_string()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load sprints", e))?;
        let mut out: Vec<SprintRow> = Vec::new();
        while let Some(row) = rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read sprint row", e))?
        {
            out.push((
                row.get::<String>(0).unwrap_or_default(),
                row.get::<String>(1).unwrap_or_default(),
                row.get::<i64>(2).unwrap_or(0),
                row.get::<i64>(3).unwrap_or(30),
                row.get::<String>(4).unwrap_or_default(),
                row.get::<i64>(5).unwrap_or(0) != 0,
                row.get::<String>(6).ok().filter(|s| !s.is_empty()),
                row.get::<String>(7).unwrap_or_default(),
            ));
        }
        out
    };

    let mut sprints: Vec<SprintDto> = Vec::new();
    for (id, challenge_name, day_completed, total_days, project_url, is_completed, completed_at, created_at) in rows {
        let logs = load_logs(&db, &id).await?;
        sprints.push(SprintDto {
            id,
            challenge_name,
            day_completed,
            total_days,
            project_url,
            is_completed,
            completed_at,
            created_at,
            logs,
        });
    }

    let challenges: Vec<ChallengeDto> = CHALLENGES
        .iter()
        .map(|c| ChallengeDto {
            name: c.name.to_string(),
            description: c.description.to_string(),
            total_days: c.total_days,
            level: c.level.to_string(),
            category: c.category.to_string(),
            skills: c.skills.iter().map(|s| s.to_string()).collect(),
            resource_url: resource_url_for(c.category, c.name),
        })
        .collect();

    Ok(Json(SprintListResponse { sprints, challenges }))
}

/// POST /sprint/join — start a new sprint.
pub async fn join(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<JoinRequest>,
) -> Result<Json<SprintResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let challenge_name = req.challenge_name.trim().to_string();
    if challenge_name.is_empty() {
        return Err(ApiError::bad_request("challenge_name is required"));
    }
    let total_days = req.total_days.unwrap_or(30).clamp(7, 120);

    let id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO sprints (id, user_id, challenge_name, day_completed, total_days, project_url, is_completed) VALUES (?1, ?2, ?3, 0, ?4, '', 0)",
        libsql::params![id.clone(), user_id.clone(), challenge_name, total_days],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert sprint", e))?;

    let sprint = load_sprint(&db, &id, &user_id)
        .await?
        .ok_or_else(|| ApiError::internal("failed to reload sprint", "sprint missing after insert"))?;

    Ok(Json(SprintResponse { sprint }))
}

/// POST /sprint/day — log the next day for a sprint.
pub async fn log_day(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<LogDayRequest>,
) -> Result<Json<LogDayResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let sprint_id = req.sprint_id.trim().to_string();
    if sprint_id.is_empty() {
        return Err(ApiError::bad_request("sprint_id is required"));
    }

    let (day_completed, total_days, is_completed, project_url) = {
        let mut rows = db
            .query(
                "SELECT day_completed, total_days, is_completed, project_url FROM sprints WHERE id = ?1 AND user_id = ?2 LIMIT 1",
                libsql::params![sprint_id.clone(), user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load sprint", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read sprint row", e))?
        {
            Some(row) => (
                row.get::<i64>(0).unwrap_or(0),
                row.get::<i64>(1).unwrap_or(30),
                row.get::<i64>(2).unwrap_or(0) != 0,
                row.get::<String>(3).unwrap_or_default(),
            ),
            None => return Err(ApiError::not_found("sprint not found")),
        }
    };

    if is_completed {
        return Err(ApiError::bad_request("sprint already completed"));
    }

    let new_day = day_completed + 1;
    let just_completed = new_day >= total_days;
    let new_url = match req.project_url.as_deref() {
        Some(u) if !u.trim().is_empty() => u.trim().to_string(),
        _ => project_url,
    };
    let note = req.note.unwrap_or_default().trim().to_string();

    db.execute(
        "UPDATE sprints SET day_completed = ?1, project_url = ?2, is_completed = ?3, completed_at = CASE WHEN ?3 = 1 THEN datetime('now') ELSE completed_at END WHERE id = ?4",
        libsql::params![new_day, new_url.clone(), if just_completed { 1i64 } else { 0i64 }, sprint_id.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to update sprint", e))?;

    let log_id = Uuid::new_v4().to_string();
    let proof_hash = compute_proof_hash(&sprint_id, new_day, &note, &new_url);
    let feedback = analyze_sprint_note(&note, &new_url);
    db.execute(
        "INSERT INTO sprint_logs (id, sprint_id, day, note, project_url, proof_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        libsql::params![log_id, sprint_id.clone(), new_day, note, new_url, proof_hash.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert sprint log", e))?;

    let sprint = load_sprint(&db, &sprint_id, &user_id)
        .await?
        .ok_or_else(|| ApiError::internal("failed to reload sprint", "sprint missing after log"))?;

    let xp_amount = if just_completed { 70 } else { 20 };
    let _ = crate::streak::award_xp(&db, &user_id, xp_amount).await;

    Ok(Json(LogDayResponse {
        sprint,
        day_logged: new_day,
        just_completed,
        feedback,
        proof_hash,
    }))
}

#[derive(Deserialize, Validate)]
pub struct SprintChallengeRequest {
    #[validate(length(min = 1, max = 2000, message = "skills are required"))]
    pub skills: String,
    #[validate(range(min = 1, max = 20, message = "count must be 1-20"))]
    pub count: Option<usize>,
}

#[derive(Serialize)]
pub struct SprintChallengeResponse {
    pub challenges: Vec<AiSprintChallenge>,
}

#[derive(Serialize)]
pub struct AiSprintChallenge {
    pub name: String,
    pub description: String,
    pub total_days: i64,
    pub level: String,
    pub category: String,
    pub skills: Vec<String>,
}

/// POST /sprint/ai-challenges — generate AI-powered sprint challenges tailored to user skills.
pub async fn generate_ai_challenges(
    _headers: HeaderMap,
    Json(req): Json<SprintChallengeRequest>,
) -> Result<Json<SprintChallengeResponse>, ApiError> {
    validate_body(&req)?;

    let count = req.count.unwrap_or(5).clamp(1, 20);
    let llm = LLM::from_env();

    if !llm.is_available() {
        return Ok(Json(SprintChallengeResponse {
            challenges: vec![AiSprintChallenge {
                name: "AI unavailable".to_string(),
                description: "Set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI-generated sprint challenges.".to_string(),
                total_days: 0,
                level: "beginner".to_string(),
                category: "General".to_string(),
                skills: vec![],
            }],
        }));
    }

    let prompt = format!(
        "Generate {} personalized coding/build sprint challenges for a student with skills: {}. \
         Each challenge should have: name, description, total_days (7-30), level (beginner/intermediate/experienced/hacker), \
         category (Web/Mobile/Programming/Career/Tools/Data/AI), and skills array. \
         Return ONLY JSON: {{\"challenges\": [{{\"name\": \"...\", \"description\": \"...\", \"total_days\": 7, \"level\": \"...\", \"category\": \"...\", \"skills\": [\"...\", \"...\"]}}]}}",
        count,
        req.skills.trim()
    );

    let Some(Value::Object(obj)) = llm.generate_json(&prompt).await else {
        return Ok(Json(SprintChallengeResponse {
            challenges: vec![],
        }));
    };

    let challenges_arr = obj.get("challenges")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let challenges: Vec<AiSprintChallenge> = challenges_arr
        .into_iter()
        .filter_map(|ch| {
            let name = ch.get("name")?.as_str()?.to_string();
            let description = ch.get("description")?.as_str()?.to_string();
            let total_days = ch.get("total_days")?.as_i64()?.clamp(1, 30);
            let level = ch.get("level")?.as_str()?.to_string();
            let category = ch.get("category")?.as_str()?.to_string();
            let skills: Vec<String> = ch.get("skills")?
                .as_array()?
                .iter()
                .filter_map(|s| s.as_str().map(|s| s.to_string()))
                .collect();
            Some(AiSprintChallenge {
                name,
                description,
                total_days,
                level,
                category,
                skills,
            })
        })
        .collect();

    Ok(Json(SprintChallengeResponse { challenges }))
}
