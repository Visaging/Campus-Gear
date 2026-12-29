//! Attendance/streak scheduling module.
//! Computes streak status, XP, level, and next boss-fight mock timing.

use serde::{Deserialize, Serialize};
use chrono::NaiveDate;

/// Streak state for a user.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreakState {
    pub current_streak: i32,
    pub best_streak: i32,
    pub last_activity_date: Option<NaiveDate>,
    pub xp: i32,
    pub level: i32,
}

/// Result of a check-in operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckinResult {
    pub streak_state: StreakState,
    pub streak_broken: bool,
    pub xp_gained: i32,
    pub level_up: bool,
    pub boss_fight_due: bool,
}

/// XP awarded per check-in.
const CHECKIN_XP: i32 = 10;
/// XP needed per level (linear: level * 100).
pub fn xp_for_level(level: i32) -> i32 {
    level * 100
}

/// Perform a daily check-in for a user.
///
/// Rules:
/// - If today == last_activity_date: no change (already checked in today)
/// - If yesterday == last_activity_date: streak continues, +1
/// - Otherwise: streak resets to 1
/// - XP gained: CHECKIN_XP per check-in
/// - Level up when XP >= xp_for_level(level + 1)
pub fn checkin(
    state: &StreakState,
    activity_date: NaiveDate,
) -> CheckinResult {
    let mut new_state = state.clone();
    let mut streak_broken = false;
    let mut level_up = false;

    let xp_gained = match state.last_activity_date {
        Some(last) if last == activity_date => {
            // Already checked in today — no change
            0
        }
        Some(last) if last == activity_date - chrono::Duration::days(1) => {
            // Consecutive day — streak continues
            new_state.current_streak += 1;
            CHECKIN_XP
        }
        None => {
            // First ever check-in — streak starts at 1, not broken
            new_state.current_streak = 1;
            CHECKIN_XP
        }
        _ => {
            // Gap — streak resets
            streak_broken = true;
            new_state.current_streak = 1;
            CHECKIN_XP
        }
    };

    new_state.last_activity_date = Some(activity_date);

    if new_state.current_streak > new_state.best_streak {
        new_state.best_streak = new_state.current_streak;
    }

    // Add XP
    new_state.xp += xp_gained;

    // Level up check
    while new_state.xp >= xp_for_level(new_state.level + 1) {
        new_state.level += 1;
        level_up = true;
    }

    // Boss fight due every 5 levels
    let boss_fight_due = new_state.level % 5 == 0 && level_up;

    CheckinResult {
        streak_state: new_state,
        streak_broken,
        xp_gained,
        level_up,
        boss_fight_due,
    }
}

/// Compute streak status from stored values without mutating.
pub fn streak_status(state: &StreakState, today: NaiveDate) -> StreakStatus {
    let active = match state.last_activity_date {
        Some(last) => last == today || last == today - chrono::Duration::days(1),
        None => false,
    };

    StreakStatus {
        current_streak: state.current_streak,
        best_streak: state.best_streak,
        active,
        xp: state.xp,
        level: state.level,
        xp_to_next_level: xp_for_level(state.level + 1) - state.xp,
    }
}

/// Read-only streak status snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreakStatus {
    pub current_streak: i32,
    pub best_streak: i32,
    pub active: bool,
    pub xp: i32,
    pub level: i32,
    pub xp_to_next_level: i32,
}

impl Default for StreakState {
    fn default() -> Self {
        StreakState {
            current_streak: 0,
            best_streak: 0,
            last_activity_date: None,
            xp: 0,
            level: 1,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    #[test]
    fn test_first_checkin_starts_streak() {
        let state = StreakState::default();
        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let result = checkin(&state, today);

        assert!(!result.streak_broken);
        assert_eq!(result.streak_state.current_streak, 1);
        assert_eq!(result.streak_state.best_streak, 1);
        assert_eq!(result.xp_gained, CHECKIN_XP);
        assert_eq!(result.streak_state.xp, CHECKIN_XP);
    }

    #[test]
    fn test_consecutive_checkin_continues_streak() {
        let state = StreakState {
            current_streak: 3,
            best_streak: 3,
            last_activity_date: Some(NaiveDate::from_ymd_opt(2025, 1, 9).unwrap()),
            xp: 30,
            level: 1,
        };
        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let result = checkin(&state, today);

        assert!(!result.streak_broken);
        assert_eq!(result.streak_state.current_streak, 4);
        assert_eq!(result.xp_gained, CHECKIN_XP);
        assert_eq!(result.streak_state.xp, 40);
    }

    #[test]
    fn test_gap_breaks_streak() {
        let state = StreakState {
            current_streak: 5,
            best_streak: 5,
            last_activity_date: Some(NaiveDate::from_ymd_opt(2025, 1, 5).unwrap()),
            xp: 50,
            level: 1,
        };
        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let result = checkin(&state, today);

        assert!(result.streak_broken);
        assert_eq!(result.streak_state.current_streak, 1);
        assert_eq!(result.streak_state.best_streak, 5); // best preserved
    }

    #[test]
    fn test_same_day_no_change() {
        let state = StreakState {
            current_streak: 3,
            best_streak: 3,
            last_activity_date: Some(NaiveDate::from_ymd_opt(2025, 1, 10).unwrap()),
            xp: 30,
            level: 1,
        };
        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let result = checkin(&state, today);

        assert!(!result.streak_broken);
        assert_eq!(result.xp_gained, 0);
        assert_eq!(result.streak_state.current_streak, 3);
    }

    #[test]
    fn test_level_up() {
        let state = StreakState {
            xp: 90,
            level: 1,
            current_streak: 1,
            best_streak: 1,
            last_activity_date: Some(NaiveDate::from_ymd_opt(2025, 1, 9).unwrap()),
        };

        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let result = checkin(&state, today);

        // xp was 90 + 10 = 100, which reaches level 2 (2*100 = 200 needed? No, xp_for_level(2) = 200)
        // Wait: xp_for_level(level) = level * 100. So level 2 needs 200 xp. 90+10=100 < 200, no level up.
        assert!(!result.level_up);
        assert_eq!(result.streak_state.level, 1);
    }

    #[test]
    fn test_level_up_at_threshold() {
        let state = StreakState {
            xp: 190,
            level: 1,
            current_streak: 1,
            best_streak: 1,
            last_activity_date: Some(NaiveDate::from_ymd_opt(2025, 1, 9).unwrap()),
        };

        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let result = checkin(&state, today);

        // xp = 190 + 10 = 200 >= xp_for_level(2) = 200 → level up to 2
        assert!(result.level_up);
        assert_eq!(result.streak_state.level, 2);
        assert_eq!(result.streak_state.xp, 200);
    }

    #[test]
    fn test_streak_status_inactive() {
        let state = StreakState {
            current_streak: 5,
            best_streak: 5,
            last_activity_date: Some(NaiveDate::from_ymd_opt(2025, 1, 5).unwrap()),
            xp: 50,
            level: 1,
        };
        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let status = streak_status(&state, today);

        assert!(!status.active);
    }

    #[test]
    fn test_streak_status_active() {
        let state = StreakState {
            current_streak: 5,
            best_streak: 5,
            last_activity_date: Some(NaiveDate::from_ymd_opt(2025, 1, 9).unwrap()),
            xp: 50,
            level: 1,
        };
        let today = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let status = streak_status(&state, today);

        assert!(status.active);
    }
}
