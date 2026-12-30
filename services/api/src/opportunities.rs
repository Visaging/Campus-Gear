//! Opportunity Radar module endpoints (Phase G).
//!
//! GET  /opportunities       -> curated opportunity catalog with profile-based
//!                              match scores (upserts `opp_matches`)
//! POST /opportunities/apply -> star/save an opportunity for the user

use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};
use chrono::{NaiveDate, Utc};
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use uuid::Uuid;
use validator::Validate;

use crate::llm::LLM;
use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

struct OppDef {
    id: &'static str,
    title: &'static str,
    description: &'static str,
    opportunity_type: &'static str,
    source_url: &'static str,
    deadline: &'static str,
    min_cgpa: f64,
    eligible_branches: &'static str,
    eligible_years: &'static str,
}

const CATALOG: [OppDef; 24] = [
    OppDef {
        id: "opp-sih-2027",
        title: "Smart India Hackathon 2027",
        description: "National-level hackathon by the Ministry of Education — build real problem statements with your team.",
        opportunity_type: "hackathon",
        source_url: "https://sih.gov.in",
        deadline: "2027-03-15",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-gsoc-2027",
        title: "Google Summer of Code 2027",
        description: "Paid open-source fellowship — contribute to a real project with a mentor over the summer.",
        opportunity_type: "fellowship",
        source_url: "https://summerofcode.withgoogle.com",
        deadline: "2027-04-02",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-internshala-web",
        title: "Web Development Internship (Work from Home)",
        description: "Remote internship on Internshala — React/Node projects with a stipend.",
        opportunity_type: "internship",
        source_url: "https://internshala.com",
        deadline: "2027-01-31",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3,4",
    },
    OppDef {
        id: "opp-flipkart-grid",
        title: "Flipkart GRiD 7.0",
        description: "Flagship engineering challenge from Flipkart — software track with internship/PPO rewards.",
        opportunity_type: "hackathon",
        source_url: "https://www.flipkartcareers.com",
        deadline: "2027-02-10",
        min_cgpa: 6.5,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3,4",
    },
    OppDef {
        id: "opp-reliance-scholarship",
        title: "Reliance Foundation Undergraduate Scholarship",
        description: "Merit-cum-means scholarship up to Rs 2 lakh for first-year undergraduates.",
        opportunity_type: "scholarship",
        source_url: "https://www.scholarships.reliancefoundation.org",
        deadline: "2027-02-28",
        min_cgpa: 8.0,
        eligible_branches: "ALL",
        eligible_years: "1",
    },
    OppDef {
        id: "opp-nsp",
        title: "National Scholarship Portal (NSP)",
        description: "Government of India scholarships — one portal for central and state schemes.",
        opportunity_type: "scholarship",
        source_url: "https://scholarships.gov.in",
        deadline: "2027-01-15",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-mlsa",
        title: "Microsoft Learn Student Ambassadors",
        description: "Campus ambassador program — host tech events, get Azure credits and certifications.",
        opportunity_type: "fellowship",
        source_url: "https://mvp.microsoft.com/studentambassadors",
        deadline: "2027-06-30",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-hackerearth",
        title: "HackerEarth Hiring Challenge",
        description: "Online coding challenges with direct interview calls from hiring companies.",
        opportunity_type: "internship",
        source_url: "https://www.hackerearth.com/challenges/",
        deadline: "2027-01-20",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT",
        eligible_years: "3,4",
    },
    // --- Phase P expansion: 16 more curated opportunities -------------------
    OppDef {
        id: "opp-google-step-2027",
        title: "Google STEP Internship 2027",
        description: "Student Training in Engineering Program — a 10-12 week paid internship for early-year CS students with mentorship.",
        opportunity_type: "internship",
        source_url: "https://www.google.com/about/careers/applications/students/",
        deadline: "2027-01-25",
        min_cgpa: 7.5,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3",
    },
    OppDef {
        id: "opp-microsoft-intern-2027",
        title: "Microsoft SWE Internship (India)",
        description: "Summer software engineering internship across Azure, Office and AI teams — strong DSA + one project expected.",
        opportunity_type: "internship",
        source_url: "https://careers.microsoft.com/v2/global/en/students",
        deadline: "2027-02-20",
        min_cgpa: 7.0,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "3,4",
    },
    OppDef {
        id: "opp-uber-hacktag-2027",
        title: "Uber HackTag 2027",
        description: "Team hackathon from Uber India — build on real mobility problem statements and interview for internships.",
        opportunity_type: "hackathon",
        source_url: "https://www.uber.com/us/en/careers/teams/university/",
        deadline: "2027-02-15",
        min_cgpa: 6.0,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3,4",
    },
    OppDef {
        id: "opp-adobe-scholarship-2027",
        title: "Adobe Women-in-Tech Scholarship",
        description: "Global scholarship for women students in computing — covers tuition plus a summer mentorship with Adobe engineers.",
        opportunity_type: "scholarship",
        source_url: "https://research.adobe.com/scholarship/",
        deadline: "2027-03-01",
        min_cgpa: 7.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-gfg-hiring-2027",
        title: "GeeksforGeeks Hiring Challenge",
        description: "Monthly coding hiring challenge — top rankers get referred to partner product companies.",
        opportunity_type: "internship",
        source_url: "https://www.geeksforgeeks.org/",
        deadline: "2027-01-18",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT",
        eligible_years: "3,4",
    },
    OppDef {
        id: "opp-hackwithinfy-2027",
        title: "Infosys HackWithInfy 2027",
        description: "National coding contest for pre-final year students — winners get PPOs and Power Programmer roles at Infosys.",
        opportunity_type: "hackathon",
        source_url: "https://www.infosys.com/careers/hackwithinfy.html",
        deadline: "2027-03-31",
        min_cgpa: 6.0,
        eligible_branches: "CSE,IT,ECE,EEE",
        eligible_years: "3,4",
    },
    OppDef {
        id: "opp-tcs-codevita-2027",
        title: "TCS CodeVita Season 11",
        description: "World's largest coding contest — solve algorithmic problems over multiple rounds for a TCS Digital offer.",
        opportunity_type: "hackathon",
        source_url: "https://www.tcscodevita.com",
        deadline: "2027-02-05",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-ethindia-2027",
        title: "ETHIndia 2027 Hackathon",
        description: "Asia's largest Ethereum hackathon — 36 hours of building on-chain apps with bounties from top protocols.",
        opportunity_type: "hackathon",
        source_url: "https://ethindia.co",
        deadline: "2027-04-15",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3,4",
    },
    OppDef {
        id: "opp-gssoc-2027",
        title: "GirlScript Summer of Code 2027",
        description: "Open-source program where contributors earn certificates, swag and mentorship by shipping real PRs.",
        opportunity_type: "open-source",
        source_url: "https://gssoc.girlscript.tech",
        deadline: "2027-03-20",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-datathon-2027",
        title: "IIT Madras Datathon 2027",
        description: "Data science competition on real campus and industry datasets — teams present to faculty and recruiters.",
        opportunity_type: "competition",
        source_url: "https://www.iitm.ac.in",
        deadline: "2027-02-25",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3,4",
    },
    OppDef {
        id: "opp-icpc-2027",
        title: "ICPC Asia Regionals 2027",
        description: "The world's most prestigious competitive programming contest — 3-person teams, 5-hour regional rounds.",
        opportunity_type: "competition",
        source_url: "https://icpc.global",
        deadline: "2027-09-15",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-google-cloud-studyjam-2027",
        title: "Google Cloud Study Jam 2027",
        description: "Hands-on cloud labs with free credits and a completion badge — perfect first cloud credential.",
        opportunity_type: "fellowship",
        source_url: "https://cloud.google.com/edu",
        deadline: "2027-01-31",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-aws-educate-2027",
        title: "AWS Educate Cloud Challenge",
        description: "Self-paced cloud learning with badges and a verified AWS Educate certificate on completion.",
        opportunity_type: "fellowship",
        source_url: "https://aws.amazon.com/education/awseducate/",
        deadline: "2027-02-28",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
    OppDef {
        id: "opp-swiggy-hack-2027",
        title: "Swiggy Tech Hackathon 2027",
        description: "Product-engineering hackathon on logistics and food-tech — winning teams fast-track to internships.",
        opportunity_type: "hackathon",
        source_url: "https://careers.swiggy.com",
        deadline: "2027-03-10",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3,4",
    },
    OppDef {
        id: "opp-walmart-codehers-2027",
        title: "Walmart CodeHers 2027",
        description: "Hiring challenge for women engineering students — coding round, tech interview and a summer internship offer.",
        opportunity_type: "internship",
        source_url: "https://careers.walmart.com",
        deadline: "2027-01-28",
        min_cgpa: 0.0,
        eligible_branches: "CSE,IT,ECE",
        eligible_years: "2,3",
    },
    OppDef {
        id: "opp-nasa-spaceapps-2027",
        title: "NASA Space Apps Challenge 2027",
        description: "Global 48-hour hackathon using NASA open data — open to every branch and skill level.",
        opportunity_type: "hackathon",
        source_url: "https://www.spaceappschallenge.org",
        deadline: "2027-10-02",
        min_cgpa: 0.0,
        eligible_branches: "ALL",
        eligible_years: "1,2,3,4",
    },
];

struct UserProfile {
    branch: String,
    year: i64,
    semester: i64,
    cgpa: f64,
}

struct OppRow {
    id: String,
    title: String,
    description: String,
    opportunity_type: String,
    source_url: String,
    deadline: String,
    min_cgpa: f64,
    eligible_branches: String,
    eligible_years: String,
}

#[derive(Serialize)]
pub struct ProfileDto {
    pub branch: String,
    pub semester: i64,
    pub year: i64,
    pub cgpa: f64,
}

#[derive(Serialize)]
pub struct OppDto {
    pub id: String,
    pub title: String,
    pub description: String,
    pub opportunity_type: String,
    pub source_url: String,
    pub deadline: String,
    pub min_cgpa: f64,
    pub eligible_branches: String,
    pub eligible_years: String,
    pub match_score: f64,
    pub eligible: bool,
    pub saved: bool,
    pub days_left: Option<i64>,
}

#[derive(Serialize)]
pub struct ListResponse {
    pub profile: ProfileDto,
    pub opportunities: Vec<OppDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_refreshed: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_sources_ok: Option<Vec<String>>,
}

#[derive(Deserialize, Validate)]
pub struct ApplyRequest {
    #[validate(length(min = 1, max = 128, message = "opportunity_id is required (max 128 characters)"))]
    pub opportunity_id: String,
    /// `true` (default) saves the opportunity to the user's list; `false` removes it.
    #[serde(default)]
    pub saved: Option<bool>,
}

#[derive(Serialize)]
pub struct ApplyResponse {
    pub saved: bool,
    pub opportunity_id: String,
    pub title: String,
}

/// Seed the catalog. New rows are inserted and existing rows are refreshed
/// from the catalog (so edits to titles/deadlines take effect on restart).
async fn ensure_seeded(db: &DbPool) -> Result<(), ApiError> {
    for o in CATALOG.iter() {
        db.execute(
            "INSERT INTO opportunities (id, title, description, opportunity_type, source_url, deadline, min_cgpa, eligible_branches, eligible_years) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
             ON CONFLICT(id) DO UPDATE SET \
               title = excluded.title, \
               description = excluded.description, \
               opportunity_type = excluded.opportunity_type, \
               source_url = excluded.source_url, \
               deadline = excluded.deadline, \
               min_cgpa = excluded.min_cgpa, \
               eligible_branches = excluded.eligible_branches, \
               eligible_years = excluded.eligible_years",
            libsql::params![
                o.id.to_string(),
                o.title.to_string(),
                o.description.to_string(),
                o.opportunity_type.to_string(),
                o.source_url.to_string(),
                o.deadline.to_string(),
                o.min_cgpa,
                o.eligible_branches.to_string(),
                o.eligible_years.to_string()
            ],
        )
        .await
        .map_err(|e| ApiError::internal("failed to seed opportunities", e))?;
    }
    Ok(())
}

async fn load_profile(db: &DbPool, user_id: &str) -> Result<UserProfile, ApiError> {
    let mut rows = db
        .query(
            "SELECT branch, year, semester, cgpa FROM users WHERE id = ?1 LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load user profile", e))?;
    let row = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read user profile", e))?;
    match row {
        Some(row) => Ok(UserProfile {
            branch: row.get::<String>(0).unwrap_or_default(),
            year: row.get::<i64>(1).unwrap_or(0),
            semester: row.get::<i64>(2).unwrap_or(0),
            cgpa: row.get::<f64>(3).unwrap_or(0.0),
        }),
        None => Ok(UserProfile { branch: String::new(), year: 0, semester: 0, cgpa: 0.0 }),
    }
}

async fn load_opportunities(db: &DbPool) -> Result<Vec<OppRow>, ApiError> {
    let mut rows = db
        .query(
            "SELECT id, title, description, opportunity_type, source_url, deadline, min_cgpa, eligible_branches, eligible_years FROM opportunities ORDER BY created_at ASC, rowid ASC",
            libsql::params![],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load opportunities", e))?;

    let mut out: Vec<OppRow> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read opportunity row", e))?
    {
        out.push(OppRow {
            id: row.get::<String>(0).unwrap_or_default(),
            title: row.get::<String>(1).unwrap_or_default(),
            description: row.get::<String>(2).unwrap_or_default(),
            opportunity_type: row.get::<String>(3).unwrap_or_default(),
            source_url: row.get::<String>(4).unwrap_or_default(),
            deadline: row.get::<String>(5).unwrap_or_default(),
            min_cgpa: row.get::<f64>(6).unwrap_or(0.0),
            eligible_branches: row.get::<String>(7).unwrap_or_default(),
            eligible_years: row.get::<String>(8).unwrap_or_default(),
        });
    }
    Ok(out)
}

/// Existing match rows for a user: opportunity_id -> (match row id, notified).
async fn load_matches(db: &DbPool, user_id: &str) -> Result<HashMap<String, (String, bool)>, ApiError> {
    let mut rows = db
        .query(
            "SELECT id, opportunity_id, is_notified FROM opp_matches WHERE user_id = ?1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load opportunity matches", e))?;
    let mut map: HashMap<String, (String, bool)> = HashMap::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read match row", e))?
    {
        let opp_id: String = row.get::<String>(1).unwrap_or_default();
        let id: String = row.get::<String>(0).unwrap_or_default();
        let notified: i64 = row.get::<i64>(2).unwrap_or(0);
        map.insert(opp_id, (id, notified != 0));
    }
    Ok(map)
}

/// Match score 0-100 + eligibility from the user's profile.
fn score_opportunity(
    profile: &UserProfile,
    branches: &str,
    years: &str,
    min_cgpa: f64,
    days_left: Option<i64>,
) -> (f64, bool) {
    let mut score = 30.0f64;
    let mut eligible = true;

    // Branch fit (+20; +10 when the profile doesn't say).
    if branches.eq_ignore_ascii_case("ALL") {
        score += 20.0;
    } else if profile.branch.trim().is_empty() {
        score += 10.0;
    } else {
        let b = profile.branch.trim().to_lowercase();
        let hit = branches.split(',').any(|part| {
            let p = part.trim().to_lowercase();
            !p.is_empty() && (b.contains(&p) || p.contains(&b))
        });
        if hit {
            score += 20.0;
        } else {
            eligible = false;
        }
    }

    // Year fit (+20; +10 when the profile doesn't say).
    if profile.year <= 0 {
        score += 10.0;
    } else {
        let year_str = profile.year.to_string();
        if years.split(',').any(|part| part.trim() == year_str) {
            score += 20.0;
        } else {
            eligible = false;
        }
    }

    // CGPA requirement (+15 when met / not required; +10 when CGPA is unknown).
    if min_cgpa <= 0.0 {
        score += 15.0;
    } else if profile.cgpa <= 0.0 {
        score += 10.0;
    } else if profile.cgpa + 1e-9 >= min_cgpa {
        score += 15.0;
    } else {
        eligible = false;
    }

    // Deadline urgency. An unknown deadline is neither urgent nor disqualifying.
    match days_left {
        Some(d) if d < 0 => eligible = false,
        Some(d) if d <= 30 => score += 15.0,
        Some(_) => score += 5.0,
        None => {}
    }

    (score.clamp(0.0, 100.0).round(), eligible)
}

fn days_until(deadline: &str, today: NaiveDate) -> Option<i64> {
    NaiveDate::parse_from_str(deadline.trim(), "%Y-%m-%d")
        .ok()
        .map(|d| (d - today).num_days())
}

#[derive(Deserialize, Default)]
pub struct ListQuery {
    #[serde(rename = "type")]
    pub opp_type: Option<String>,
    pub refresh: Option<bool>,
}

/// Infer branch code from the user's CUIMS program code if profile branch is empty.
async fn infer_branch_from_portal(db: &DbPool, user_id: &str) -> String {
    let Ok(mut rows) = db
        .query(
            "SELECT ps.payload FROM portal_snapshots ps \
             JOIN portal_accounts pa ON ps.portal_account_id = pa.id \
             WHERE pa.user_id = ?1 \
             ORDER BY ps.captured_at DESC, ps.rowid DESC LIMIT 3",
            libsql::params![user_id.to_string()],
        )
        .await
    else {
        return String::new();
    };
    while let Ok(Some(row)) = rows.next().await {
    let raw = row.get::<String>(0).unwrap_or_default();
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(b) = val.get("branch").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                return b.to_string();
            }
            if let Some(p) = val.get("program").and_then(|v| v.as_str()) {
                let pu = p.to_uppercase();
                if pu.contains("CSE") || pu.contains("BCS") || pu.contains("COMPUTER") {
                    return "CSE".to_string();
                }
                if pu.contains("ECE") || pu.contains("BEC") || pu.contains("ELECTRONICS") {
                    return "ECE".to_string();
                }
                if pu.contains("BCA") || pu.contains("MCA") || pu.contains("IT") {
                    return "IT".to_string();
                }
                if pu.contains("MECH") || pu.contains("BME") {
                    return "ME".to_string();
                }
            }
        }
        let upper = raw.to_uppercase();
        if upper.contains("BE-CSE") || upper.contains("BCS") || upper.contains("CSE") {
            return "CSE".to_string();
        }
        if upper.contains("ECE") || upper.contains("BEC") {
            return "ECE".to_string();
        }
        if upper.contains("BCA") || upper.contains("MCA") || upper.contains("IT") {
            return "IT".to_string();
        }
        if upper.contains("BME") || upper.contains("MECH") {
            return "ME".to_string();
        }
    }
    String::new()
}

const ALLOWED_SCRAPE_HOSTS: [&str; 3] = ["internshala.com", "devpost.com", "unstop.com"];

fn is_safe_live_url(raw_url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw_url) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let h = host.to_ascii_lowercase();
    if h.parse::<IpAddr>().is_ok() || h.starts_with('[') {
        return false;
    }
    ALLOWED_SCRAPE_HOSTS
        .iter()
        .any(|allowed| h == *allowed || h.ends_with(&format!(".{allowed}")))
}

fn stable_live_id(source: &str, key: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut h);
    key.hash(&mut h);
    format!("live-{source}-{:016x}", h.finish())
}

fn parse_internshala_html(html: &str) -> Vec<OppRow> {
    let doc = Html::parse_document(html);
    let Ok(card_sel) = Selector::parse("div.individual_internship, div.internship_meta") else {
        return Vec::new();
    };
    let Ok(title_sel) = Selector::parse("h3.heading_6 a, a.job-title-href, h3 a, h4 a") else {
        return Vec::new();
    };
    let Ok(company_sel) = Selector::parse(".company-name, .company_name, .link_display_like_text") else {
        return Vec::new();
    };
    let Ok(stipend_sel) = Selector::parse(".stipend, .stipend_container .item_body") else {
        return Vec::new();
    };
    let default_deadline = (Utc::now().date_naive() + chrono::Duration::days(30))
        .format("%Y-%m-%d")
        .to_string();

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for card in doc.select(&card_sel).take(12) {
        let Some(title_el) = card.select(&title_sel).next() else {
            continue;
        };
        let title = title_el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
        if title.len() < 3 {
            continue;
        }
        let href = title_el.value().attr("href").unwrap_or("").trim();
        let source_url = if href.starts_with("https://") {
            href.split(['?', '#']).next().unwrap_or(href).to_string()
        } else if href.starts_with('/') {
            format!("https://internshala.com{}", href.split(['?', '#']).next().unwrap_or(href))
        } else {
            "https://internshala.com/internships/computer-science-internship".to_string()
        };
        if !is_safe_live_url(&source_url) || !seen.insert(source_url.clone()) {
            continue;
        }
        let company = card
            .select(&company_sel)
            .next()
            .map(|e| e.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        let stipend = card
            .select(&stipend_sel)
            .next()
            .map(|e| e.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        let mut desc_parts = Vec::new();
        if !company.is_empty() {
            desc_parts.push(format!("Company: {company}"));
        }
        if !stipend.is_empty() {
            desc_parts.push(format!("Stipend: {stipend}"));
        }
        desc_parts.push("Live listing from Internshala".to_string());
        out.push(OppRow {
            id: stable_live_id("internshala", &source_url),
            title: title.chars().take(160).collect(),
            description: desc_parts.join(" · ").chars().take(360).collect(),
            opportunity_type: "internship".to_string(),
            source_url,
            deadline: default_deadline.clone(),
            min_cgpa: 0.0,
            eligible_branches: "CSE,IT,ECE".to_string(),
            eligible_years: "1,2,3,4".to_string(),
        });
    }
    out
}

fn parse_devpost_json(body: &str) -> Vec<OppRow> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let Some(arr) = val.get("hackathons").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let default_deadline = (Utc::now().date_naive() + chrono::Duration::days(45))
        .format("%Y-%m-%d")
        .to_string();
    let mut out = Vec::new();
    for item in arr.iter().take(10) {
        let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
        let url = item.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
        if title.is_empty() || !is_safe_live_url(url) {
            continue;
        }
        let org = item.get("organization_name").and_then(|v| v.as_str()).unwrap_or("Devpost").trim();
        let prize = item.get("prize_amount").and_then(|v| v.as_str()).unwrap_or("").trim();
        let mut desc = format!("Hosted by {org} on Devpost");
        if !prize.is_empty() {
            desc.push_str(&format!(" · Prizes: {prize}"));
        }
        out.push(OppRow {
            id: stable_live_id("devpost", url),
            title: title.chars().take(160).collect(),
            description: desc.chars().take(360).collect(),
            opportunity_type: "hackathon".to_string(),
            source_url: url.to_string(),
            deadline: default_deadline.clone(),
            min_cgpa: 0.0,
            eligible_branches: "ALL".to_string(),
            eligible_years: "1,2,3,4".to_string(),
        });
    }
    out
}

fn parse_unstop_json(body: &str) -> Vec<OppRow> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let Some(arr) = val
        .get("data")
        .and_then(|d| d.get("data"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let default_deadline = (Utc::now().date_naive() + chrono::Duration::days(30))
        .format("%Y-%m-%d")
        .to_string();
    let mut out = Vec::new();
    for item in arr.iter().take(10) {
        let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
        let slug = item.get("public_url").and_then(|v| v.as_str()).unwrap_or("").trim();
        if title.is_empty() || slug.is_empty() {
            continue;
        }
        let url = if slug.starts_with("https://") {
            slug.to_string()
        } else {
            format!("https://unstop.com/{}", slug.trim_start_matches('/'))
        };
        if !is_safe_live_url(&url) {
            continue;
        }
        let raw_deadline = item
            .get("end_date")
            .and_then(|v| v.as_str())
            .and_then(|s| s.get(0..10))
            .filter(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok())
            .map(str::to_string)
            .unwrap_or_else(|| default_deadline.clone());
        let org = item
            .get("organisation")
            .and_then(|o| o.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("Unstop");
        out.push(OppRow {
            id: stable_live_id("unstop", &url),
            title: title.chars().take(160).collect(),
            description: format!("Live hackathon on Unstop · Organizer: {org}")
                .chars()
                .take(360)
                .collect(),
            opportunity_type: "hackathon".to_string(),
            source_url: url,
            deadline: raw_deadline,
            min_cgpa: 0.0,
            eligible_branches: "ALL".to_string(),
            eligible_years: "1,2,3,4".to_string(),
        });
    }
    out
}

async fn refresh_live_opportunities(db: &DbPool) -> (usize, Vec<String>) {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("CampusGearBot/1.0 (+https://campusgear.local)")
        .build()
    else {
        return (0, Vec::new());
    };

    let targets = [
        (
            "internshala",
            "https://internshala.com/internships/computer-science-internship",
        ),
        (
            "devpost",
            "https://devpost.com/api/hackathons?status[]=open&order_by=deadline&per_page=10",
        ),
        (
            "unstop",
            "https://unstop.com/api/public/opportunity/search-result?opportunity=hackathons&oppstatus=open&per_page=10",
        ),
    ];

    let mut fetched: Vec<OppRow> = Vec::new();
    let mut sources_ok: Vec<String> = Vec::new();
    for (name, url) in targets {
        if !is_safe_live_url(url) {
            continue;
        }
        let Ok(resp) = client.get(url).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = resp.text().await else {
            continue;
        };
        let parsed = match name {
            "internshala" => parse_internshala_html(&body),
            "devpost" => parse_devpost_json(&body),
            "unstop" => parse_unstop_json(&body),
            _ => Vec::new(),
        };
        if !parsed.is_empty() {
            sources_ok.push(name.to_string());
            fetched.extend(parsed);
        }
    }

    let mut written = 0usize;
    for o in fetched {
        if db
            .execute(
                "INSERT INTO opportunities (id, title, description, opportunity_type, source_url, deadline, min_cgpa, eligible_branches, eligible_years) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
                 ON CONFLICT(id) DO UPDATE SET \
                   title = excluded.title, \
                   description = excluded.description, \
                   source_url = excluded.source_url, \
                   deadline = excluded.deadline",
                libsql::params![
                    o.id,
                    o.title,
                    o.description,
                    o.opportunity_type,
                    o.source_url,
                    o.deadline,
                    o.min_cgpa,
                    o.eligible_branches,
                    o.eligible_years
                ],
            )
            .await
            .is_ok()
        {
            written += 1;
        }
    }
    (written, sources_ok)
}

/// GET /opportunities — catalog + match scores + saved flags.
pub async fn list(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<ListQuery>,
) -> Result<Json<ListResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    ensure_seeded(&db).await?;
    let is_refresh = query.refresh.unwrap_or(false);
    let (live_refreshed, live_sources_ok) = if is_refresh {
        let (count, sources) = refresh_live_opportunities(&db).await;
        (Some(count), Some(sources))
    } else {
        (None, None)
    };
    let mut profile = load_profile(&db, &user_id).await?;
    if profile.branch.trim().is_empty() {
        let inferred = infer_branch_from_portal(&db, &user_id).await;
        if !inferred.is_empty() {
            profile.branch = inferred;
        }
    }
    let opps = load_opportunities(&db).await?;
    let mut matches = load_matches(&db, &user_id).await?;
    let filter_type = query
        .opp_type
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty() && s != "all");

    let today = Utc::now().date_naive();
    let mut items: Vec<OppDto> = Vec::new();

    for o in opps {
        if let Some(ref ft) = filter_type {
            if !o.opportunity_type.eq_ignore_ascii_case(ft) {
                continue;
            }
        }
        let days_left = days_until(&o.deadline, today);
        let (score, eligible) =
            score_opportunity(&profile, &o.eligible_branches, &o.eligible_years, o.min_cgpa, days_left);

        let (saved, match_id) = match matches.remove(&o.id) {
            Some((id, notified)) => (notified, Some(id)),
            None => (false, None),
        };

        match match_id {
            Some(id) => {
                db.execute(
                    "UPDATE opp_matches SET match_score = ?1 WHERE id = ?2",
                    libsql::params![score, id],
                )
                .await
                .map_err(|e| ApiError::internal("failed to update match score", e))?;
            }
            None => {
                let id = Uuid::new_v4().to_string();
                db.execute(
                    "INSERT INTO opp_matches (id, user_id, opportunity_id, match_score, is_notified) VALUES (?1, ?2, ?3, ?4, 0)",
                    libsql::params![id, user_id.clone(), o.id.clone(), score],
                )
                .await
                .map_err(|e| ApiError::internal("failed to insert match row", e))?;
            }
        }

        items.push(OppDto {
            id: o.id,
            title: o.title,
            description: o.description,
            opportunity_type: o.opportunity_type,
            source_url: o.source_url,
            deadline: o.deadline,
            min_cgpa: o.min_cgpa,
            eligible_branches: o.eligible_branches,
            eligible_years: o.eligible_years,
            match_score: score,
            eligible,
            saved,
            days_left,
        });
    }

    items.sort_by(|a, b| {
        b.match_score
            .partial_cmp(&a.match_score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(
                a.days_left
                    .unwrap_or(i64::MAX)
                    .cmp(&b.days_left.unwrap_or(i64::MAX)),
            )
    });

    Ok(Json(ListResponse {
        profile: ProfileDto {
            branch: profile.branch,
            year: profile.year,
            semester: profile.semester,
            cgpa: profile.cgpa,
        },
        opportunities: items,
        live_refreshed,
        live_sources_ok,
    }))
}

/// POST /opportunities/apply — save or remove an opportunity from the user's
/// list (idempotent).
pub async fn apply(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<ApplyRequest>,
) -> Result<Json<ApplyResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let opp_id = req.opportunity_id.trim().to_string();
    if opp_id.is_empty() {
        return Err(ApiError::bad_request("opportunity_id is required"));
    }
    let want_saved = req.saved.unwrap_or(true);

    let title = {
        let mut rows = db
            .query(
                "SELECT title FROM opportunities WHERE id = ?1 LIMIT 1",
                libsql::params![opp_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up opportunity", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read opportunity row", e))?
        {
            Some(row) => row.get::<String>(0).unwrap_or_default(),
            None => {
                return Err(ApiError::not_found(format!("opportunity '{}' not found", opp_id)))
            }
        }
    };

    let existing = {
        let mut rows = db
            .query(
                "SELECT id FROM opp_matches WHERE user_id = ?1 AND opportunity_id = ?2 LIMIT 1",
                libsql::params![user_id.clone(), opp_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to look up match", e))?;
        rows.next()
            .await
            .map_err(|e| ApiError::internal("failed to read match row", e))?
            .map(|row| row.get::<String>(0).unwrap_or_default())
    };

    match (existing, want_saved) {
        (Some(match_id), true) => {
            db.execute(
                "UPDATE opp_matches SET is_notified = 1 WHERE id = ?1",
                libsql::params![match_id],
            )
            .await
            .map_err(|e| ApiError::internal("failed to update match", e))?;
        }
        (Some(match_id), false) => {
            db.execute(
                "UPDATE opp_matches SET is_notified = 0 WHERE id = ?1",
                libsql::params![match_id],
            )
            .await
            .map_err(|e| ApiError::internal("failed to update match", e))?;
        }
        (None, true) => {
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO opp_matches (id, user_id, opportunity_id, match_score, is_notified) VALUES (?1, ?2, ?3, 0.0, 1)",
                libsql::params![id, user_id, opp_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert match", e))?;
        }
        (None, false) => {}
    }

    Ok(Json(ApplyResponse {
        saved: want_saved,
        opportunity_id: opp_id,
        title,
    }))
}

#[derive(Deserialize, Validate)]
pub struct MatchExplainRequest {
    #[validate(length(min = 1, max = 2000, message = "opportunity description is required"))]
    pub opportunity_description: String,
    #[validate(length(min = 1, max = 2000, message = "student profile is required"))]
    pub student_profile: String,
}

#[derive(Serialize)]
pub struct MatchExplainResponse {
    pub explanation: String,
}

/// POST /opportunities/ai-match-explain — generate an AI-powered match explanation for an opportunity.
pub async fn generate_match_explain(
    _headers: HeaderMap,
    Json(req): Json<MatchExplainRequest>,
) -> Result<Json<MatchExplainResponse>, ApiError> {
    validate_body(&req)?;

    let llm = LLM::from_env();

    if !llm.is_available() {
        return Ok(Json(MatchExplainResponse {
            explanation: "AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI match explanations.".to_string(),
        }));
    }

    let prompt = format!(
        "Explain why this opportunity is a good match for a student. Opportunity: {}. \
         Student profile: {}. \
         Return ONLY JSON: {{\"explanation\": \"concise match explanation text\"}}",
        req.opportunity_description.trim(),
        req.student_profile.trim()
    );

    let Some(Value::Object(obj)) = llm.generate_json(&prompt).await else {
        return Ok(Json(MatchExplainResponse {
            explanation: "Could not generate AI match explanation. Please try again later.".to_string(),
        }));
    };

    let explanation = obj.get("explanation")
        .and_then(|v| v.as_str())
        .unwrap_or("No explanation generated.")
        .to_string();

    Ok(Json(MatchExplainResponse { explanation }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssrf_guard_allows_only_allowlisted_https_hosts() {
        assert!(is_safe_live_url("https://internshala.com/internships/"));
        assert!(is_safe_live_url("https://devpost.com/api/hackathons"));
        assert!(is_safe_live_url("https://api.unstop.com/public/test"));
        assert!(!is_safe_live_url("http://internshala.com/internships/"));
        assert!(!is_safe_live_url("https://127.0.0.1/admin"));
        assert!(!is_safe_live_url("https://169.254.169.254/latest/meta-data/"));
        assert!(!is_safe_live_url("https://10.0.0.1/secret"));
        assert!(!is_safe_live_url("https://evil.example.com/hook"));
    }

    #[test]
    fn parses_live_feeds_safely() {
        let html = r#"<div class="individual_internship">
            <h3 class="heading_6"><a href="/internship/detail/rust-intern">Rust Backend Intern</a></h3>
            <div class="company-name">Acme Labs</div>
            <span class="stipend">₹15,000/month</span>
        </div>"#;
        let intern = parse_internshala_html(html);
        assert_eq!(intern.len(), 1);
        assert_eq!(intern[0].title, "Rust Backend Intern");
        assert!(intern[0].source_url.starts_with("https://internshala.com/"));

        let devpost = r#"{"hackathons":[{"title":"BuildAI","url":"https://devpost.com/buildai","organization_name":"DevOrg","prize_amount":"$5,000"}]}"#;
        let dp = parse_devpost_json(devpost);
        assert_eq!(dp.len(), 1);
        assert_eq!(dp[0].opportunity_type, "hackathon");

        let unstop = r#"{"data":{"data":[{"title":"CampusHack","public_url":"hackathons/campushack-123","end_date":"2027-06-01T23:59:00Z","organisation":{"name":"CU"}}]}}"#;
        let us = parse_unstop_json(unstop);
        assert_eq!(us.len(), 1);
        assert_eq!(us[0].deadline, "2027-06-01");
    }
}
