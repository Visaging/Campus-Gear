-- libSQL / SQLite schema for Project Idk
-- All tables work locally as a file, same code path to Turso cloud.
-- Run migrations in order. libSQL supports standard SQLite dialect.

-- ============================================
-- Users & auth
-- ============================================
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,              -- uuid
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    branch TEXT DEFAULT '',
    year INTEGER DEFAULT 0,
    cgpa REAL DEFAULT 0.0,
    skills TEXT DEFAULT '',           -- comma-separated
    links TEXT DEFAULT '',            -- JSON array of portfolio links
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_name TEXT NOT NULL DEFAULT '',
    device_type TEXT DEFAULT '',      -- android | ios | web | cli
    push_token TEXT DEFAULT '',
    last_seen_at TEXT DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- Portal accounts & sync snapshots
-- ============================================
CREATE TABLE IF NOT EXISTS portal_accounts (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    portal_name TEXT NOT NULL DEFAULT '',   -- e.g. "CUIMS"
    portal_user_id TEXT NOT NULL DEFAULT '',-- user's college portal ID
    encrypted_creds TEXT NOT NULL DEFAULT '',-- chacha20poly1305 encrypted password
    last_sync_at TEXT DEFAULT (datetime('now')),
    sync_status TEXT DEFAULT 'idle',  -- idle | syncing | synced | error | captcha_required
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS portal_snapshots (
    id TEXT PRIMARY KEY,              -- uuid
    portal_account_id TEXT NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
    snapshot_type TEXT NOT NULL DEFAULT '', -- attendance | timetable | results | exams | syllabus
    payload TEXT NOT NULL DEFAULT '{}', -- JSON snapshot of portal data
    captured_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_portal_snapshots_account_type ON portal_snapshots(portal_account_id, snapshot_type);

-- ============================================
-- Courses, syllabi, PYQs
-- ============================================
CREATE TABLE IF NOT EXISTS courses (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    branch TEXT DEFAULT '',
    semester INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS syllabi (
    id TEXT PRIMARY KEY,              -- uuid
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    unit_name TEXT NOT NULL DEFAULT '',
    unit_order INTEGER DEFAULT 0,
    topics TEXT DEFAULT '',           -- JSON array of topic names
    source_type TEXT DEFAULT 'manual', -- manual | portal | ocr | upload
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pyq_papers (
    id TEXT PRIMARY KEY,              -- uuid
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    year INTEGER DEFAULT 0,
    semester INTEGER DEFAULT 0,
    exam_type TEXT DEFAULT '',        -- midterm | final | supplementary
    file_path TEXT DEFAULT '',        -- R2 / object storage path
    ocr_text TEXT DEFAULT '',
    total_marks INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,              -- uuid
    pyq_paper_id TEXT NOT NULL REFERENCES pyq_papers(id) ON DELETE CASCADE,
    topic_id TEXT REFERENCES topics(id),
    question_text TEXT NOT NULL DEFAULT '',
    marks INTEGER DEFAULT 0,
    year_seen INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS topics (
    id TEXT PRIMARY KEY,              -- uuid
    syllabus_id TEXT NOT NULL REFERENCES syllabi(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    pyq_count INTEGER DEFAULT 0,
    weightage REAL DEFAULT 0.0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gap_reports (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT REFERENCES courses(id),
    weak_topics TEXT DEFAULT '[]',    -- JSON array of topic IDs
    strong_topics TEXT DEFAULT '[]',  -- JSON array of topic IDs
    fix_plan TEXT DEFAULT '',         -- 2-week fix list JSON
    generated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- Streaks & quests
-- ============================================
CREATE TABLE IF NOT EXISTS streaks (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    current_streak INTEGER DEFAULT 0,
    best_streak INTEGER DEFAULT 0,
    last_activity_at TEXT DEFAULT (datetime('now')),
    xp INTEGER DEFAULT 0,
    level INTEGER DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quests (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    description TEXT DEFAULT '',
    quest_type TEXT DEFAULT '',       -- daily | weekly | boss_fight
    xp_reward INTEGER DEFAULT 0,
    is_completed INTEGER DEFAULT 0,   -- boolean
    completed_at TEXT DEFAULT null,
    due_at TEXT DEFAULT null,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mock_attempts (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pyq_paper_id TEXT REFERENCES pyq_papers(id),
    score INTEGER DEFAULT 0,
    total_marks INTEGER DEFAULT 0,
    time_taken_seconds INTEGER DEFAULT 0,
    answers TEXT DEFAULT '{}',        -- JSON map of question_id -> answer
    completed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- Viva & speaking
-- ============================================
CREATE TABLE IF NOT EXISTS viva_sessions (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id TEXT REFERENCES topics(id),
    mode TEXT DEFAULT 'voice',        -- voice | text
    score REAL DEFAULT 0.0,
    transcript TEXT DEFAULT '',
    feedback TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS speaking_sessions (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    filler_word_count INTEGER DEFAULT 0,
    wpm REAL DEFAULT 0.0,
    pause_map TEXT DEFAULT '[]',      -- JSON array of pause timestamps
    audio_path TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quest_tracks (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_name TEXT NOT NULL DEFAULT '', -- git | linux | python | sql | bash
    current_level INTEGER DEFAULT 1,
    xp INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- Opportunities
-- ============================================
CREATE TABLE IF NOT EXISTS opportunities (
    id TEXT PRIMARY KEY,              -- uuid
    title TEXT NOT NULL DEFAULT '',
    description TEXT DEFAULT '',
    opportunity_type TEXT DEFAULT '', -- hackathon | scholarship | internship | fellowship
    source_url TEXT DEFAULT '',
    deadline TEXT DEFAULT null,
    min_cgpa REAL DEFAULT 0.0,
    eligible_branches TEXT DEFAULT '', -- comma-separated
    eligible_years TEXT DEFAULT '',   -- comma-separated
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS opp_matches (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    match_score REAL DEFAULT 0.0,
    is_notified INTEGER DEFAULT 0,    -- boolean
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- StudentPass / resumes / gigs
-- ============================================
CREATE TABLE IF NOT EXISTS passes (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    benefit_name TEXT NOT NULL DEFAULT '',
    provider TEXT DEFAULT '',
    claim_url TEXT DEFAULT '',
    is_claimed INTEGER DEFAULT 0,     -- boolean
    claimed_at TEXT DEFAULT null,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS resumes (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    pdf_path TEXT DEFAULT '',         -- R2 path
    version INTEGER DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gig_profiles (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    skill TEXT NOT NULL DEFAULT '',
    packages TEXT DEFAULT '[]',       -- JSON array of service packages
    pricing TEXT DEFAULT '',          -- JSON pricing info
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- BuildSprint
-- ============================================
CREATE TABLE IF NOT EXISTS sprints (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    challenge_name TEXT NOT NULL DEFAULT '',
    day_completed INTEGER DEFAULT 0,
    total_days INTEGER DEFAULT 30,
    project_url TEXT DEFAULT '',
    is_completed INTEGER DEFAULT 0,   -- boolean
    completed_at TEXT DEFAULT null,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- Campus map & Guessr
-- ============================================
CREATE TABLE IF NOT EXISTS campus_maps (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    layers TEXT DEFAULT '[]',         -- JSON map layers (buildings, rooms, etc.)
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS guessr_photos (
    id TEXT PRIMARY KEY,              -- uuid
    uploader_id TEXT REFERENCES users(id),
    photo_path TEXT NOT NULL DEFAULT '', -- R2 path
    latitude REAL NOT NULL DEFAULT 0,
    longitude REAL NOT NULL DEFAULT 0,
    hint TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS guessr_rounds (
    id TEXT PRIMARY KEY,              -- uuid
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    photo_id TEXT NOT NULL REFERENCES guessr_photos(id),
    user_latitude REAL NOT NULL DEFAULT 0,
    user_longitude REAL NOT NULL DEFAULT 0,
    distance_meters REAL NOT NULL DEFAULT 0,
    score INTEGER NOT NULL DEFAULT 0,
    played_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- CampusCal
-- ============================================
CREATE TABLE IF NOT EXISTS cal_events (
    id TEXT PRIMARY KEY,              -- uuid
    club_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    description TEXT DEFAULT '',
    starts_at TEXT NOT NULL DEFAULT (datetime('now')),
    ends_at TEXT NOT NULL DEFAULT (datetime('now')),
    location TEXT DEFAULT '',
    is_public INTEGER DEFAULT 1,      -- boolean
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================
-- Share links
-- ============================================
CREATE TABLE IF NOT EXISTS share_links (
    id TEXT PRIMARY KEY,              -- uuid
    slug TEXT UNIQUE NOT NULL,        -- short public slug
    owner_id TEXT REFERENCES users(id),
    share_type TEXT NOT NULL DEFAULT '', -- mock_paper | gap_report | streak_card | resume | portfolio | opp_list | campus_map | guessr_challenge | sprint_card
    ref_id TEXT NOT NULL DEFAULT '',  -- references the artifact
    title TEXT NOT NULL DEFAULT '',
    metadata TEXT DEFAULT '{}',       -- JSON extra display data
    views INTEGER DEFAULT 0,
    expires_at TEXT DEFAULT null,     -- optional expiration
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_share_links_slug ON share_links(slug);

-- ============================================
-- Indexes for common queries
-- ============================================
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_portal_accounts_user ON portal_accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_pyq_papers_course ON pyq_papers(course_id);
CREATE INDEX IF NOT EXISTS idx_questions_topic ON questions(topic_id);
CREATE INDEX IF NOT EXISTS idx_quests_user ON quests(user_id);
CREATE INDEX IF NOT EXISTS idx_mock_attempts_user ON mock_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_opportunities_type ON opportunities(opportunity_type);
CREATE INDEX IF NOT EXISTS idx_opp_matches_user ON opp_matches(user_id);
CREATE INDEX IF NOT EXISTS idx_share_links_owner ON share_links(owner_id);
