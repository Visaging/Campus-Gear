-- Phase G part 2 module data (VivaBot / ToastTech / ShellQuest). Idempotent.

-- ToastTech: per-session speaking metrics keyed to speaking_sessions.
CREATE TABLE IF NOT EXISTS toast_metrics (
    session_id TEXT PRIMARY KEY REFERENCES speaking_sessions(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    word_count INTEGER NOT NULL DEFAULT 0,
    duration_seconds REAL NOT NULL DEFAULT 0.0,
    toast_score REAL NOT NULL DEFAULT 0.0,
    filler_breakdown TEXT NOT NULL DEFAULT '{}',  -- JSON map filler -> count
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_toast_metrics_user ON toast_metrics(user_id, created_at);

-- ShellQuest: one row per completed catalog quest.
CREATE TABLE IF NOT EXISTS quest_completions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quest_id TEXT NOT NULL,
    track TEXT NOT NULL DEFAULT '',
    xp INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, quest_id)
);
CREATE INDEX IF NOT EXISTS idx_quest_completions_user ON quest_completions(user_id);
