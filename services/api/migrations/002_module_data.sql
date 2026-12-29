-- Phase G module data tables.
-- Applied on every startup (idempotent CREATE ... IF NOT EXISTS).

-- GapMap: manually entered internal marks per topic (v1 before portal sync).
CREATE TABLE IF NOT EXISTS internal_marks (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    topic_name TEXT NOT NULL DEFAULT '',
    marks REAL NOT NULL DEFAULT 0.0,
    max_marks REAL NOT NULL DEFAULT 0.0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_internal_marks_user_course ON internal_marks(user_id, course_id);

-- GapMap: full generated GapReport snapshots (serde JSON of idk_core::gap_analysis::GapReport).
CREATE TABLE IF NOT EXISTS gap_snapshots (
    id TEXT PRIMARY KEY,              -- uuid (same id as the gap_reports row)
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    course_name TEXT NOT NULL DEFAULT '',
    overall_coverage_pct REAL NOT NULL DEFAULT 0.0,
    report_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_gap_snapshots_user_course ON gap_snapshots(user_id, course_id);
