"use client";

// PYQ Oracle — unified syllabus + multi-paper upload flow, OCR extraction,
// AI topic matching vs syllabus, collapsable "out of syllabus" question list,
// and likelihood scoring. Bookmarks stay in localStorage.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";

import {
  getPyqCourse,
  listPyqCourses,
  uploadPyqBatch,
  uploadPyqFile,
  type BatchPaperInput,
  type PyqBatchFailure,
  type PyqCourseDetail,
  type PyqCourseSummary,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, messageFrom, type ModuleViewProps } from "./_ui";

const BOOKMARKS_KEY = "campusgear_pyq_bookmarks";
const MAX_CLIENT_UPLOAD_BYTES = 7 * 1024 * 1024;
const MAX_PAPERS = 10;
const ACCEPT_FILES = ".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/png,image/jpeg,image/webp,text/*";
// Images are downscaled in the browser before upload: phone photos (3–8 MB)
// drop to a few hundred KB, keeping the request small and fast. This also
// keeps a multi-file batch under the API's request body limit.
const IMAGE_MAX_DIMENSION = 2000;
const IMAGE_COMPRESS_THRESHOLD_BYTES = 600 * 1024;
const MAX_BATCH_BYTES = 25 * 1024 * 1024;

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
    reader.onerror = reader.onabort = () => reject(new Error("Couldn't read that file."));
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

type FileDraft = {
  file: File | null;
  data_base64: string;
  preparing: boolean;
  error: string | null;
};

const EMPTY_FILE: FileDraft = { file: null, data_base64: "", preparing: false, error: null };

async function readUpload(raw: File): Promise<FileDraft> {
  try {
    const file = await prepareUploadFile(raw);
    if (!file.size || file.size > MAX_CLIENT_UPLOAD_BYTES) {
      return { ...EMPTY_FILE, error: "Files must be nonempty and at most 7 MiB each after compression." };
    }
    const name = file.name.trim();
    if (!name || [...name].length > 200) {
      return { ...EMPTY_FILE, error: "Use a file name between 1 and 200 characters." };
    }
    const data_base64 = await fileToBase64(file);
    if (data_base64) return { ...EMPTY_FILE, file, data_base64 };
  } catch {
    // A failed replacement must never fall back to the last readable file.
  }
  return { ...EMPTY_FILE, error: "Couldn't read that file." };
}

type PaperDraft = {
  id: number;
  upload: FileDraft;
  failure?: string;
  title: string;
  year: string;
  exam_type: string;
};

const EMPTY_PAPER: PaperDraft = { id: 0, upload: EMPTY_FILE, title: "", year: "", exam_type: "final" };

function paperInputs(papers: PaperDraft[]): BatchPaperInput[] | string {
  if (!papers.length || papers.length > MAX_PAPERS) return `Upload 1 to ${MAX_PAPERS} papers.`;
  const inputs: BatchPaperInput[] = [];
  for (const [index, paper] of papers.entries()) {
    const { file, data_base64 } = paper.upload;
    const label = `Paper ${index + 1}`;
    if (!file || !data_base64) return `${label}: choose a readable file or remove this paper.`;
    const title = paper.title.trim() || file.name.trim();
    const exam_type = paper.exam_type.trim() || "final";
    const yearText = paper.year.trim();
    const year = yearText ? Number(yearText) : undefined;
    if ([...title].length > 200) return `${label}: limit the title to 200 characters.`;
    if ([...exam_type].length > 40) return `${label}: limit the exam type to 40 characters.`;
    if (year !== undefined && (!/^\d+$/.test(yearText) || (year !== 0 && (year < 1950 || year > 2100)))) {
      return `${label}: enter a year from 1950 to 2100, enter 0 or leave it blank.`;
    }
    inputs.push({ file_name: file.name.trim(), content_type: file.type || undefined, data_base64, title, year, exam_type });
  }
  return inputs;
}

const FAILURE_MESSAGES: Record<PyqBatchFailure["reason"], string> = {
  no_content: "No readable questions found. Try a clearer file.",
  timeout: "The reader timed out. Try again.",
  provider_unavailable: "The reader is temporarily unavailable. Try again in a minute.",
};

async function retryPapers(token: string, course: PyqCourseDetail["course"], inputs: BatchPaperInput[]) {
  const errors = new Map<number, string>();
  let questions = 0;
  // The single-file endpoint finds the saved syllabus by course name, not ID.
  for (const [index, input] of inputs.entries()) {
    try {
      const result = await uploadPyqFile(token, {
        course_name: course.name,
        course_code: course.code || undefined,
        ...input,
      });
      questions += result.questions_added;
    } catch (err) {
      errors.set(index, messageFrom(err, "Couldn't upload this paper. Try again."));
    }
  }
  return {
    course_id: course.id,
    papers_created: inputs.length - errors.size,
    questions_added: questions,
    topics_created: 0,
    errors,
  };
}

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
  const [retryCourse, setRetryCourse] = useState<PyqCourseDetail["course"] | null>(null);
  const [syllabus, setSyllabus] = useState<FileDraft>(EMPTY_FILE);
  const [papers, setPapers] = useState<PaperDraft[]>([EMPTY_PAPER]);
  const nextPaperId = useRef(1);
  const preparing = syllabus.preparing || papers.some((paper) => paper.upload.preparing);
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

  function closeBatchForm() {
    setShowBatchForm(false);
    setCourseName("");
    setCourseCode("");
    setRetryCourse(null);
    setSyllabus(EMPTY_FILE);
    setPapers([EMPTY_PAPER]);
    setBatchError(null);
    setNotice(null);
  }

  function cancelBatchForm() {
    closeBatchForm();
    // Refresh only on leaving retry mode: a library error must not hide unsaved drafts.
    if (retryCourse) void loadCourses();
  }

  function addPaper() {
    const id = nextPaperId.current++;
    setPapers((prev) => prev.length < MAX_PAPERS ? [...prev, { ...EMPTY_PAPER, id }] : prev);
  }

  function removePaper(id: number) {
    setPapers((prev) => prev.filter((paper) => paper.id !== id));
    setBatchError(null);
  }

  function updatePaperField(id: number, patch: Partial<PaperDraft>) {
    setPapers((prev) => prev.map((paper) => paper.id === id ? { ...paper, ...patch } : paper));
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>, paper?: PaperDraft) {
    const raw = event.target.files?.[0];
    event.target.value = "";
    if (!raw) return;
    setBatchError(null);
    // Each selection owns a distinct pending object. Replace, remove and reset
    // all detach it, so an older read cannot write to a newer draft.
    const pending = { ...EMPTY_FILE, preparing: true };
    if (!paper) {
      setSyllabus(pending);
      const upload = await readUpload(raw);
      setSyllabus((current) => current === pending ? upload : current);
      return;
    }
    const title = paper.title === paper.upload.file?.name ? "" : paper.title;
    updatePaperField(paper.id, { upload: pending, title, failure: undefined });
    const upload = await readUpload(raw);
    setPapers((prev) => prev.map((draft) => draft.upload === pending
      ? { ...draft, upload, title: draft.title || upload.file?.name || "" }
      : draft));
  }

  async function handleBatchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (batchSaving || preparing || detailLoading) return;

    const name = retryCourse?.name ?? courseName.trim();
    const code = retryCourse?.code ?? courseCode.trim();
    if (!name || [...name].length > 120) {
      setBatchError("Enter a course name between 1 and 120 characters.");
      return;
    }
    if ([...code].length > 32) {
      setBatchError("Limit the course code to 32 characters.");
      return;
    }
    const inputs = paperInputs(papers);
    if (typeof inputs === "string") {
      setBatchError(inputs);
      return;
    }

    setBatchSaving(true);
    setBatchError(null);
    setNotice(null);
    try {
      let result;
      if (retryCourse) {
        result = await retryPapers(token, retryCourse, inputs);
      } else {
        if (!syllabus.file || !syllabus.data_base64) {
          setBatchError("Upload a readable syllabus file (PDF, image, or text).");
          return;
        }
        const request = {
          course_name: name,
          course_code: code || undefined,
          papers: inputs,
          syllabus_file_name: syllabus.file.name.trim(),
          syllabus_content_type: syllabus.file.type || undefined,
          syllabus_data_base64: syllabus.data_base64,
        };
        // Base64 is unescaped ASCII. Only encode the metadata to avoid copying the files twice.
        const base64Bytes = inputs.reduce((sum, p) => sum + p.data_base64.length, syllabus.data_base64.length);
        const metadata = JSON.stringify(request, (key, value) => key.endsWith("data_base64") ? "" : value);
        if (base64Bytes + new TextEncoder().encode(metadata).length > MAX_BATCH_BYTES) {
          setBatchError("This upload exceeds 25 MiB after encoding. Remove a paper or upload smaller files.");
          return;
        }
        const batch = await uploadPyqBatch(token, request);
        const errors = new Map<number, string>();
        for (const { index, reason } of batch.failures ?? []) {
          errors.set(index, FAILURE_MESSAGES[reason] ?? "Couldn't read this paper. Try again.");
        }
        result = { ...batch, errors };
      }

      const { course_id, papers_created, questions_added, topics_created, errors } = result;
      const counts = `${papers_created} paper${papers_created === 1 ? "" : "s"}, ` +
        `${questions_added} question${questions_added === 1 ? "" : "s"}` +
        (topics_created ? `, ${topics_created} new topic${topics_created === 1 ? "" : "s"}` : "");
      if (errors.size) {
        // Batch indices refer to the original request, even when filenames repeat.
        setPapers(papers.flatMap((paper, index) =>
          errors.has(index) ? [{ ...paper, failure: errors.get(index) }] : []));
        setRetryCourse({ id: course_id, name, code });
        setSyllabus(EMPTY_FILE);
        const failed = `${errors.size} paper${errors.size === 1 ? "" : "s"} failed.`;
        if (papers_created) setNotice(`Saved ${counts}. ${failed}`);
        else setBatchError(failed);
        return;
      }

      closeBatchForm();
      setNotice(`${retryCourse ? "Retry" : "Batch upload"} complete — ${counts}.`);
      await loadCourses();
      await openCourse(course_id);
    } catch (err) {
      setBatchError(messageFrom(err, "Batch upload failed. Try again."));
    } finally {
      setBatchSaving(false);
    }
  }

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
    const paperId = detail.papers[0]?.id?.trim();
    const outOfSyllabusQuestions = detail.questions.filter(
      (q) => q.out_of_syllabus,
    );
    const syllabusQuestions = detail.questions.filter(
      (q) => !q.out_of_syllabus,
    );
    const shownQuestions = syllabusQuestions.slice(0, 20);
    const remaining = syllabusQuestions.length - shownQuestions.length;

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
          {remaining > 0 ? (
            <p className="muted">…and {remaining} more syllabus-tagged question{remaining === 1 ? "" : "s"}</p>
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

        {paperId ? (
          <ShareBlock shareType="mock_paper" refId={paperId} ownerId={user.id} label="Share mock paper" />
        ) : null}
      </div>
    );
  }

  return (
    <div className="mod-stack">
      {retryCourse ? (
        <p className="mod-panel-sub" role="status">{notice}</p>
      ) : <SuccessNote message={notice} />}

      {detailLoading ? <Loading label="Loading course…" /> : null}
      {detailError ? <ErrorNote message={detailError} /> : null}

      <Panel className="mod-toolbar-panel">
        <div className="mod-actions mod-actions--between">
          <p className="mod-panel-sub">
            {retryCourse ? `Saved course: ${retryCourse.name}` : `Your PYQ courses (${courses.length})`}
          </p>
          <div className="mod-actions" style={{ marginTop: 0 }}>
            <button
              type="button"
              className={showBatchForm ? "btn-ghost" : "btn-primary"}
              disabled={batchSaving || detailLoading}
              onClick={showBatchForm ? cancelBatchForm : () => {
                setNotice(null);
                setShowBatchForm(true);
              }}
            >
              {showBatchForm ? "Close upload" : "+ Upload syllabus + papers"}
            </button>
          </div>
        </div>
      </Panel>

      {showBatchForm ? (
        <Panel
          title={retryCourse ? "Retry failed papers" : "Upload syllabus + papers"}
          subtitle={retryCourse
            ? "Your syllabus and accepted papers are saved. Retry the remaining files or replace them below."
            : "Upload one syllabus file and multiple past-paper files in one go. Questions are matched to your syllabus topics automatically."}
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
                  value={retryCourse?.name ?? courseName}
                  onChange={(e) => setCourseName(e.target.value)}
                  maxLength={120}
                  disabled={batchSaving || !!retryCourse}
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
                  value={retryCourse?.code ?? courseCode}
                  onChange={(e) => setCourseCode(e.target.value)}
                  maxLength={32}
                  disabled={batchSaving || !!retryCourse}
                />
              </div>
            </div>

            {!retryCourse && (
              <div className="field">
                <label className="field-label" htmlFor="batch-syllabus-file">
                  Syllabus file (PDF, PNG, JPEG, WebP, TXT, MD, CSV — max 7 MiB) *
                </label>
                <input
                  id="batch-syllabus-file"
                  className="input"
                  type="file"
                  accept={ACCEPT_FILES}
                  onChange={(e) => void handleFileChange(e)}
                  disabled={batchSaving}
                  required
                />
                {syllabus.file && (
                  <p className="mod-panel-sub">
                    {syllabus.file.name} · {(syllabus.file.size / 1024).toFixed(1)} KB
                  </p>
                )}
                <div aria-live="polite">
                  <ErrorNote message={syllabus.error} />
                </div>
              </div>
            )}

            <h3 className="mod-subhead">Past-paper files</h3>
            <p className="mod-panel-sub">
              {retryCourse ? "Only the papers below will be sent, up to 7 MiB each." :
                `Upload 1–${MAX_PAPERS} past-paper files, up to 7 MiB each. Questions are matched to your syllabus topics.`}
            </p>
            <ul className="mod-list">
              {papers.map((paper, index) => (
                <li key={paper.id} className="card panel-print mod-item">
                  <div className="field">
                    <label className="field-label" htmlFor={`batch-paper-${index}`}>
                      Paper {index + 1} file *
                    </label>
                    <input
                      id={`batch-paper-${index}`}
                      className="input"
                      type="file"
                      accept={ACCEPT_FILES}
                      onChange={(e) => void handleFileChange(e, paper)}
                      disabled={batchSaving}
                    />
                    {paper.upload.file && (
                      <p className="mod-panel-sub">
                        {paper.upload.file.name} · {(paper.upload.file.size / 1024).toFixed(1)} KB
                      </p>
                    )}
                    <ErrorNote message={paper.failure ?? paper.upload.error} />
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
                        placeholder={paper.upload.file?.name || "untitled"}
                        value={paper.title}
                        onChange={(e) => updatePaperField(paper.id, { title: e.target.value })}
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
                        type="text"
                        inputMode="numeric"
                        placeholder="2024"
                        value={paper.year}
                        onChange={(e) => updatePaperField(paper.id, { year: e.target.value })}
                        disabled={batchSaving}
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
                        onChange={(e) => updatePaperField(paper.id, { exam_type: e.target.value })}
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
                        onClick={() => removePaper(paper.id)}
                        disabled={batchSaving}
                      >
                        Remove paper
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>

            {!retryCourse && (
              <div className="mod-actions">
                <button
                  type="button"
                  className="btn-outline"
                  onClick={addPaper}
                  disabled={batchSaving || papers.length >= MAX_PAPERS}
                >
                  + Add another paper
                </button>
              </div>
            )}

            <div aria-live="polite">
              {preparing && <p className="mod-panel-sub">Preparing files…</p>}
              <ErrorNote message={batchError} />
            </div>

            <div className="mod-actions">
              <button type="submit" className="btn-primary" disabled={batchSaving || preparing || detailLoading}>
                {batchSaving ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Processing…
                  </>
                ) : retryCourse ? "Retry failed papers" : "Upload syllabus + papers"}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={cancelBatchForm}
                disabled={batchSaving}
              >
                Cancel
              </button>
            </div>
            {batchSaving ? (
              <p className="mod-panel-sub">
                {retryCourse ? "Retrying one paper at a time…" :
                  "Reading your files and matching questions to the syllabus — this can take up to a minute."}
              </p>
            ) : null}
          </form>
        </Panel>
      ) : null}

      {retryCourse ? null : courses.length === 0 ? (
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
                  disabled={detailLoading || batchSaving}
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
