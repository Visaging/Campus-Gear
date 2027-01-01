"use client";

// PYQ Oracle — unified syllabus + multi-paper upload flow, OCR extraction,
// AI topic matching vs syllabus, collapsable "out of syllabus" question list,
// and likelihood scoring. Bookmarks stay in localStorage.

import {
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";

import {
  getPyqCourse,
  listPyqCourses,
  uploadPyqBatch,
  type PyqBatchResult,
  type PyqCourseDetail,
  type PyqCourseSummary,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, messageFrom, type ModuleViewProps } from "./_ui";

const BOOKMARKS_KEY = "campusgear_pyq_bookmarks";
const MAX_CLIENT_UPLOAD_BYTES = 7 * 1024 * 1024;
// Images are downscaled in the browser before upload: phone photos (3–8 MB)
// drop to a few hundred KB, keeping the request small and fast. This also
// keeps a multi-file batch under the API's request body limit.
const IMAGE_MAX_DIMENSION = 2000;
const IMAGE_COMPRESS_THRESHOLD_BYTES = 600 * 1024;
// Base64 payload budget for one batch upload (JSON body limit on the API is 25 MB).
const MAX_TOTAL_PAYLOAD_CHARS = 20 * 1024 * 1024;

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

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Couldn't read that image."));
    };
    img.src = url;
  });
}

/**
 * Downscale/compress image uploads in the browser; PDFs and text files pass
 * through untouched. Falls back to the original file whenever compression
 * fails or would not make the file smaller.
 */
async function prepareUploadFile(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  try {
    const img = await loadImageElement(file);
    const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
    if (maxDim <= IMAGE_MAX_DIMENSION && file.size <= IMAGE_COMPRESS_THRESHOLD_BYTES) {
      return file;
    }
    const scale = Math.min(1, IMAGE_MAX_DIMENSION / maxDim);
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    // White backdrop so transparent PNGs don't turn black when re-encoded as JPEG.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.85),
    );
    if (!blob || blob.size >= file.size) return file;
    const baseName = file.name.replace(/\.[^.]+$/, "") || "upload";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

type PaperDraft = {
  file: File | null;
  data_base64: string;
  title: string;
  year: string;
  exam_type: string;
  error: string | null;
};

const EMPTY_PAPER: PaperDraft = {
  file: null,
  data_base64: "",
  title: "",
  year: "",
  exam_type: "final",
  error: null,
};

export default function PyqOracle({ token, user }: ModuleViewProps) {
  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detail, setDetail] = useState<PyqCourseDetail | null>(null);
  const [bookmarked, setBookmarked] = useState<Set<string>>(new Set());
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Unified batch upload form state
  const [showBatchForm, setShowBatchForm] = useState(false);
  const [courseName, setCourseName] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [syllabusFile, setSyllabusFile] = useState<File | null>(null);
  const [syllabusData, setSyllabusData] = useState<string>("");
  const [syllabusFileError, setSyllabusFileError] = useState<string | null>(null);
  const [papers, setPapers] = useState<PaperDraft[]>([{ ...EMPTY_PAPER }]);
  const [batchSaving, setBatchSaving] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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

  const resetBatchForm = useCallback(() => {
    setCourseName("");
    setCourseCode("");
    setSyllabusFile(null);
    setSyllabusData("");
    setSyllabusFileError(null);
    setPapers([{ ...EMPTY_PAPER }]);
    setBatchError(null);
  }, []);

  const addPaper = useCallback(() => {
    setPapers((prev) => [...prev, { ...EMPTY_PAPER }]);
  }, []);

  const removePaper = useCallback((index: number) => {
    setPapers((prev) => prev.filter((_, i) => i !== index));
    if (papers.length === 1) {
      setPapers([{ ...EMPTY_PAPER }]);
    }
  }, [papers.length]);

  const updatePaperField = useCallback(
    (index: number, patch: Partial<PaperDraft>) => {
      setPapers((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
    },
    [],
  );

  const handleSyllabusFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const raw = event.target.files?.[0];
      event.target.value = "";
      if (!raw) return;
      // Large photos are fine — they get downscaled below. Only non-image
      // files (PDF/text) are held to the raw 7 MB limit up front.
      if (!raw.type.startsWith("image/") && raw.size > MAX_CLIENT_UPLOAD_BYTES) {
        setSyllabusFileError("File exceeds the 7 MB limit.");
        setSyllabusFile(null);
        setSyllabusData("");
        return;
      }
      setSyllabusFileError(null);
      try {
        const file = await prepareUploadFile(raw);
        if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
          setSyllabusFileError("File exceeds the 7 MB limit even after compression.");
          setSyllabusFile(null);
          setSyllabusData("");
          return;
        }
        const data_base64 = await fileToBase64(file);
        setSyllabusFile(file);
        setSyllabusData(data_base64);
      } catch {
        setSyllabusFileError("Couldn't read that file.");
      }
    },
    [],
  );

  const handlePaperFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>, index: number) => {
      const raw = event.target.files?.[0];
      event.target.value = "";
      if (!raw) return;
      // Large photos are fine — they get downscaled below. Only non-image
      // files (PDF/text) are held to the raw 7 MB limit up front.
      if (!raw.type.startsWith("image/") && raw.size > MAX_CLIENT_UPLOAD_BYTES) {
        updatePaperField(index, { error: "File exceeds the 7 MB limit.", file: null, data_base64: "" });
        return;
      }
      try {
        const file = await prepareUploadFile(raw);
        if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
          updatePaperField(index, {
            error: "File exceeds the 7 MB limit even after compression.",
            file: null,
            data_base64: "",
          });
          return;
        }
        const data_base64 = await fileToBase64(file);
        updatePaperField(index, {
          file,
          data_base64,
          error: null,
          title: file.name || "",
        });
      } catch {
        updatePaperField(index, { error: "Couldn't read that file.", file: null, data_base64: "" });
      }
    },
    [updatePaperField],
  );

  const handleBatchSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (batchSaving) return;

      const name = courseName.trim();
      if (!name) {
        setBatchError("Enter the course name.");
        return;
      }
      if (!syllabusFile) {
        setBatchError("Upload a syllabus file (PDF, image, or text).");
        return;
      }
      if (!syllabusData) {
        setBatchError("Syllabus file could not be read.");
        return;
      }

      const validPapers = papers.filter((p) => p.file && p.data_base64);
      if (validPapers.length === 0) {
        setBatchError("Upload at least one paper file.");
        return;
      }

      // Guard against requests the API would reject mid-upload (connection
      // reset → opaque "can't reach server" error in the browser).
      const payloadChars =
        syllabusData.length +
        validPapers.reduce((sum, p) => sum + p.data_base64.length, 0);
      if (payloadChars > MAX_TOTAL_PAYLOAD_CHARS) {
        setBatchError(
          "This upload is too large (max ~15 MB of files total). Remove a paper or upload smaller files.",
        );
        return;
      }

      setBatchSaving(true);
      setBatchError(null);
      setNotice(null);
      try {
        const res = await uploadPyqBatch(token, {
          course_name: name,
          course_code: courseCode.trim() || undefined,
          papers: validPapers.map((p) => ({
            file_name: p.file!.name,
            content_type: p.file!.type || undefined,
            data_base64: p.data_base64,
            title: p.title.trim() || p.file!.name,
            year: Number(p.year.trim()) || undefined,
            exam_type: p.exam_type.trim() || "final",
          })),
          year: undefined,
          syllabus_file_name: syllabusFile.name,
          syllabus_content_type: syllabusFile.type || undefined,
          syllabus_data_base64: syllabusData,
        });

        setShowBatchForm(false);
        resetBatchForm();
        setNotice(
          `Batch upload complete — ${res.papers_created} paper${res.papers_created === 1 ? "" : "s"}` +
            `, ${res.questions_added} question${res.questions_added === 1 ? "" : "s"}` +
            (res.topics_created > 0 ? `, ${res.topics_created} new topic${res.topics_created === 1 ? "" : "s"}` : "") +
            ".",
        );
        await loadCourses();
        setDetail(null);
        await openCourse(res.course_id);
      } catch (err) {
        setBatchError(messageFrom(err, "Batch upload failed. Try again."));
      } finally {
        setBatchSaving(false);
      }
    },
    [
      batchSaving,
      courseCode,
      courseName,
      loadCourses,
      openCourse,
      papers,
      resetBatchForm,
      syllabusData,
      syllabusFile,
      token,
    ],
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

    const outOfSyllabusQuestions = detail.questions.filter(
      (q) => q.out_of_syllabus,
    );
    const syllabusQuestions = detail.questions.filter(
      (q) => !q.out_of_syllabus,
    );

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

        <Panel
          title={detail.course.name}
          subtitle={`${detail.course.code || "—"} · ${detail.papers.length} paper${detail.papers.length === 1 ? "" : "s"} · ${detail.questions.length} question${detail.questions.length === 1 ? "" : "s"}`}
        >
          <h3 className="mod-subhead">Topic likelihood</h3>
          {detail.topics.filter((t) => t.question_count > 0).length === 0 ? (
            <EmptyBlock title="No topics tagged yet." />
          ) : (
            <ul className="mod-list">
              {detail.topics
                .filter((t) => t.question_count > 0)
                .map((topic) => {
                const pct = Math.max(0, Math.min(100, Math.round(topic.likelihood * 100)));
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
          {syllabusQuestions.length === 0 ? (
            <p className="muted">No syllabus-tagged questions yet.</p>
          ) : (
            <ol className="mod-list mod-numbered">
              {shownQuestions
                .filter((q) => !q.out_of_syllabus)
                .map((question) => (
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
          {syllabusQuestions.length > shownQuestions.length ? (
            <p className="muted">…and more syllabus-tagged questions</p>
          ) : null}
        </Panel>

        {/* Out-of-syllabus questions — collapsable */}
        {outOfSyllabusQuestions.length > 0 ? (
          <details className="panel panel-print mod-item" open={false}>
            <summary className="mod-item-head">
              <h3 className="mod-item-title">Out of syllabus</h3>
              <span className="badge">{outOfSyllabusQuestions.length}</span>
            </summary>
            <p className="mod-panel-sub">
              These questions did not match any syllabus topic. Review them separately — they
              are less likely to appear based on your syllabus coverage.
            </p>
            <ol className="mod-list mod-numbered">
              {outOfSyllabusQuestions.map((question) => (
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
          </details>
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
              className={showBatchForm ? "btn-ghost" : "btn-primary"}
              onClick={() => {
                setShowBatchForm((prev) => !prev);
                if (showBatchForm) resetBatchForm();
              }}
            >
              {showBatchForm ? "Close upload" : "+ Upload syllabus + papers"}
            </button>
          </div>
        </div>
      </Panel>

      {showBatchForm ? (
        <Panel
          title="Upload syllabus + papers"
          subtitle="Upload one syllabus file and multiple past-paper files in one go. Questions are matched to your syllabus topics automatically."
        >
          <form onSubmit={handleBatchSubmit} noValidate>
            <div className="mod-field-row">
              <div className="field">
                <label className="field-label" htmlFor="batch-course-name">Course name</label>
                <input
                  id="batch-course-name"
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
                <label className="field-label" htmlFor="batch-course-code">Course code</label>
                <input
                  id="batch-course-code"
                  className="input"
                  type="text"
                  placeholder="CSE301"
                  value={courseCode}
                  onChange={(e) => setCourseCode(e.target.value)}
                  maxLength={40}
                />
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="batch-syllabus-file">
                Syllabus file (PDF, PNG, JPEG, WebP, TXT, MD — max 7 MB) *
              </label>
              <input
                id="batch-syllabus-file"
                className="input"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*,text/plain"
                onChange={(e) => void handleSyllabusFileChange(e)}
                disabled={batchSaving}
                required
              />
              {syllabusFile && (
                <p className="mod-panel-sub">
                  {syllabusFile.name} · {(syllabusFile.size / 1024).toFixed(1)} KB
                </p>
              )}
              <div aria-live="polite">
                <ErrorNote message={syllabusFileError} />
              </div>
            </div>

            <h3 className="mod-subhead">Past-paper files</h3>
            <p className="mod-panel-sub">
              Upload one or more past-paper files. Each file is parsed for questions and
              matched to your syllabus topics.
            </p>
            <ul className="mod-list">
              {papers.map((paper, index) => (
                <li key={index} className="card panel-print mod-item">
                  <div className="field">
                    <label className="field-label" htmlFor={`batch-paper-${index}`}>
                      Paper {index + 1} file *
                    </label>
                    <input
                      id={`batch-paper-${index}`}
                      className="input"
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*,text/plain"
                      onChange={(e) => void handlePaperFileChange(e, index)}
                      disabled={batchSaving}
                    />
                    {paper.file && (
                      <p className="mod-panel-sub">
                        {paper.file.name} · {(paper.file.size / 1024).toFixed(1)} KB
                      </p>
                    )}
                    {paper.error && <ErrorNote message={paper.error} />}
                  </div>
                  <div className="mod-field-row">
                    <div className="field">
                      <label className="field-label" htmlFor={`batch-paper-title-${index}`}>
                        Title (optional)
                      </label>
                      <input
                        id={`batch-paper-title-${index}`}
                        className="input"
                        type="text"
                        placeholder={paper.file?.name || "untitled"}
                        value={paper.title}
                        onChange={(e) => updatePaperField(index, { title: e.target.value })}
                        disabled={batchSaving}
                        maxLength={200}
                      />
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor={`batch-paper-year-${index}`}>
                        Year (optional)
                      </label>
                      <input
                        id={`batch-paper-year-${index}`}
                        className="input"
                        type="number"
                        inputMode="numeric"
                        placeholder="2024"
                        value={paper.year}
                        onChange={(e) => updatePaperField(index, { year: e.target.value })}
                        disabled={batchSaving}
                        min={1950}
                        max={2100}
                      />
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor={`batch-paper-exam-${index}`}>
                        Exam type
                      </label>
                      <input
                        id={`batch-paper-exam-${index}`}
                        className="input"
                        type="text"
                        placeholder="final"
                        value={paper.exam_type}
                        onChange={(e) => updatePaperField(index, { exam_type: e.target.value })}
                        disabled={batchSaving}
                        maxLength={40}
                      />
                    </div>
                  </div>
                  {papers.length > 1 ? (
                    <div className="mod-actions">
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => removePaper(index)}
                        disabled={batchSaving}
                      >
                        Remove paper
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
                onClick={addPaper}
                disabled={batchSaving}
              >
                + Add another paper
              </button>
            </div>

            <div aria-live="polite">
              <ErrorNote message={batchError} />
            </div>

            <div className="mod-actions">
              <button type="submit" className="btn-primary" disabled={batchSaving}>
                {batchSaving ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Processing…
                  </>
                ) : (
                  "Upload syllabus + papers"
                )}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setShowBatchForm(false);
                  resetBatchForm();
                }}
                disabled={batchSaving}
              >
                Cancel
              </button>
            </div>
            {batchSaving ? (
              <p className="mod-panel-sub">
                Reading your files and matching questions to the syllabus — this can take up to a minute.
              </p>
            ) : null}
          </form>
        </Panel>
      ) : null}

      {courses.length === 0 ? (
        <Panel>
          <EmptyBlock icon="📚" title="No PYQ papers yet">
            <p>
              Add your first past exam paper — topic likelihood starts building as soon as one
              paper is in. Use "Upload syllabus + papers" to get started in one step.
            </p>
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
                    {course.code || "—"} · {course.papers} paper{course.papers === 1 ? "" : "s"} ·
                    {course.questions} question{course.questions === 1 ? "" : "s"}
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
