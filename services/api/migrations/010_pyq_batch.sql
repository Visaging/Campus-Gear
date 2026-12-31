-- 010_pyq_batch.sql
-- Support for PYQ batch uploads: per-paper file metadata, question topic match
-- confidence, and an out-of-syllabus flag so questions not tagged to any
-- syllabus topic can be surfaced separately.

ALTER TABLE pyq_papers ADD COLUMN file_name TEXT;
ALTER TABLE pyq_papers ADD COLUMN file_type TEXT;

ALTER TABLE questions ADD COLUMN topic_match_confidence REAL DEFAULT 1.0;
ALTER TABLE questions ADD COLUMN out_of_syllabus INTEGER DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_questions_out_of_syllabus ON questions(out_of_syllabus);
CREATE INDEX IF NOT EXISTS idx_pyq_papers_course ON pyq_papers(course_id);
