//! Streak module endpoints (Phase G v1).
//!
//! GET  /streak          -> current streak / XP / level status
//! POST /streak/checkin  -> daily check-in (via idk_core::streak::checkin)
//! POST /streak/perks/:id  -> claim a level-based XP perk

use axum::{extract::Path, extract::State, http::HeaderMap, Json};
use chrono::NaiveDate;
use serde::Serialize;
use uuid::Uuid;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::ApiError;
use idk_core::streak::{checkin, streak_status, StreakState};

/// Streak status response (adds the last activity date on top of core's status).
#[derive(Serialize)]
pub struct StreakResponse {
    pub current_streak: i32,
    pub best_streak: i32,
    pub active: bool,
    pub xp: i32,
    pub level: i32,
    pub xp_to_next_level: i32,
    pub last_activity_date: Option<String>,
    pub freeze_tokens: i32,
    pub xp_multiplier: f32,
    pub perks: Vec<Perk>,
    pub checkin_dates: Vec<String>,
}

/// Response for purchasing a streak freeze token.
#[derive(Serialize)]
pub struct BuyFreezeResponse {
    pub purchased: bool,
    pub cost_xp: i32,
    pub freeze_tokens: i32,
    pub message: String,
    pub status: StreakResponse,
}

/// Check-in response.
#[derive(Serialize)]
pub struct CheckinResponse {
    pub already_checked_in: bool,
    pub streak_broken: bool,
    pub xp_gained: i32,
    pub level_up: bool,
    pub boss_fight_due: bool,
    pub status: StreakResponse,
}

/// XP perk definition.
#[derive(Serialize)]
pub struct Perk {
    pub id: String,
    pub title: String,
    pub description: String,
    pub level_required: i32,
    pub xp_reward: i32,
    pub claimed: bool,
}

/// List of gamified XP perks (unlocked as the user levels up).
/// (id, title, description, level_required, xp_reward)
const PERKS: &[(&str, &str, &str, i32, i32)] = &[
    ("first_steps", "First Steps", "Reach level 1.", 1, 25),
    ("dedicated", "Dedicated", "Reach level 3.", 3, 50),
    ("consistent", "Consistent", "Reach level 7.", 7, 100),
    ("warrior", "Streak Warrior", "Reach level 5.", 5, 150),
    ("master", "Streak Master", "Reach level 10.", 10, 300),
    ("legend", "Streak Legend", "Reach level 20.", 20, 500),
];

/// Perks claim response.
#[derive(Serialize)]
pub struct ClaimPerkResponse {
    pub claimed: bool,
    pub perk: Option<Perk>,
    pub xp_gained: i32,
    pub status: StreakResponse,
}

fn today() -> NaiveDate {
    chrono::Utc::now().date_naive()
}

/// Load the user's streak row as a `StreakState` (defaults when no row yet).
async fn load_state(db: &DbPool, user_id: &str) -> Result<StreakState, ApiError> {
    let mut rows = db
        .query(
            "SELECT current_streak, best_streak, last_activity_at, xp, level FROM streaks WHERE user_id = ?1 LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load streak", e))?;

    match rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read streak row", e))?
    {
        Some(row) => {
            let last_raw = row.get::<String>(2).unwrap_or_default();
            // Stored as datetime('now') text ("YYYY-MM-DD HH:MM:SS") — take the date part.
            let date_part = last_raw.chars().take(10).collect::<String>();
            let last_activity_date = NaiveDate::parse_from_str(&date_part, "%Y-%m-%d").ok();
            Ok(StreakState {
                current_streak: row.get::<i64>(0).unwrap_or(0) as i32,
                best_streak: row.get::<i64>(1).unwrap_or(0) as i32,
                last_activity_date,
                xp: row.get::<i64>(3).unwrap_or(0) as i32,
                level: row.get::<i64>(4).unwrap_or(0) as i32,
            })
        }
        None => Ok(StreakState::default()),
    }
}

fn xp_multiplier_for(claimed: &[String]) -> f32 {
    if claimed.iter().any(|c| c == "consistent") {
        1.5
    } else if claimed.iter().any(|c| c == "dedicated") {
        1.25
    } else {
        1.0
    }
}

fn to_response(
    state: &StreakState,
    claimed: &[String],
    freeze_tokens: i32,
    checkin_dates: Vec<String>,
) -> StreakResponse {
    let status = streak_status(state, today());
    StreakResponse {
        current_streak: status.current_streak,
        best_streak: status.best_streak,
        active: status.active,
        xp: status.xp,
        level: status.level,
        xp_to_next_level: status.xp_to_next_level,
        last_activity_date: state.last_activity_date.map(|d| d.format("%Y-%m-%d").to_string()),
        freeze_tokens,
        xp_multiplier: xp_multiplier_for(claimed),
        perks: perks_for_level(claimed),
        checkin_dates,
    }
}

/// Load the user's check-in dates ("YYYY-MM-DD", ascending).
async fn load_checkin_dates(db: &DbPool, user_id: &str) -> Result<Vec<String>, ApiError> {
    let mut rows = db
        .query(
            "SELECT checkin_date FROM streak_checkins WHERE user_id = ?1 ORDER BY checkin_date ASC",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load check-in history", e))?;

    let mut dates = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read check-in history", e))?
    {
        let value: String = row.get::<String>(0).unwrap_or_default();
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            dates.push(trimmed.to_string());
        }
    }
    Ok(dates)
}

/// Record one check-in day for the user (idempotent per date).
async fn record_checkin(db: &DbPool, user_id: &str, date: NaiveDate) -> Result<(), ApiError> {
    db.execute(
        "INSERT OR IGNORE INTO streak_checkins (id, user_id, checkin_date) VALUES (?1, ?2, ?3)",
        libsql::params![
            Uuid::new_v4().to_string(),
            user_id.to_string(),
            date.format("%Y-%m-%d").to_string(),
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to record check-in", e))?;
    Ok(())
}

/// Seed check-in history for streaks that started before check-in tracking
/// existed (only when the user has no recorded check-ins yet).
async fn backfill_checkin_history(
    db: &DbPool,
    user_id: &str,
    state: &StreakState,
) -> Result<(), ApiError> {
    let Some(last_date) = state.last_activity_date else {
        return Ok(());
    };
    if state.current_streak <= 0 {
        return Ok(());
    }
    let existing = load_checkin_dates(db, user_id).await?;
    if !existing.is_empty() {
        return Ok(());
    }
    let days = state.current_streak.min(90);
    for offset in 0..days {
        let date = last_date - chrono::Duration::days(offset as i64);
        record_checkin(db, user_id, date).await?;
    }
    Ok(())
}

/// Compute perks with their real claimed state from the database.
fn perks_for_level(claimed: &[String]) -> Vec<Perk> {
    PERKS
        .iter()
        .map(|(id, title, desc, level_required, xp_reward)| Perk {
            id: (*id).to_string(),
            title: (*title).to_string(),
            description: (*desc).to_string(),
            level_required: *level_required,
            xp_reward: *xp_reward,
            claimed: claimed.iter().any(|c| c == *id),
        })
        .collect()
}

/// Award cross-module XP to a user and persist the updated level.
/// Applies any claimed XP multiplier perk automatically.
pub async fn award_xp(db: &DbPool, user_id: &str, amount: i32) -> Result<i32, ApiError> {
    if amount <= 0 {
        return Ok(0);
    }
    let mut state = load_state(db, user_id).await?;
    let claimed = load_claimed_perks(db, user_id).await?;
    let mult = xp_multiplier_for(&claimed);
    let boosted = ((amount as f32) * mult).round() as i32;
    state.xp += boosted;
    while state.xp >= idk_core::streak::xp_for_level(state.level + 1) {
        state.level += 1;
    }
    save_state(db, user_id, &state).await?;
    Ok(state.xp)
}

async fn load_freeze_tokens(db: &DbPool, user_id: &str) -> Result<i32, ApiError> {
    let mut rows = db
        .query(
            "SELECT freeze_tokens FROM streaks WHERE user_id = ?1 LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load freeze tokens", e))?;
    match rows.next().await.map_err(|e| ApiError::internal("failed to read freeze tokens", e))? {
        Some(row) => Ok(row.get::<i64>(0).unwrap_or(0) as i32),
        None => Ok(0),
    }
}

async fn save_freeze_tokens(db: &DbPool, user_id: &str, tokens: i32) -> Result<(), ApiError> {
    db.execute(
        "UPDATE streaks SET freeze_tokens = ?1 WHERE user_id = ?2",
        libsql::params![tokens as i64, user_id.to_string()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to save freeze tokens", e))?;
    Ok(())
}

/// Persist the state: update the existing row or insert a new one.
async fn save_state(db: &DbPool, user_id: &str, state: &StreakState) -> Result<(), ApiError> {
    let last_str = state
        .last_activity_date
        .map(|d| d.format("%Y-%m-%d").to_string());

    let updated = db
        .execute(
            "UPDATE streaks SET current_streak = ?1, best_streak = ?2, last_activity_at = ?3, xp = ?4, level = ?5 WHERE user_id = ?6",
            libsql::params![
                state.current_streak as i64,
                state.best_streak as i64,
                last_str.clone(),
                state.xp as i64,
                state.level as i64,
                user_id.to_string()
            ],
        )
        .await
        .map_err(|e| ApiError::internal("failed to update streak", e))?;

    if updated == 0 {
        let id = Uuid::new_v4().to_string();
        db.execute(
            "INSERT INTO streaks (id, user_id, current_streak, best_streak, last_activity_at, xp, level) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            libsql::params![
                id,
                user_id.to_string(),
                state.current_streak as i64,
                state.best_streak as i64,
                last_str,
                state.xp as i64,
                state.level as i64
            ],
        )
        .await
        .map_err(|e| ApiError::internal("failed to insert streak", e))?;
    }
    Ok(())
}

/// GET /streak — current status (no mutation).
pub async fn get_streak(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<StreakResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let state = load_state(&db, &user_id).await?;
    let claimed = load_claimed_perks(&db, &user_id).await?;
    let freeze_tokens = load_freeze_tokens(&db, &user_id).await?;
    if backfill_checkin_history(&db, &user_id, &state).await.is_err() {
        tracing::warn!("failed to backfill check-in history");
    }
    let checkin_dates = load_checkin_dates(&db, &user_id).await?;
    Ok(Json(to_response(&state, &claimed, freeze_tokens, checkin_dates)))
}

/// POST /streak/checkin — daily check-in (auto-consumes a freeze token if missed a day).
pub async fn checkin_handler(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<CheckinResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let state = load_state(&db, &user_id).await?;
    let mut freeze_tokens = load_freeze_tokens(&db, &user_id).await?;
    let today_date = today();
    let already_checked_in = state.last_activity_date == Some(today_date);

    let mut result = checkin(&state, today_date);
    if result.streak_broken && freeze_tokens > 0 && state.current_streak > 0 {
        freeze_tokens -= 1;
        result.streak_broken = false;
        result.streak_state.current_streak = state.current_streak + 1;
        if result.streak_state.current_streak > result.streak_state.best_streak {
            result.streak_state.best_streak = result.streak_state.current_streak;
        }
        save_state(&db, &user_id, &result.streak_state).await?;
        save_freeze_tokens(&db, &user_id, freeze_tokens).await?;
    } else {
        save_state(&db, &user_id, &result.streak_state).await?;
    }
    let claimed = load_claimed_perks(&db, &user_id).await?;
    if backfill_checkin_history(&db, &user_id, &result.streak_state).await.is_err() {
        tracing::warn!("failed to backfill check-in history");
    }
    if record_checkin(&db, &user_id, today_date).await.is_err() {
        tracing::warn!("failed to record check-in date");
    }
    let checkin_dates = load_checkin_dates(&db, &user_id).await?;

    Ok(Json(CheckinResponse {
        already_checked_in,
        streak_broken: result.streak_broken,
        xp_gained: result.xp_gained,
        level_up: result.level_up,
        boss_fight_due: result.boss_fight_due,
        status: to_response(&result.streak_state, &claimed, freeze_tokens, checkin_dates),
    }))
}

/// POST /streak/freeze — spend 100 XP to buy a streak freeze token.
pub async fn buy_freeze(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<BuyFreezeResponse>, ApiError> {
    const COST_XP: i32 = 100;
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut state = load_state(&db, &user_id).await?;
    let claimed = load_claimed_perks(&db, &user_id).await?;
    let mut tokens = load_freeze_tokens(&db, &user_id).await?;
    let checkin_dates = load_checkin_dates(&db, &user_id).await?;

    if state.xp < COST_XP {
        return Ok(Json(BuyFreezeResponse {
            purchased: false,
            cost_xp: COST_XP,
            freeze_tokens: tokens,
            message: format!("Need {} XP to buy a Streak Freeze.", COST_XP),
            status: to_response(&state, &claimed, tokens, checkin_dates),
        }));
    }

    state.xp -= COST_XP;
    tokens += 1;
    save_state(&db, &user_id, &state).await?;
    save_freeze_tokens(&db, &user_id, tokens).await?;

    Ok(Json(BuyFreezeResponse {
        purchased: true,
        cost_xp: COST_XP,
        freeze_tokens: tokens,
        message: "Streak Freeze purchased! It will automatically protect your streak if you miss a day.".to_string(),
        status: to_response(&state, &claimed, tokens, checkin_dates),
    }))
}

/// POST /streak/perks/{perk_id} — claim an XP perk (once per perk).
pub async fn claim_perk(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Path(perk_id): Path<String>,
) -> Result<Json<ClaimPerkResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let state = load_state(&db, &user_id).await?;
    let mut claimed_perks: Vec<String> = load_claimed_perks(&db, &user_id).await?;
    let checkin_dates = load_checkin_dates(&db, &user_id).await?;

    // Find the perk definition.
    let perk_def = PERKS
        .iter()
        .find(|(id, _, _, _, _)| *id == perk_id.as_str())
        .ok_or_else(|| ApiError::not_found("perk not found"))?;

    let (_id, _title, _desc, level_required, xp_reward) = *perk_def;

    // Must be high enough level.
    let freeze_tokens = load_freeze_tokens(&db, &user_id).await?;
    if state.level < level_required {
        return Ok(Json(ClaimPerkResponse {
            claimed: false,
            perk: None,
            xp_gained: 0,
            status: to_response(&state, &claimed_perks, freeze_tokens, checkin_dates),
        }));
    }

    // Check if already claimed.
    if claimed_perks.contains(&perk_id) {
        return Ok(Json(ClaimPerkResponse {
            claimed: false,
            perk: None,
            xp_gained: 0,
            status: to_response(&state, &claimed_perks, freeze_tokens, checkin_dates),
        }));
    }

    // Award XP and record claim.
    let mut new_state = state.clone();
    new_state.xp += xp_reward;
    while new_state.xp >= idk_core::streak::xp_for_level(new_state.level + 1) {
        new_state.level += 1;
    }

    save_state(&db, &user_id, &new_state).await?;
    record_claimed_perk(&db, &user_id, &perk_id).await?;
    claimed_perks.push(perk_id.clone());

    let perk = Perk {
        id: perk_id,
        title: _title.to_string(),
        description: _desc.to_string(),
        level_required,
        xp_reward,
        claimed: true,
    };

    Ok(Json(ClaimPerkResponse {
        claimed: true,
        perk: Some(perk),
        xp_gained: xp_reward,
        status: to_response(&new_state, &claimed_perks, freeze_tokens, checkin_dates),
    }))
}

/// Load the list of claimed perk IDs for a user (stored as comma-separated text).
async fn load_claimed_perks(db: &DbPool, user_id: &str) -> Result<Vec<String>, ApiError> {
    let mut rows = db
        .query(
            "SELECT claimed_perks FROM streaks WHERE user_id = ?1 LIMIT 1",
            libsql::params![user_id.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load claimed perks", e))?;

    match rows.next().await.map_err(|e| ApiError::internal("failed to read claimed perks", e))? {
        Some(row) => {
            let val: Option<String> = row.get(0).ok();
            Ok(val.map(|s| s.split(',').filter(|s| !s.is_empty()).map(String::from).collect()).unwrap_or_default())
        }
        None => Ok(vec![]),
    }
}

/// Record a claimed perk ID by appending it to claimed_perks.
async fn record_claimed_perk(db: &DbPool, user_id: &str, perk_id: &str) -> Result<(), ApiError> {
    let claimed = load_claimed_perks(db, user_id).await?;
    let new_list = if claimed.iter().any(|p| p == perk_id) {
        claimed.join(",")
    } else {
        let mut all = claimed.clone();
        all.push(perk_id.to_string());
        all.join(",")
    };

    db.execute(
        "UPDATE streaks SET claimed_perks = ?1 WHERE user_id = ?2",
        libsql::params![new_list, user_id.to_string()],
    )
    .await
    .map_err(|e| ApiError::internal("failed to record claimed perk", e))?;

    Ok(())
}
