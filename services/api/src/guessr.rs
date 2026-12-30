//! Campus Guessr module endpoints (Phase G).
//!
//! POST /guessr/round     -> two-step play using one endpoint:
//!                           * body {} or { photo_id: null } -> deal a photo
//!                             (hint + emoji, no coordinates)
//!                           * body { photo_id, guess_lat, guess_lng } ->
//!                             grade the guess, store the round
//! GET  /guessr/leaderboard -> top 10 players + the caller's stats

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

struct PhotoDef {
    id: &'static str,
    emoji: &'static str,
    hint: &'static str,
    lat: f64,
    lng: f64,
}

const PHOTOS: [PhotoDef; 8] = [
    PhotoDef {
        id: "gp-library",
        emoji: "📚",
        hint: "Silence, tall shelves and exam-week queues in a quiet corner of campus.",
        lat: 30.7715193,
        lng: 76.5694573,
    },
    PhotoDef {
        id: "gp-cafeteria",
        emoji: "☕",
        hint: "Snacks, coffee and quick bites between lectures — a busy hangout spot.",
        lat: 30.7712358,
        lng: 76.5702397,
    },
    PhotoDef {
        id: "gp-fountain",
        emoji: "⛲",
        hint: "The green meetup plaza between the A and B academic blocks.",
        lat: 30.7697293,
        lng: 76.5773718,
    },
    PhotoDef {
        id: "gp-sports",
        emoji: "🏏",
        hint: "Courts, grounds and evening matches on the west edge of campus.",
        lat: 30.7686843,
        lng: 76.5689825,
    },
    PhotoDef {
        id: "gp-sbi",
        emoji: "🏦",
        hint: "The on-campus bank branch and ATM along the central walkway.",
        lat: 30.7707072,
        lng: 76.5764588,
    },
    PhotoDef {
        id: "gp-hostel",
        emoji: "🛏️",
        hint: "Residence blocks on the south side of campus, beside another hostel.",
        lat: 30.76429,
        lng: 76.57445,
    },
    PhotoDef {
        id: "gp-gate1",
        emoji: "🚪",
        hint: "The main campus entrance facing NH-05 where buses and autos line up.",
        lat: 30.7716519,
        lng: 76.5797157,
    },
    PhotoDef {
        id: "gp-academic",
        emoji: "🧪",
        hint: "Science labs and lecture halls in the heart of campus.",
        lat: 30.7697852,
        lng: 76.5758372,
    },
];

#[derive(Deserialize, Validate)]
pub struct RoundRequest {
    #[validate(length(max = 128, message = "photo_id must be at most 128 characters"))]
    pub photo_id: Option<String>,
    #[validate(range(min = -90.0, max = 90.0, message = "guess_lat must be between -90 and 90"))]
    pub guess_lat: Option<f64>,
    #[validate(range(min = -180.0, max = 180.0, message = "guess_lng must be between -180 and 180"))]
    pub guess_lng: Option<f64>,
}

#[derive(Serialize)]
pub struct PhotoDto {
    pub id: String,
    pub hint: String,
    pub emoji: String,
}

#[derive(Serialize, Clone)]
pub struct CoordDto {
    pub lat: f64,
    pub lng: f64,
}

#[derive(Serialize)]
pub struct GuessResult {
    pub photo_id: String,
    pub hint: String,
    pub emoji: String,
    pub correct: CoordDto,
    pub guess: CoordDto,
    pub distance_meters: f64,
    pub score: i64,
    pub message: String,
}

#[derive(Serialize)]
pub struct RoundResponse {
    pub photo: Option<PhotoDto>,
    pub result: Option<GuessResult>,
}

#[derive(Serialize)]
pub struct LeaderboardEntry {
    pub user_id: String,
    pub name: String,
    pub total_score: i64,
    pub rounds: i64,
    pub best_score: i64,
}

#[derive(Serialize)]
pub struct MeStats {
    pub total_score: i64,
    pub rounds: i64,
    pub best_score: i64,
    pub rank: Option<i64>,
}

#[derive(Serialize)]
pub struct LeaderboardResponse {
    pub leaderboard: Vec<LeaderboardEntry>,
    pub me: MeStats,
}

async fn ensure_seeded(db: &DbPool) -> Result<(), ApiError> {
    for p in PHOTOS.iter() {
        db.execute(
            "INSERT INTO guessr_photos (id, uploader_id, photo_path, latitude, longitude, hint) VALUES (?1, NULL, ?2, ?3, ?4, ?5) \
             ON CONFLICT(id) DO UPDATE SET photo_path = excluded.photo_path, latitude = excluded.latitude, longitude = excluded.longitude, hint = excluded.hint",
            libsql::params![
                p.id.to_string(),
                p.emoji.to_string(),
                p.lat,
                p.lng,
                p.hint.to_string()
            ],
        )
        .await
        .map_err(|e| ApiError::internal("failed to seed guessr photos", e))?;
    }
    Ok(())
}

fn haversine_meters(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> f64 {
    const R: f64 = 6_371_000.0;
    let p1 = lat1.to_radians();
    let p2 = lat2.to_radians();
    let dphi = (lat2 - lat1).to_radians();
    let dl = (lng2 - lng1).to_radians();
    let a = (dphi / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * R * a.sqrt().asin()
}

fn score_for_distance(meters: f64) -> (i64, &'static str) {
    if meters <= 50.0 {
        (1000, "Bullseye! You know this campus inside out.")
    } else if meters <= 150.0 {
        (800, "So close! You can practically see it.")
    } else if meters <= 350.0 {
        (600, "Not bad — right part of campus.")
    } else if meters <= 700.0 {
        (400, "Warm... but not quite.")
    } else if meters <= 1200.0 {
        (200, "Way off — explore that corner on foot.")
    } else {
        (100, "Did you even go to class? Try again!")
    }
}

/// POST /guessr/round — deal a photo, or submit a guess for grading.
pub async fn play_round(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<RoundRequest>,
) -> Result<Json<RoundResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    ensure_seeded(&db).await?;

    let has_guess = req.guess_lat.is_some() && req.guess_lng.is_some();

    if !has_guess {
        // Dealer mode — hand out a photo the caller hasn't played yet.
        let row = {
            let mut rows = db
                .query(
                    "SELECT p.id, p.hint, p.photo_path FROM guessr_photos p \
                     WHERE p.id NOT IN (SELECT photo_id FROM guessr_rounds WHERE user_id = ?1) \
                     ORDER BY RANDOM() LIMIT 1",
                    libsql::params![user_id.clone()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to deal guessr photo", e))?;
            rows.next()
                .await
                .map_err(|e| ApiError::internal("failed to read guessr photo", e))?
        };
        let row = match row {
            Some(r) => Some(r),
            None => {
                let mut rows = db
                    .query(
                        "SELECT p.id, p.hint, p.photo_path FROM guessr_photos p ORDER BY RANDOM() LIMIT 1",
                        libsql::params![],
                    )
                    .await
                    .map_err(|e| ApiError::internal("failed to deal guessr photo", e))?;
                rows.next()
                    .await
                    .map_err(|e| ApiError::internal("failed to read guessr photo", e))?
            }
        };
        let row = match row {
            Some(r) => r,
            None => return Err(ApiError::internal("guessr photo catalog empty", "no seeded photos")),
        };
        return Ok(Json(RoundResponse {
            photo: Some(PhotoDto {
                id: row.get::<String>(0).unwrap_or_default(),
                hint: row.get::<String>(1).unwrap_or_default(),
                emoji: row.get::<String>(2).unwrap_or_default(),
            }),
            result: None,
        }));
    }

    // Grading mode.
    let photo_id = req
        .photo_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::bad_request("photo_id is required to submit a guess"))?
        .to_string();
    let guess_lat = req.guess_lat.unwrap_or(0.0);
    let guess_lng = req.guess_lng.unwrap_or(0.0);

    let (hint, emoji, correct_lat, correct_lng) = {
        let mut rows = db
            .query(
                "SELECT hint, photo_path, latitude, longitude FROM guessr_photos WHERE id = ?1 LIMIT 1",
                libsql::params![photo_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load guessr photo", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read guessr photo", e))?
        {
            Some(row) => (
                row.get::<String>(0).unwrap_or_default(),
                row.get::<String>(1).unwrap_or_default(),
                row.get::<f64>(2).unwrap_or(0.0),
                row.get::<f64>(3).unwrap_or(0.0),
            ),
            None => return Err(ApiError::not_found("photo not found")),
        }
    };

    let distance = haversine_meters(guess_lat, guess_lng, correct_lat, correct_lng);
    let (score, message) = score_for_distance(distance);
    let distance_rounded = (distance * 10.0).round() / 10.0;

    let id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO guessr_rounds (id, user_id, photo_id, user_latitude, user_longitude, distance_meters, score) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        libsql::params![id, user_id.clone(), photo_id.clone(), guess_lat, guess_lng, distance_rounded, score],
    )
    .await
    .map_err(|e| ApiError::internal("failed to insert guessr round", e))?;

    let xp_amount = (score as i32 / 200).max(5);
    let _ = crate::streak::award_xp(&db, &user_id, xp_amount).await;

    Ok(Json(RoundResponse {
        photo: None,
        result: Some(GuessResult {
            photo_id,
            hint,
            emoji,
            correct: CoordDto {
                lat: correct_lat,
                lng: correct_lng,
            },
            guess: CoordDto {
                lat: guess_lat,
                lng: guess_lng,
            },
            distance_meters: distance_rounded,
            score,
            message: message.to_string(),
        }),
    }))
}

/// GET /guessr/leaderboard — top 10 + caller stats.
pub async fn leaderboard(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<LeaderboardResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut rows = db
        .query(
            "SELECT r.user_id, COALESCE(NULLIF(u.name, ''), 'Student'), SUM(r.score), COUNT(*), MAX(r.score) \
             FROM guessr_rounds r LEFT JOIN users u ON u.id = r.user_id \
             GROUP BY r.user_id ORDER BY SUM(r.score) DESC, COUNT(*) ASC LIMIT 10",
            libsql::params![],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load leaderboard", e))?;

    let mut leaderboard: Vec<LeaderboardEntry> = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read leaderboard row", e))?
    {
        leaderboard.push(LeaderboardEntry {
            user_id: row.get::<String>(0).unwrap_or_default(),
            name: row.get::<String>(1).unwrap_or_default(),
            total_score: row.get::<i64>(2).unwrap_or(0),
            rounds: row.get::<i64>(3).unwrap_or(0),
            best_score: row.get::<i64>(4).unwrap_or(0),
        });
    }

    let (total_score, rounds, best_score) = {
        let mut rows = db
            .query(
                "SELECT COALESCE(SUM(score), 0), COUNT(*), COALESCE(MAX(score), 0) FROM guessr_rounds WHERE user_id = ?1",
                libsql::params![user_id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load player stats", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read player stats", e))?
        {
            Some(row) => (
                row.get::<i64>(0).unwrap_or(0),
                row.get::<i64>(1).unwrap_or(0),
                row.get::<i64>(2).unwrap_or(0),
            ),
            None => (0, 0, 0),
        }
    };

    let rank = if rounds > 0 {
        let mut rows = db
            .query(
                "SELECT COUNT(*) FROM (SELECT user_id, SUM(score) AS s FROM guessr_rounds GROUP BY user_id HAVING s > ?1)",
                libsql::params![total_score],
            )
            .await
            .map_err(|e| ApiError::internal("failed to compute rank", e))?;
        match rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read rank", e))?
        {
            Some(row) => row.get::<i64>(0).ok().map(|n| n + 1),
            None => None,
        }
    } else {
        None
    };

    Ok(Json(LeaderboardResponse {
        leaderboard,
        me: MeStats {
            total_score,
            rounds,
            best_score,
            rank,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn haversine_and_scoring_match_campus_scale() {
        let zero = haversine_meters(30.7715, 76.5695, 30.7715, 76.5695);
        assert!(zero < 0.01);
        assert_eq!(score_for_distance(zero).0, 1000);
        // Star Library to Block B1 is ~640m across campus.
        let cross = haversine_meters(30.7715193, 76.5694573, 30.7697852, 76.5758372);
        assert!(cross > 550.0 && cross < 750.0);
        assert_eq!(score_for_distance(cross).0, 400);
        assert_eq!(score_for_distance(120.0).0, 800);
        assert_eq!(score_for_distance(300.0).0, 600);
        assert_eq!(score_for_distance(1500.0).0, 100);
    }
}
