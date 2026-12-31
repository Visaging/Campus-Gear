-- 010_pyq_batch.sql
-- Support for PYQ batch uploads: per-paper file metadata, question topic match
-- confidence, and an out-of-syllabus flag so questions not tagged to any
-- syllabus topic can be surfaced separately.
--
-- NOTE: Column ALTERs are handled idempotently via ensure_column() in db.rs.
-- This file now contains only the index statements (IF NOT EXISTS).

CREATE INDEX IF NOT EXISTS idx_questions_out_of_syllabus ON questions(out_of_syllabus);
CREATE INDEX IF NOT EXISTS idx_pyq_papers_course ON pyq_papers(course_id);
