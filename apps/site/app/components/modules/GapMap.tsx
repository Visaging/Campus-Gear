"use client";

// GapMap — enter internal marks per topic; get weak spots and a fix plan.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  gapFromPortal,
  getGapReport,
  getPyqCourse,
  listPyqCourses,
  submitGapMarks,
  type GapReport,
  type PyqCourseSummary,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, messageFrom, type ModuleViewProps } from "./_ui";

type MarkRow = { topic_name: string; marks: string; max_marks: string };

export default function GapMap({ token, user }: ModuleViewProps) {
  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [courseId, setCourseId] = useState("");
  const [rows, setRows] = useState<MarkRow[]>([{ topic_name: "", marks: "", max_marks: "20" }]);
  const [seeding, setSeeding] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [report, setReport] = useState<GapReport | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [reportLoading, setReportLoading] = useState(false);
  const [portalLoading, setPortalLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listPyqCourses(token);
      setCourses(res.courses);
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your courses."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
    void (async () => {
      try {
        const latest = await getGapReport(token);
        setReport(latest);
        if (latest.course_id) setCourseId((prev) => prev || latest.course_id);
      } catch {
        // No saved report yet — user can auto-analyze from CUIMS.
      }
    })();
  }, [load, token]);

  const handlePickCourse = useCallback(
    async (nextCourseId: string) => {
      setCourseId(nextCourseId);
      setRowError(null);
      setNotice(null);
      if (!nextCourseId) {
        setRows([{ topic_name: "", marks: "", max_marks: "20" }]);
        return;
      }
      setSeeding(true);
      try {
        const detail = await getPyqCourse(token, nextCourseId);
        const topics = detail.topics.filter((t) => t.topic_name.trim().length > 0);
        if (topics.length > 0) {
          setRows(topics.map((t) => ({ topic_name: t.topic_name, marks: "", max_marks: "20" })));
        } else {
          setRows([{ topic_name: "", marks: "", max_marks: "20" }]);
        }
      } catch (err) {
        setRowError(messageFrom(err, "Couldn't load topics for that course."));
        setRows([{ topic_name: "", marks: "", max_marks: "20" }]);
      } finally {
        setSeeding(false);
      }
    },
    [token],
  );

  const handleLoadLatest = useCallback(async () => {
    if (reportLoading) return;
    setReportLoading(true);
    setReportError(null);
    setNotice(null);
    try {
      const latest = await getGapReport(token);
      setReport(latest);
      if (latest.course_id) setCourseId((prev) => prev || latest.course_id);
    } catch (err) {
      setReportError(messageFrom(err, "No gap report found yet — enter marks for a course first."));
    } finally {
      setReportLoading(false);
    }
  }, [reportLoading, token]);

  const handleFromPortal = useCallback(async () => {
    if (portalLoading) return;
    setPortalLoading(true);
    setReportError(null);
    setNotice(null);
    try {
      const res = await gapFromPortal(token);
      setReport(res);
      if (res.course_id) setCourseId(res.course_id);
      setNotice(`Synced marks from CUIMS snapshot — ${res.weak_topics.length} weak topic${res.weak_topics.length === 1 ? "" : "s"} found.`);
    } catch (err) {
      setReportError(messageFrom(err, "Couldn't read marks from your CUIMS snapshot. Sync your portal first."));
    } finally {
      setPortalLoading(false);
    }
  }, [portalLoading, token]);

  const updateRow = (index: number, patch: Partial<MarkRow>) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (submitting) return;
      if (!courseId) {
        setRowError("Pick a course first.");
        return;
      }
      const topics: { topic_name: string; marks: number; max_marks: number }[] = [];
      for (const row of rows) {
        const name = row.topic_name.trim();
        const marks = Number.parseFloat(row.marks);
        const maxMarks = Number.parseFloat(row.max_marks);
        if (!name) continue;
        if (!Number.isFinite(marks) || marks < 0) {
          setRowError("Enter your marks scored for every topic.");
          return;
        }
        if (!Number.isFinite(maxMarks) || maxMarks <= 0) {
          setRowError("Out-of marks must be greater than zero.");
          return;
        }
        topics.push({ topic_name: name, marks, max_marks: maxMarks });
      }
      if (topics.length === 0) {
        setRowError("Add at least one topic with marks.");
        return;
      }
      setSubmitting(true);
      setRowError(null);
      setNotice(null);
      setReportError(null);
      try {
        const res = await submitGapMarks(token, courseId, topics);
        setReport(res);
        setNotice(`Gap report ready — ${res.weak_topics.length} weak topic${res.weak_topics.length === 1 ? "" : "s"} spotted.`);
      } catch (err) {
        setRowError(messageFrom(err, "Couldn't build your gap report. Try again."));
      } finally {
        setSubmitting(false);
      }
    },
    [courseId, rows, submitting, token],
  );

  if (loading) return <Loading label="Loading GapMap…" />;

  if (error) {
    return (
      <Panel title="GapMap">
        <ErrorNote message={error} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  const shareRef = report?.report_id ?? "";

  return (
    <div className="mod-stack">
      <Panel title="Gap reports">
        <div className="mod-actions">
          <button type="button" className="btn-primary" onClick={() => void handleFromPortal()} disabled={portalLoading}>
            {portalLoading ? (
              <>
                <span className="spinner" aria-hidden="true" /> Analyzing portal…
              </>
            ) : (
              "Auto-analyze from CUIMS"
            )}
          </button>
          <button type="button" className="btn-outline" onClick={() => void handleLoadLatest()} disabled={reportLoading}>
            {reportLoading ? (
              <>
                <span className="spinner" aria-hidden="true" /> Loading…
              </>
            ) : (
              "Load latest report"
            )}
          </button>
        </div>
        <SuccessNote message={notice} />
        <ErrorNote message={reportError} />
      </Panel>

      <details className="card mod-item">
        <summary className="mod-item-title" style={{ cursor: "pointer" }}>
          Manual fallback: enter marks by course/topic
        </summary>
        <div className="mod-stack" style={{ marginTop: "1rem" }}>
          <Panel title="1. Pick a course" subtitle="Topics come from the PYQ papers you've uploaded.">
            {courses.length === 0 ? (
              <EmptyBlock icon="🗺️" title="No courses yet">
                <p>
                  No courses yet — add a PYQ paper in PYQ Oracle first, then come back to enter marks.
                </p>
              </EmptyBlock>
            ) : (
              <ul className="mod-list">
                {courses.map((course) => {
                  const selected = courseId === course.id;
                  return (
                    <li key={course.id}>
                      <button
                        type="button"
                        className={`mod-pick${selected ? " mod-pick--on" : ""}`}
                        aria-pressed={selected}
                        onClick={() => void handlePickCourse(course.id)}
                        disabled={seeding || submitting}
                      >
                        <span className="mod-pick-title">{course.name}</span>
                        <span className="mod-pick-sub">
                          {course.code || "—"} · {course.papers} paper{course.papers === 1 ? "" : "s"} · {course.questions} question
                          {course.questions === 1 ? "" : "s"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel title="2. Enter your internal marks" subtitle="Marks scored out of the maximum for each topic.">
            <form onSubmit={handleSubmit} noValidate>
              <ul className="mod-list">
                {rows.map((row, index) => (
                  <li key={index} className="card panel-print mod-item">
                    <div className="mod-field-row mod-field-row--marks">
                      <div className="field">
                        <label className="field-label" htmlFor={`gap-topic-${index}`}>
                          Topic
                        </label>
                        <input
                          id={`gap-topic-${index}`}
                          className="input"
                          type="text"
                          placeholder="e.g. Scheduling"
                          value={row.topic_name}
                          onChange={(e) => updateRow(index, { topic_name: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor={`gap-marks-${index}`}>
                          Marks scored
                        </label>
                        <input
                          id={`gap-marks-${index}`}
                          className="input"
                          type="number"
                          inputMode="decimal"
                          placeholder="12"
                          value={row.marks}
                          onChange={(e) => updateRow(index, { marks: e.target.value })}
                          min={0}
                        />
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor={`gap-max-${index}`}>
                          Out of
                        </label>
                        <input
                          id={`gap-max-${index}`}
                          className="input"
                          type="number"
                          inputMode="decimal"
                          placeholder="20"
                          value={row.max_marks}
                          onChange={(e) => updateRow(index, { max_marks: e.target.value })}
                          min={1}
                        />
                      </div>
                    </div>
                    {rows.length > 1 ? (
                      <div className="mod-actions">
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}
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
                  onClick={() => setRows((prev) => [...prev, { topic_name: "", marks: "", max_marks: "20" }])}
                >
                  + Add topic
                </button>
              </div>

              <div aria-live="polite">
                <ErrorNote message={rowError} />
              </div>

              <div className="mod-actions">
                <button type="submit" className="btn-primary" disabled={submitting || seeding}>
                  {submitting ? (
                    <>
                      <span className="spinner" aria-hidden="true" /> Building report…
                    </>
                  ) : (
                    "Build my gap report"
                  )}
                </button>
              </div>
              <SuccessNote message={notice} />
            </form>
          </Panel>
        </div>
      </details>

      {report ? (
        <>
          <Panel
            title={report.course_name}
            subtitle={`Overall coverage ${Math.round(report.overall_coverage_pct)}%`}
          >
            {report.categories && report.categories.length > 0 ? (
              <>
                <h3 className="mod-subhead">Skill &amp; subject categories</h3>
                <ul className="mod-list">
                  {report.categories.map((cat) => (
                    <li key={cat.category} className="card panel-print mod-item">
                      <div className="mod-item-head">
                        <h4 className="mod-item-title">{cat.category}</h4>
                        <span className="badge">
                          {cat.status === "weak" ? "Focus" : cat.status === "watch" ? "Watch" : "Strong"} · {Math.round(cat.avg_pct)}%
                        </span>
                      </div>
                      <p className="mod-panel-sub">
                        {cat.subject_count} subject{cat.subject_count === 1 ? "" : "s"} · {cat.weak_count} needing revision
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            {report.semesters && report.semesters.length > 0 ? (
              <>
                <h3 className="mod-subhead">Semester-by-semester trend</h3>
                <ul className="mod-list">
                  {report.semesters.map((sem) => (
                    <li key={sem.semester} className="card panel-print mod-item">
                      <div className="mod-item-head">
                        <h4 className="mod-item-title">Semester {sem.semester}</h4>
                        <span className="badge">{Math.round(sem.avg_pct)}% avg</span>
                      </div>
                      <p className="mod-panel-sub">
                        {sem.subject_count} subject{sem.subject_count === 1 ? "" : "s"} · {sem.weak_count} weak
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            <h3 className="mod-subhead">Weak topics</h3>
            {report.weak_topics.length === 0 ? (
              <p className="muted">No weak topics — nice work!</p>
            ) : (
              <ul className="mod-list">
                {report.weak_topics.map((topic) => (
                  <li key={`${topic.topic_id}-${topic.topic_name}`} className="card panel-print mod-item">
                    <div className="mod-item-head">
                      <h4 className="mod-item-title">{topic.topic_name}</h4>
                      <span className="badge">Priority {topic.priority}</span>
                    </div>
                    <p className="mod-panel-sub">
                      {Math.round(topic.marks_pct)}% scored · weightage {Math.round(topic.weightage_score)} · {topic.pyq_count} PYQ
                      {topic.pyq_count === 1 ? "" : "s"}
                    </p>
                    <div className="artifact-progress" role="progressbar" aria-label={`${topic.topic_name} coverage`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(topic.marks_pct)}>
                      <span className="artifact-progress-fill" style={{ width: `${Math.round(topic.marks_pct)}%` }} />
                    </div>
                    <p className="mod-panel-sub" style={{ fontSize: "0.8rem" }}>
                      📖 {topic.topic_name} revision resources · PYQs for this topic: {topic.pyq_count}
                    </p>
                  </li>
                ))}
              </ul>
            )}

            <h3 className="mod-subhead">Strong topics</h3>
            {report.strong_topics.length === 0 ? (
              <p className="muted">No strong topics yet.</p>
            ) : (
              <ul className="artifact-bullets">
                {report.strong_topics.map((topic) => (
                  <li key={`${topic.topic_id}-${topic.topic_name}`}>
                    {topic.topic_name} — {Math.round(topic.marks_pct)}% scored · weightage {Math.round(topic.weightage_score)}
                  </li>
                ))}
              </ul>
            )}

            <h3 className="mod-subhead">Fix plan</h3>
            {report.fix_plan.length === 0 ? (
              <p className="muted">Nothing to fix — keep it up!</p>
            ) : (
              <ol className="mod-list mod-numbered">
                {report.fix_plan.map((step) => (
                  <li key={`${step.order}-${step.topic_id}`} className="card panel-print mod-item">
                    <h4 className="mod-item-title">
                      {step.order}. {step.action}
                    </h4>
                    <p className="mod-panel-sub">
                      {step.topic_name} · ~{step.estimated_hours}h
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Panel>

          {shareRef ? <ShareBlock shareType="gap_report" refId={shareRef} ownerId={user.id} label="Share gap report" /> : null}
        </>
      ) : null}
    </div>
  );
}
