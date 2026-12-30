"use client";

// PYQ Oracle — add past exam papers, bookmark must-know questions,
// and see topic likelihood from repeats + recency.

import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";

const BOOKMARKS_KEY = "campusgear_pyq_bookmarks";

function bookmarksForCourse(courseId: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    const all = raw ? JSON.parse(raw) : {};
    return new Set(all[courseId] ?? []);
  } catch {
    return new Set();
  }
}

function saveBookmarks(courseId: string, ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    const all = raw ? JSON.parse(raw) : {};
    all[courseId] = [...ids];
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(all));
  } catch {
    // best-effort only
  }
}
import {
  getPyqCourse,
  listPyqCourses,
  uploadPyq,
  uploadPyqFile,
  uploadPyqSyllabus,
  uploadPyqSyllabusFile,
  type PyqCourseDetail,
  type PyqCourseSummary,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, messageFrom, type ModuleViewProps } from "./_ui";

const MAX_CLIENT_UPLOAD_BYTES = 7 * 1024 * 1024;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

type Draft = { question_text: string; marks: string; topic_name: string };

const EMPTY_DRAFT: Draft = { question_text: "", marks: "10", topic_name: "" };

export default function PyqOracle({ token, user }: ModuleViewProps) {
  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detail, setDetail] = useState<PyqCourseDetail | null>(null);
  const [bookmarked, setBookmarked] = useState<Set<string>>(new Set());
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [showSyllabusForm, setShowSyllabusForm] = useState(false);
  const [courseName, setCourseName] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [year, setYear] = useState("");
  const [examType, setExamType] = useState("final");
  const [drafts, setDrafts] = useState<Draft[]>([{ ...EMPTY_DRAFT }]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [syllabusCourse, setSyllabusCourse] = useState("");
  const [syllabusCode, setSyllabusCode] = useState("");
  const [syllabusText, setSyllabusText] = useState("");
  const [syllabusSaving, setSyllabusSaving] = useState(false);
  const [syllabusError, setSyllabusError] = useState<string | null>(null);

  const loadCourses = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listPyqCourses(token);
      setCourses(res.courses);
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your PYQ courses."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadCourses();
  }, [loadCourses]);

  const openCourse = useCallback(
    async (courseId: string) => {
      setDetailLoading(true);
      setDetailError(null);
      setBookmarked(bookmarksForCourse(courseId));
      try {
        setDetail(await getPyqCourse(token, courseId));
      } catch (err) {
        setDetailError(messageFrom(err, "Couldn't load that course."));
      } finally {
        setDetailLoading(false);
      }
    },
    [token],
  );

  const toggleBookmark = useCallback(
    (questionId: string) => {
      if (!detail) return;
      const next = new Set(bookmarked);
      if (next.has(questionId)) next.delete(questionId);
      else next.add(questionId);
      setBookmarked(next);
      saveBookmarks(detail.course.id, next);
    },
    [bookmarked, detail],
  );

  const resetForm = useCallback(() => {
    setCourseName("");
    setCourseCode("");
    setYear("");
    setExamType("final");
    setDrafts([{ ...EMPTY_DRAFT }]);
    setFormError(null);
  }, []);

  const updateDraft = (index: number, patch: Partial<Draft>) => {
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  };

  const handleUpload = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (saving) return;
      const name = courseName.trim();
      if (!name) {
        setFormError("Enter the course name.");
        return;
      }
      const yearNumber = Number.parseInt(year.trim(), 10);
      if (!Number.isFinite(yearNumber) || yearNumber < 1990 || yearNumber > 2100) {
        setFormError("Enter a valid exam year — e.g. 2024.");
        return;
      }
      const filled = drafts.filter((d) => d.question_text.trim().length > 0);
      if (filled.length === 0) {
        setFormError("Add at least one question.");
        return;
      }
      const questions: { question_text: string; marks: number; topic_name: string }[] = [];
      for (const draft of filled) {
        const marks = Number.parseInt(draft.marks.trim(), 10);
        if (!Number.isFinite(marks) || marks <= 0) {
          setFormError("Each question needs positive marks.");
          return;
        }
        const topic = draft.topic_name.trim();
        if (!topic) {
          setFormError("Give every question a topic name.");
          return;
        }
        questions.push({ question_text: draft.question_text.trim(), marks, topic_name: topic });
      }

      setSaving(true);
      setFormError(null);
      setNotice(null);
      try {
        const res = await uploadPyq(token, {
          course_name: name,
          course_code: courseCode.trim() || undefined,
          title: `${name} ${examType.trim() || "final"} ${yearNumber}`,
          year: yearNumber,
          exam_type: examType.trim() || "final",
          questions,
        });
        setShowForm(false);
        resetForm();
        setNotice(
          `Paper saved — ${res.questions_added} question${res.questions_added === 1 ? "" : "s"} added` +
            (res.topics_created > 0 ? `, ${res.topics_created} new topic${res.topics_created === 1 ? "" : "s"} created.` : "."),
        );
        await loadCourses();
        setDetail(null);
        await openCourse(res.course_id);
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't save that paper. Try again."));
      } finally {
        setSaving(false);
      }
    },
    [courseCode, courseName, drafts, examType, loadCourses, openCourse, resetForm, saving, token, year],
  );

  const handlePaperFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      const name = courseName.trim();
      if (!name) {
        setFormError("Enter the course name before uploading a paper file.");
        return;
      }
      if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
        setFormError("File exceeds the 7 MB limit.");
        return;
      }
      setUploadingFile(true);
      setFormError(null);
      setNotice(null);
      try {
        const data_base64 = await fileToBase64(file);
        const yearNumber = Number.parseInt(year.trim(), 10);
        const res = await uploadPyqFile(token, {
          course_name: name,
          course_code: courseCode.trim() || undefined,
          title: file.name,
          year: Number.isFinite(yearNumber) && yearNumber >= 1990 && yearNumber <= 2100 ? yearNumber : undefined,
          exam_type: examType.trim() || "final",
          file_name: file.name,
          content_type: file.type || undefined,
          data_base64,
        });
        setShowForm(false);
        resetForm();
        setNotice(
          `Extracted ${res.questions_added} question${res.questions_added === 1 ? "" : "s"} from ${file.name}` +
            (res.topics_created > 0 ? `, ${res.topics_created} new topic${res.topics_created === 1 ? "" : "s"} created.` : "."),
        );
        await loadCourses();
        setDetail(null);
        await openCourse(res.course_id);
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't extract questions from that file."));
      } finally {
        setUploadingFile(false);
      }
    },
    [courseCode, courseName, examType, loadCourses, openCourse, resetForm, token, year],
  );

  const handleSyllabusSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (syllabusSaving) return;
      const name = syllabusCourse.trim();
      if (!name) {
        setSyllabusError("Enter the course name.");
        return;
      }
      const topics = syllabusText
        .split(/[\n,;•|]+/)
        .map((t) => t.replace(/^[-*\s]+/, "").trim())
        .filter((t) => t.length >= 2)
        .map((name, i) => ({ name, unit_order: i + 1 }));
      if (topics.length === 0) {
        setSyllabusError("Add at least one syllabus topic or upload a syllabus file.");
        return;
      }
      setSyllabusSaving(true);
      setSyllabusError(null);
      setNotice(null);
      try {
        const res = await uploadPyqSyllabus(token, {
          course_name: name,
          course_code: syllabusCode.trim() || undefined,
          topics,
        });
        setShowSyllabusForm(false);
        setSyllabusText("");
        setNotice(`Syllabus saved — ${res.topics_created} topic${res.topics_created === 1 ? "" : "s"} mapped.`);
        await loadCourses();
        await openCourse(res.course_id);
      } catch (err) {
        setSyllabusError(messageFrom(err, "Couldn't save that syllabus."));
      } finally {
        setSyllabusSaving(false);
      }
    },
    [loadCourses, openCourse, syllabusCode, syllabusCourse, syllabusSaving, syllabusText, token],
  );

  const handleSyllabusFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      const name = syllabusCourse.trim();
      if (!name) {
        setSyllabusError("Enter the course name before uploading a syllabus file.");
        return;
      }
      if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
        setSyllabusError("File exceeds the 7 MB limit.");
        return;
      }
      setSyllabusSaving(true);
      setSyllabusError(null);
      setNotice(null);
      try {
        const data_base64 = await fileToBase64(file);
        const res = await uploadPyqSyllabusFile(token, {
          course_name: name,
          course_code: syllabusCode.trim() || undefined,
          file_name: file.name,
          content_type: file.type || undefined,
          data_base64,
        });
        setShowSyllabusForm(false);
        setSyllabusText("");
        setNotice(`Syllabus parsed from ${file.name} — ${res.topics_created} topic${res.topics_created === 1 ? "" : "s"} added.`);
        await loadCourses();
        await openCourse(res.course_id);
      } catch (err) {
        setSyllabusError(messageFrom(err, "Couldn't parse that syllabus file."));
      } finally {
        setSyllabusSaving(false);
      }
    },
    [loadCourses, openCourse, syllabusCode, syllabusCourse, token],
  );

  if (loading) return <Loading label="Loading your PYQ library…" />;

  if (error) {
    return (
      <Panel title="PYQ Oracle">
        <ErrorNote message={error} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void loadCourses()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  if (detail) {
    const shareRef = detail.papers[0]?.id ?? detail.course.id;
    const shownQuestions = detail.questions.slice(0, 20);
    const remaining = detail.questions.length - shownQuestions.length;
    return (
      <div className="mod-stack">
        <div className="mod-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setDetail(null);
              setDetailError(null);
            }}
          >
            ← Back to courses
          </button>
        </div>

        {detailError ? <ErrorNote message={detailError} /> : null}

        <Panel title={detail.course.name} subtitle={`${detail.course.code || "—"} · ${detail.papers.length} paper${detail.papers.length === 1 ? "" : "s"} · ${detail.questions.length} question${detail.questions.length === 1 ? "" : "s"}`}>
          <h3 className="mod-subhead">Topic likelihood</h3>
          {detail.topics.length === 0 ? (
            <EmptyBlock title="No topics tagged yet." />
          ) : (
            <ul className="mod-list">
              {detail.topics.map((topic) => {
                const pct = Math.max(0, Math.min(100, Math.round(topic.likelihood)));
                const weights = topic.year_weights.map(([y, c]) => `${y}×${c}`).join(", ");
                return (
                  <li key={topic.topic_name} className="mod-likelihood">
                    <div className="mod-likelihood-head">
                      <span className="mod-likelihood-name">{topic.topic_name}</span>
                      <div className="mod-actions" style={{ marginTop: 0 }}>
                        {topic.syllabus_covered ? (
                          <span className="badge badge--accent">In syllabus</span>
                        ) : (
                          <span className="badge">Extra topic</span>
                        )}
                        <span className="badge">{pct}%</span>
                      </div>
                    </div>
                    <div className="artifact-progress" role="progressbar" aria-label={`${topic.topic_name} likelihood`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                      <span className="artifact-progress-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <p className="mod-panel-sub">
                      {topic.question_count} Qs · {topic.total_marks} marks{weights ? ` · ${weights}` : ""}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title="Papers">
          {detail.papers.length === 0 ? (
            <p className="muted">No papers uploaded yet.</p>
          ) : (
            <ul className="mod-list">
              {detail.papers.map((paper) => (
                <li key={paper.id} className="card panel-print mod-item">
                  <h3 className="mod-item-title">
                    {paper.title} ({paper.year})
                  </h3>
                  <p className="mod-panel-sub">
                    {paper.question_count} Qs · {paper.total_marks} marks · {paper.exam_type}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Questions">
          {shownQuestions.length === 0 ? (
            <p className="muted">No questions yet.</p>
          ) : (
            <ol className="mod-list mod-numbered">
              {shownQuestions.map((question) => (
                <li key={question.id} className="card panel-print mod-item">
                  <div className="mod-item-head">
                    <p className="mod-item-text">{question.question_text}</p>
                    <button
                      type="button"
                      className={`btn-ghost bookmark-btn ${bookmarked.has(question.id) ? "bookmark-on" : ""}`}
                      aria-label={bookmarked.has(question.id) ? "Remove bookmark" : "Bookmark question"}
                      onClick={() => toggleBookmark(question.id)}
                      aria-pressed={bookmarked.has(question.id)}
                    >
                      ★
                    </button>
                  </div>
                  <p className="mod-panel-sub">
                    {question.year_seen} · {question.marks} marks · {question.topic_name}
                  </p>
                </li>
              ))}
            </ol>
          )}
          {remaining > 0 ? <p className="muted">…and {remaining} more</p> : null}
        </Panel>

        {/* Likely-to-appear questions: topics with likelihood >= 60 */}
        {detail.topics.length > 0 ? (
          <Panel title="Likely to appear" subtitle="Topics with PYQ likelihood above 60% — prioritize these.">
            <ul className="mod-list">
              {detail.topics
                .filter((t) => t.likelihood >= 60)
                .sort((a, b) => b.likelihood - a.likelihood)
                .map((topic) => (
                  <li key={topic.topic_name} className="card panel-print mod-item">
                    <div className="mod-item-head">
                      <h3 className="mod-item-title">{topic.topic_name}</h3>
                      <span className="badge">{Math.round(topic.likelihood)}% likely</span>
                    </div>
                    <p className="mod-panel-sub">
                      {topic.question_count} Qs · {topic.total_marks} marks · {topic.syllabus_covered ? "In syllabus" : "Extra topic"}
                    </p>
                  </li>
                ))}
            </ul>
          </Panel>
        ) : null}

        <ShareBlock shareType="mock_paper" refId={shareRef} ownerId={user.id} label="Share mock paper" />
      </div>
    );
  }

  return (
    <div className="mod-stack">
      <SuccessNote message={notice} />

      {detailLoading ? <Loading label="Loading course…" /> : null}
      {detailError ? <ErrorNote message={detailError} /> : null}

      <Panel className="mod-toolbar-panel">
        <div className="mod-actions mod-actions--between">
          <p className="mod-panel-sub">Your PYQ courses ({courses.length})</p>
          <div className="mod-actions" style={{ marginTop: 0 }}>
            <button
              type="button"
              className={showSyllabusForm ? "btn-ghost" : "btn-outline"}
              onClick={() => {
                setShowSyllabusForm((prev) => !prev);
                setShowForm(false);
                setSyllabusError(null);
              }}
            >
              {showSyllabusForm ? "Close syllabus" : "+ Upload syllabus"}
            </button>
            <button
              type="button"
              className={showForm ? "btn-ghost" : "btn-primary"}
              onClick={() => {
                setShowForm((prev) => !prev);
                setShowSyllabusForm(false);
                if (showForm) resetForm();
              }}
            >
              {showForm ? "Close form" : "+ Add PYQ paper"}
            </button>
          </div>
        </div>
      </Panel>

      {showSyllabusForm ? (
        <Panel title="Upload syllabus" subtitle="Upload a PDF, image, or text syllabus — or paste topics to tag PYQs against your syllabus.">
          <form onSubmit={handleSyllabusSubmit} noValidate>
            <div className="mod-field-row">
              <div className="field">
                <label className="field-label" htmlFor="syl-course-name">
                  Course name
                </label>
                <input
                  id="syl-course-name"
                  className="input"
                  type="text"
                  placeholder="e.g. Operating Systems"
                  value={syllabusCourse}
                  onChange={(e) => setSyllabusCourse(e.target.value)}
                  maxLength={120}
                  required
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="syl-course-code">
                  Course code
                </label>
                <input
                  id="syl-course-code"
                  className="input"
                  type="text"
                  placeholder="CSE301"
                  value={syllabusCode}
                  onChange={(e) => setSyllabusCode(e.target.value)}
                  maxLength={40}
                />
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="syl-file">
                Upload syllabus file (PDF, PNG, JPEG, WebP, TXT, MD — max 7 MB)
              </label>
              <input
                id="syl-file"
                className="input"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*,text/plain"
                onChange={(e) => void handleSyllabusFileChange(e)}
                disabled={syllabusSaving}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="syl-topics">
                Or paste topics (comma or newline separated)
              </label>
              <textarea
                id="syl-topics"
                className="input"
                rows={4}
                placeholder={"CPU Scheduling, Deadlocks\nMemory Management, Paging"}
                value={syllabusText}
                onChange={(e) => setSyllabusText(e.target.value)}
              />
            </div>
            <div aria-live="polite">
              <ErrorNote message={syllabusError} />
            </div>
            <div className="mod-actions">
              <button type="submit" className="btn-primary" disabled={syllabusSaving}>
                {syllabusSaving ? "Saving…" : "Save syllabus"}
              </button>
              <button type="button" className="btn-ghost" onClick={() => setShowSyllabusForm(false)} disabled={syllabusSaving}>
                Cancel
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      {showForm ? (
        <Panel title="Add a PYQ paper" subtitle="Upload a PDF, image, or text paper to auto-extract questions — or paste them manually below.">
          <form onSubmit={handleUpload} noValidate>
            <div className="mod-field-row">
              <div className="field">
                <label className="field-label" htmlFor="pyq-course-name">
                  Course name
                </label>
                <input
                  id="pyq-course-name"
                  className="input"
                  type="text"
                  placeholder="e.g. Operating Systems"
                  value={courseName}
                  onChange={(e) => setCourseName(e.target.value)}
                  maxLength={120}
                  required
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="pyq-course-code">
                  Course code
                </label>
                <input
                  id="pyq-course-code"
                  className="input"
                  type="text"
                  placeholder="CSE301"
                  value={courseCode}
                  onChange={(e) => setCourseCode(e.target.value)}
                  maxLength={40}
                />
              </div>
            </div>
            <div className="mod-field-row">
              <div className="field">
                <label className="field-label" htmlFor="pyq-year">
                  Year
                </label>
                <input
                  id="pyq-year"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  placeholder="2024"
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                  min={1990}
                  max={2100}
                  required
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="pyq-exam-type">
                  Exam type
                </label>
                <input
                  id="pyq-exam-type"
                  className="input"
                  type="text"
                  placeholder="final"
                  value={examType}
                  onChange={(e) => setExamType(e.target.value)}
                  maxLength={40}
                />
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="pyq-file-upload">
                Quick import from file (PDF, PNG, JPEG, WebP, TXT, MD — max 7 MB)
              </label>
              <input
                id="pyq-file-upload"
                className="input"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*,text/plain"
                onChange={(e) => void handlePaperFileChange(e)}
                disabled={uploadingFile || saving}
              />
              {uploadingFile ? <p className="mod-panel-sub">Extracting questions from file…</p> : null}
            </div>

            <h3 className="mod-subhead">Questions</h3>
            <ul className="mod-list">
              {drafts.map((draft, index) => (
                <li key={index} className="card panel-print mod-item">
                  <div className="field">
                    <label className="field-label" htmlFor={`pyq-q-${index}`}>
                      Question {index + 1}
                    </label>
                    <textarea
                      id={`pyq-q-${index}`}
                      className="input"
                      rows={2}
                      placeholder="Question text"
                      value={draft.question_text}
                      onChange={(e) => updateDraft(index, { question_text: e.target.value })}
                    />
                  </div>
                  <div className="mod-field-row">
                    <div className="field">
                      <label className="field-label" htmlFor={`pyq-m-${index}`}>
                        Marks
                      </label>
                      <input
                        id={`pyq-m-${index}`}
                        className="input"
                        type="number"
                        inputMode="numeric"
                        placeholder="10"
                        value={draft.marks}
                        onChange={(e) => updateDraft(index, { marks: e.target.value })}
                        min={1}
                      />
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor={`pyq-t-${index}`}>
                        Topic
                      </label>
                      <input
                        id={`pyq-t-${index}`}
                        className="input"
                        type="text"
                        placeholder="e.g. Scheduling"
                        value={draft.topic_name}
                        onChange={(e) => updateDraft(index, { topic_name: e.target.value })}
                      />
                    </div>
                  </div>
                  {drafts.length > 1 ? (
                    <div className="mod-actions">
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== index))}
                      >
                        Remove
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>

            <div className="mod-actions">
              <button
                type="button"
                className="btn-outline"
                onClick={() => setDrafts((prev) => [...prev, { ...EMPTY_DRAFT }])}
              >
                + Add another question
              </button>
            </div>

            <div aria-live="polite">
              <ErrorNote message={formError} />
            </div>

            <div className="mod-actions">
              <button type="submit" className="btn-primary" disabled={saving}>
                {saving ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Saving…
                  </>
                ) : (
                  "Upload paper"
                )}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setShowForm(false);
                  resetForm();
                }}
                disabled={saving}
              >
                Cancel
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      {courses.length === 0 ? (
        <Panel>
          <EmptyBlock icon="📚" title="No PYQ papers yet">
            <p>Add your first past exam paper — topic likelihood starts building as soon as one paper is in.</p>
          </EmptyBlock>
        </Panel>
      ) : (
        <ul className="mod-list">
          {courses.map((course) => (
            <li key={course.id} className="card panel-print mod-item">
              <div className="mod-item-head">
                <div>
                  <h3 className="mod-item-title">{course.name}</h3>
                  <p className="mod-panel-sub">
                    {course.code || "—"} · {course.papers} paper{course.papers === 1 ? "" : "s"} · {course.questions} question
                    {course.questions === 1 ? "" : "s"}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() => {
                    setDetailError(null);
                    setNotice(null);
                    void openCourse(course.id);
                  }}
                  disabled={detailLoading}
                >
                  {detailLoading ? (
                    <>
                      <span className="spinner" aria-hidden="true" /> Loading…
                    </>
                  ) : (
                    "Open course"
                  )}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
