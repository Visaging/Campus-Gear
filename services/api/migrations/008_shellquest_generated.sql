-- 008_shellquest_generated.sql
-- Tables for LLM-generated ShellQuest questions (hybrid: curated + generated)

CREATE TABLE IF NOT EXISTS quests (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    track TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    prompt TEXT NOT NULL,
    hint TEXT,
    level INTEGER NOT NULL DEFAULT 1,
    xp_reward INTEGER NOT NULL DEFAULT 10,
    source TEXT NOT NULL DEFAULT 'generated',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quest_answers (
    id TEXT PRIMARY KEY,
    quest_id TEXT NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
    answer_text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_quests_user_track ON quests(user_id, track);
CREATE INDEX IF NOT EXISTS idx_quests_source ON quests(source);
CREATE INDEX IF NOT EXISTS idx_quest_answers_quest ON quest_answers(quest_id);
