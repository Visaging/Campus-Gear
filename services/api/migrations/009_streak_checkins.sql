-- 009_streak_checkins.sql
-- Per-day check-in history for the Streak activity calendar.

CREATE TABLE IF NOT EXISTS streak_checkins (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    checkin_date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, checkin_date)
);

CREATE INDEX IF NOT EXISTS idx_streak_checkins_user ON streak_checkins(user_id, checkin_date);
