-- Phase D worker support tables: upload queue for the OCR pipeline,
-- reminder dedupe log and generated PDF registry. All statements are
-- idempotent so they are safe to re-run on every process start.

CREATE TABLE IF NOT EXISTS file_uploads (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    upload_type TEXT NOT NULL DEFAULT 'pyq_paper',
    course_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    year INTEGER NOT NULL DEFAULT 0,
    file_name TEXT NOT NULL DEFAULT '',
    file_url TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    ocr_text TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    processed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_file_uploads_status ON file_uploads(status);
CREATE INDEX IF NOT EXISTS idx_file_uploads_owner ON file_uploads(owner_id);

CREATE TABLE IF NOT EXISTS reminder_log (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, kind, ref_id)
);

CREATE INDEX IF NOT EXISTS idx_reminder_log_user ON reminder_log(user_id);
CREATE INDEX IF NOT EXISTS idx_reminder_log_sent ON reminder_log(sent_at);

CREATE TABLE IF NOT EXISTS generated_pdfs (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    file_path TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL DEFAULT 0,
    remote_url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_generated_pdfs_owner ON generated_pdfs(owner_id);
CREATE INDEX IF NOT EXISTS idx_generated_pdfs_kind ON generated_pdfs(kind);
