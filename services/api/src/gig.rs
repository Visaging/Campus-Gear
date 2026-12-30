//! GigStart module endpoints (Phase G).
//!
//! GET  /gigs        -> the user's micro-gig profiles + a starter idea catalog
//! POST /gig/profile -> create a gig profile (skill, packages, pricing)

use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};
use crate::llm::LLM;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

struct IdeaDef {
    title: &'static str,
    category: &'static str,
    price_range: &'static str,
    first_steps: [&'static str; 4],
    platforms: [&'static str; 3],
}

const IDEAS: [IdeaDef; 16] = [
    IdeaDef {
        title: "Resume review",
        category: "Writing",
        price_range: "₹150–300 per review",
        first_steps: [
            "Ask 3 seniors what they'd pay for a sharp review",
            "Make a 1-page checklist of common fixes",
            "Offer 5 free reviews to collect testimonials",
            "Post before/after bullet points on LinkedIn",
        ],
        platforms: ["LinkedIn", "WhatsApp groups", "Department notice board"],
    },
    IdeaDef {
        title: "Assignment tutoring",
        category: "Tutoring",
        price_range: "₹200–500 per hour",
        first_steps: [
            "Pick one subject you scored highest in",
            "Host a free doubt session in your hostel",
            "Collect feedback and set an hourly rate",
            "Book slots through a simple WhatsApp list",
        ],
        platforms: ["Hostel notice board", "Class WhatsApp groups", "Seniors network"],
    },
    IdeaDef {
        title: "Poster & social media design",
        category: "Design",
        price_range: "₹300–800 per set",
        first_steps: [
            "Build 3 sample posters for fictional clubs",
            "Save a Canva template kit you can reuse",
            "DM 5 college clubs with your portfolio",
            "Charge per set of 3 posters + 1 story",
        ],
        platforms: ["Instagram", "College clubs", "Canva"],
    },
    IdeaDef {
        title: "Landing page build",
        category: "Development",
        price_range: "₹1,500–5,000 per page",
        first_steps: [
            "Clone 2 local business sites as demos",
            "Package a fixed price for a 1-page site",
            "Visit 5 shops near campus with a demo",
            "Deliver in 3 days with 1 free revision",
        ],
        platforms: ["Fiverr", "LinkedIn", "Local businesses"],
    },
    IdeaDef {
        title: "PPT / pitch deck design",
        category: "Design",
        price_range: "₹400–1,000 per deck",
        first_steps: [
            "Redesign one messy deck as a sample",
            "Make a 10-slide template pack",
            "Offer decks to startup teams in your college",
            "Charge extra for same-day delivery",
        ],
        platforms: ["Startup clubs", "LinkedIn", "E-Cell groups"],
    },
    IdeaDef {
        title: "Reels & short video editing",
        category: "Video",
        price_range: "₹300–700 per reel",
        first_steps: [
            "Edit 3 sample reels from free stock clips",
            "Learn one hook style and one caption style",
            "Offer a bundle of 4 reels per month",
            "Ask campus fest teams for the first order",
        ],
        platforms: ["Instagram", "Fest committees", "YouTube creators"],
    },
    IdeaDef {
        title: "Excel / data cleanup",
        category: "Data",
        price_range: "₹500–1,500 per sheet",
        first_steps: [
            "Practice on a messy public dataset",
            "List what you fix: duplicates, formats, formulas",
            "Ask local shops about their stock sheets",
            "Charge per sheet with a 24-hour turnaround",
        ],
        platforms: ["Local businesses", "LinkedIn", "Family network"],
    },
    IdeaDef {
        title: "Campus event photography",
        category: "Photography",
        price_range: "₹1,000–3,000 per event",
        first_steps: [
            "Shoot one club event for free",
            "Edit 20 highlights and post them",
            "Quote per event with edited photos included",
            "Book 2 events through fest committees",
        ],
        platforms: ["Fest committees", "Instagram", "College clubs"],
    },
    IdeaDef {
        title: "Python automation scripts",
        category: "Development",
        price_range: "₹800–2,500 per script",
        first_steps: [
            "Build 2 mini scripts (PDF merger, bulk renamer)",
            "Record a 30-second screen demo for each",
            "Pitch time-saving scripts to labs or small offices",
            "Deliver script + 1-page setup guide",
        ],
        platforms: ["GitHub", "LinkedIn", "Fiverr"],
    },
    IdeaDef {
        title: "LinkedIn profile rewrite",
        category: "Writing",
        price_range: "₹300–700 per profile",
        first_steps: [
            "Rewrite 2 friends' headlines and About sections",
            "Collect placement/internship response feedback",
            "Create a simple Google Form intake",
            "Sell placement-season refresh bundles",
        ],
        platforms: ["LinkedIn", "Placement groups", "Seniors network"],
    },
    IdeaDef {
        title: "UI wireframe & Figma kit",
        category: "Design",
        price_range: "₹1,000–3,500 per app",
        first_steps: [
            "Redesign 3 screens of a popular campus app",
            "Publish a clean Figma component library",
            "Offer hackathon teams rapid prototypes",
            "Package mobile + web wireframe tiers",
        ],
        platforms: ["Figma Community", "Hackathon Discord", "LinkedIn"],
    },
    IdeaDef {
        title: "Notes & cheat-sheet packs",
        category: "Tutoring",
        price_range: "₹99–299 per pack",
        first_steps: [
            "Turn your best MST notes into crisp PDFs",
            "Add solved PYQ examples and formulas",
            "Share a free 1-unit preview in class groups",
            "Collect UPI payments via a clean Notion/Gumroad link",
        ],
        platforms: ["Class WhatsApp groups", "Notion", "Gumroad"],
    },
    IdeaDef {
        title: "Podcast & lecture captions",
        category: "Video",
        price_range: "₹250–600 per video",
        first_steps: [
            "Practice kinetic subtitles in CapCut or Premiere",
            "Pick 2 student YouTubers and send a free 30s sample",
            "Sell 5-video monthly caption retainers",
            "Promise 24-hour delivery",
        ],
        platforms: ["YouTube creators", "Instagram", "Internshala"],
    },
    IdeaDef {
        title: "Notion workspace setup",
        category: "Data",
        price_range: "₹400–1,200 per setup",
        first_steps: [
            "Build one student tracker + one club CRM template",
            "Showcase screenshots on X and LinkedIn",
            "Customize dashboards for student societies",
            "Add a 20-minute onboarding call",
        ],
        platforms: ["College clubs", "LinkedIn", "Gumroad"],
    },
    IdeaDef {
        title: "Technical blog ghostwriting",
        category: "Writing",
        price_range: "₹600–1,500 per article",
        first_steps: [
            "Publish 3 crisp tutorials on Hashnode or Dev.to",
            "Show code snippets and clear diagrams",
            "Cold-DM dev-tool startups hiring student writers",
            "Charge per 1,000-word draft",
        ],
        platforms: ["Hashnode", "Dev.to", "LinkedIn"],
    },
    IdeaDef {
        title: "SQL / Power BI dashboard",
        category: "Data",
        price_range: "₹1,200–4,000 per dashboard",
        first_steps: [
            "Build 2 sample sales/attendance dashboards",
            "Export clean PDF and screenshot previews",
            "Pitch local gyms, cafes, or college clubs",
            "Include 1 walkthrough video + CSV import guide",
        ],
        platforms: ["LinkedIn", "Local businesses", "Upwork"],
    },
];

#[derive(Serialize)]
pub struct GigProfileDto {
    pub id: String,
    pub skill: String,
    pub packages: Vec<String>,
    pub pricing: String,
    pub is_bookmarked: bool,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct GigIdeaDto {
    pub title: String,
    pub category: String,
    pub price_range: String,
    pub first_steps: Vec<String>,
    pub platforms: Vec<String>,
}

#[derive(Serialize)]
pub struct GigListResponse {
    pub profiles: Vec<GigProfileDto>,
    pub ideas: Vec<GigIdeaDto>,
}

#[derive(Deserialize, Validate)]
pub struct CreateProfileRequest {
    #[validate(length(min = 1, max = 120, message = "skill is required (max 120 characters)"))]
    pub skill: String,
    #[validate(length(max = 20, message = "packages must have at most 20 entries"))]
    pub packages: Option<Vec<String>>,
    #[validate(length(max = 200, message = "pricing must be at most 200 characters"))]
    pub pricing: Option<String>,
}

#[derive(Serialize)]
pub struct GigProfileResponse {
    pub profile: GigProfileDto,
}

#[derive(Deserialize, Default)]
pub struct GigQuery {
    pub category: Option<String>,
    pub q: Option<String>,
    pub shuffle: Option<bool>,
}

#[derive(Deserialize)]
pub struct EstimateRequest {
    pub hours: f64,
    pub level: Option<String>,
    pub rush: Option<bool>,
}

#[derive(Serialize)]
pub struct EstimateResponse {
    pub low_inr: i64,
    pub mid_inr: i64,
    pub high_inr: i64,
    pub note: String,
}

/// POST /gig/estimate — quick campus freelance rate estimator.
pub async fn estimate(Json(req): Json<EstimateRequest>) -> Json<EstimateResponse> {
    let hours = req.hours.clamp(0.5, 200.0);
    let base = match req.level.as_deref().unwrap_or("beginner").to_lowercase().as_str() {
        "advanced" | "senior" => 650.0,
        "intermediate" | "mid" => 400.0,
        _ => 220.0,
    };
    let rush_mult = if req.rush.unwrap_or(false) { 1.35 } else { 1.0 };
    let mid = (hours * base * rush_mult).round() as i64;
    let low = (mid as f64 * 0.8).round() as i64;
    let high = (mid as f64 * 1.3).round() as i64;
    Json(EstimateResponse {
        low_inr: low,
        mid_inr: mid,
        high_inr: high,
        note: if req.rush.unwrap_or(false) {
            "Includes +35% rush delivery premium.".to_string()
        } else {
            "Standard student-market estimate for campus/remote clients.".to_string()
        },
    })
}

/// GET /gigs — user's gig profiles + filterable/shuffleable idea catalog.
pub async fn list(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<GigQuery>,
) -> Result<Json<GigListResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT id, skill, packages, pricing, is_bookmarked, created_at FROM gig_profiles WHERE user_id = ?1 ORDER BY is_bookmarked DESC, created_at DESC, rowid DESC LIMIT 30",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load gig profiles", e))?;

    let mut profiles: Vec<GigProfileDto> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read gig profile row", e))?
    {
        let raw: String = row.get::<String>(2).unwrap_or_default();
        let packages: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
        profiles.push(GigProfileDto {
            id: row.get::<String>(0).unwrap_or_default(),
            skill: row.get::<String>(1).unwrap_or_default(),
            packages,
            pricing: row.get::<String>(3).unwrap_or_default(),
            is_bookmarked: row.get::<i64>(4).unwrap_or(0) != 0,
            created_at: row.get::<String>(5).unwrap_or_default(),
        });
    }

    let cat_filter = query
        .category
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty() && s != "all");
    let text_filter = query
        .q
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let mut ideas: Vec<GigIdeaDto> = IDEAS
        .iter()
        .filter(|i| {
            if let Some(ref c) = cat_filter {
                if !i.category.eq_ignore_ascii_case(c) {
                    return false;
                }
            }
            if let Some(ref q) = text_filter {
                let hay = format!("{} {} {}", i.title, i.category, i.platforms.join(" ")).to_lowercase();
                if !hay.contains(q) {
                    return false;
                }
            }
            true
        })
        .map(|i| GigIdeaDto {
            title: i.title.to_string(),
            category: i.category.to_string(),
            price_range: i.price_range.to_string(),
            first_steps: i.first_steps.iter().map(|s| s.to_string()).collect(),
            platforms: i.platforms.iter().map(|s| s.to_string()).collect(),
        })
        .collect();

    if query.shuffle.unwrap_or(false) && ideas.len() > 1 {
        let seed = chrono::Utc::now().timestamp_subsec_nanos() as usize;
        let rot = seed % ideas.len();
        ideas.rotate_left(rot);
    }

    Ok(Json(GigListResponse { profiles, ideas }))
}

/// POST /gig/profile — create a micro-gig profile.
pub async fn create_profile(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<CreateProfileRequest>,
) -> Result<Json<GigProfileResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let skill = req.skill.trim().to_string();
    if skill.is_empty() {
        return Err(ApiError::bad_request("skill is required"));
    }

    let packages: Vec<String> = req
        .packages
        .unwrap_or_default()
        .iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .take(10)
        .collect();
    let pricing = req.pricing.unwrap_or_default().trim().to_string();

    let id = Uuid::new_v4().to_string();
    let packages_json = serde_json::to_string(&packages)
        .map_err(|e| ApiError::internal("failed to serialise packages", e))?;

    db.execute(
        "INSERT INTO gig_profiles (id, user_id, skill, packages, pricing) VALUES (?1, ?2, ?3, ?4, ?5)",
        libsql::params![id.clone(), user_id, skill.clone(), packages_json, pricing.clone()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert gig profile", e))?;

    // Reload so created_at matches the DB clock.
    let created_at: String = {
        let mut rows = db
            .query(
                "SELECT created_at FROM gig_profiles WHERE id = ?1 LIMIT 1",
                libsql::params![id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to reload gig profile", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read gig profile row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => String::new(),
        }
    };

    Ok(Json(GigProfileResponse {
        profile: GigProfileDto {
            id,
            skill,
            packages,
            pricing,
            is_bookmarked: false,
            created_at,
        },
    }))
}

#[derive(Deserialize)]
pub struct BookmarkRequest {
    pub profile_id: String,
}

#[derive(Serialize)]
pub struct BookmarkResponse {
    pub profile_id: String,
    pub is_bookmarked: bool,
}

#[derive(Deserialize, Validate)]
pub struct GigIdeasRequest {
    #[validate(length(min = 1, max = 200, message = "skills are required"))]
    pub skills: String,
    #[validate(range(min = 1, max = 10, message = "count must be 1-10"))]
    pub count: Option<usize>,
}

#[derive(Serialize)]
pub struct GigIdeasResponse {
    pub ideas: Vec<GigIdeaDto>,
}

/// POST /gig/ideas/generate — generate personalized gig ideas from user skills using AI.
pub async fn generate_gig_ideas(
    _headers: HeaderMap,
    Json(req): Json<GigIdeasRequest>,
) -> Result<Json<GigIdeasResponse>, ApiError> {
    validate_body(&req)?;

    let count = req.count.unwrap_or(5).clamp(1, 10);
    let llm = LLM::from_env();

    if !llm.is_available() {
        return Ok(Json(GigIdeasResponse { ideas: Vec::new() }));
    }

    let prompt = format!(
        "Generate {} micro-gig ideas for a college student with these skills: \"{}\". \
         Return ONLY a JSON array of objects with keys: \
         \"title\" (short, max 40 chars), \
         \"category\" (one of: Writing, Tutoring, Design, Development, Data, Video, Photography), \
         \"price_range\" (student-market INR range like \"₹150–300 per review\"), \
         \"first_steps\" (array of 4 short actionable steps), \
         \"platforms\" (array of 3 platforms where to find clients). \
         Keep ideas practical, campus-friendly, and quick to start.",
        count, req.skills.trim()
    );

    let Some(arr) = llm.generate_json_array(&prompt).await else {
        return Ok(Json(GigIdeasResponse { ideas: Vec::new() }));
    };

    let mut ideas = Vec::new();
    for v in arr.into_iter().take(count) {
        ideas.push(GigIdeaDto {
            title: v.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled Idea").to_string(),
            category: v.get("category").and_then(|v| v.as_str()).unwrap_or("Development").to_string(),
            price_range: v.get("price_range").and_then(|v| v.as_str()).unwrap_or("₹500–1500").to_string(),
            first_steps: v.get("first_steps")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default(),
            platforms: v.get("platforms")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default(),
        });
    }

    Ok(Json(GigIdeasResponse { ideas }))
}

/// POST /gig/bookmark — toggle bookmark flag on a user's gig profile.
pub async fn toggle_bookmark(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<BookmarkRequest>,
) -> Result<Json<BookmarkResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    let profile_id = req.profile_id.trim().to_string();
    if profile_id.is_empty() {
        return Err(ApiError::bad_request("profile_id is required"));
    }

    let current: i64 = {
        let mut rows = db
            .query(
                "SELECT is_bookmarked FROM gig_profiles WHERE id = ?1 AND user_id = ?2 LIMIT 1",
                libsql::params![profile_id.clone(), user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load gig profile", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read gig profile", e))?
        {
            Some(row) => row.get::<i64>(0).unwrap_or(0),
            None => return Err(ApiError::not_found("gig profile not found")),
        }
    };
    let next = if current != 0 { 0i64 } else { 1i64 };
    db.execute(
        "UPDATE gig_profiles SET is_bookmarked = ?1 WHERE id = ?2 AND user_id = ?3",
        libsql::params![next, profile_id.clone(), user_id],
    )
    .await
    .map_err(|e| ApiError::internal("failed to toggle bookmark", e))?;

    Ok(Json(BookmarkResponse {
        profile_id,
        is_bookmarked: next != 0,
    }))
}
