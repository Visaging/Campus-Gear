-- Phase G part 3 module data tables (FirstResume / BuildSprint / indexes).
-- Idempotent: safe to re-run on every startup.

CREATE TABLE IF NOT EXISTS resume_docs (
    resume_id TEXT PRIMARY KEY REFERENCES resumes(id) ON DELETE CASCADE,
    content TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sprint_logs (
    id TEXT PRIMARY KEY,
    sprint_id TEXT NOT NULL REFERENCES sprints(id) ON DELETE CASCADE,
    day INTEGER NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    project_url TEXT NOT NULL DEFAULT '',
    logged_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_resume_docs_resume ON resume_docs(resume_id);
CREATE INDEX IF NOT EXISTS idx_sprint_logs_sprint ON sprint_logs(sprint_id, day);
CREATE INDEX IF NOT EXISTS idx_passes_user ON passes(user_id);
CREATE INDEX IF NOT EXISTS idx_resumes_user ON resumes(user_id);
CREATE INDEX IF NOT EXISTS idx_gig_profiles_user ON gig_profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_sprints_user ON sprints(user_id);
CREATE INDEX IF NOT EXISTS idx_campus_maps_user ON campus_maps(user_id);
CREATE INDEX IF NOT EXISTS idx_guessr_rounds_user ON guessr_rounds(user_id);
CREATE INDEX IF NOT EXISTS idx_guessr_rounds_photo ON guessr_rounds(photo_id);
CREATE INDEX IF NOT EXISTS idx_cal_events_starts ON cal_events(starts_at);
