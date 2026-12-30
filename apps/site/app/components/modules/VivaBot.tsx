"use client";

// VivaBot — answer viva questions and get graded on relevance, depth and clarity.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  gradeViva,
  listPyqCourses,
  listVivaSessions,
  startVivaSession,
  type PyqCourseSummary,
  type VivaGradeResult,
  type VivaSessionSummary,
  type VivaStartResult,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatDate, messageFrom, type ModuleViewProps } from "./_ui";

function canSpeak(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

function speakText(text: string): void {
  if (!canSpeak()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 0.98;
  synth.speak(utterance);
}

export default function VivaBot({ token, user }: ModuleViewProps) {
  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [sessions, setSessions] = useState<VivaSessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [topic, setTopic] = useState("");
  const [selectedCourseId, setSelectedCourseId] = useState<string>("");
  const [difficulty, setDifficulty] = useState<"easy" | "moderate" | "hard">("moderate");
  const [starting, setStarting] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [session, setSession] = useState<VivaStartResult | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [grading, setGrading] = useState(false);
  const [gradeError, setGradeError] = useState<string | null>(null);
  const [grade, setGrade] = useState<VivaGradeResult | null>(null);
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await listVivaSessions(token);
      setSessions(res.sessions);
    } catch {
      // Best-effort refresh — the main flow still works without history.
    }
  }, [token]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [courseRes] = await Promise.all([listPyqCourses(token), refreshSessions()]);
      setCourses(courseRes.courses);
    } catch (err) {
      setLoadError(messageFrom(err, "Couldn't load VivaBot."));
    } finally {
      setLoading(false);
    }
  }, [refreshSessions, token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (canSpeak()) window.speechSynthesis.cancel();
    };
  }, []);

  const handleStart = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (starting) return;
      const cleanTopic = topic.trim();
      if (!selectedCourseId && !cleanTopic) {
        setSetupError("Enter a topic or pick one of your PYQ courses.");
        return;
      }
      setStarting(true);
      setSetupError(null);
      setGradeError(null);
      setGrade(null);
      try {
        const res = await startVivaSession(
          token,
          selectedCourseId ? { course_id: selectedCourseId, difficulty } : { topic_name: cleanTopic, difficulty },
        );
        setSession(res);
        setAnswers(res.questions.map(() => ""));
      } catch (err) {
        setSetupError(messageFrom(err, "Couldn't prepare your viva questions. Try again."));
      } finally {
        setStarting(false);
      }
    },
    [difficulty, selectedCourseId, starting, token, topic],
  );

  const handleGrade = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!session || grading) return;
      setGrading(true);
      setGradeError(null);
      try {
        const res = await gradeViva(token, session.session_id, answers);
        setGrade(res);
        void refreshSessions();
      } catch (err) {
        setGradeError(messageFrom(err, "Couldn't grade your answers. Try again."));
      } finally {
        setGrading(false);
      }
    },
    [answers, grading, refreshSessions, session, token],
  );

  const resetViva = useCallback(() => {
    if (canSpeak()) window.speechSynthesis.cancel();
    setSpeakingIndex(null);
    setSession(null);
    setAnswers([]);
    setGrade(null);
    setGradeError(null);
  }, []);

  if (loading) return <Loading label="Loading VivaBot…" />;

  if (loadError) {
    return (
      <Panel title="VivaBot">
        <ErrorNote message={loadError} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  return (
    <div className="mod-stack">
      {!session ? (
        <Panel title="Start a viva" subtitle="Pick a topic or use questions from one of your PYQ courses.">
          <form onSubmit={handleStart} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="viva-topic">
                What do you want to be quizzed on?
              </label>
              <input
                id="viva-topic"
                className="input"
                type="text"
                placeholder="e.g. Operating Systems, DBMS, Data Structures…"
                value={topic}
                onChange={(e) => {
                  setTopic(e.target.value);
                  if (e.target.value.trim()) setSelectedCourseId("");
                }}
                maxLength={120}
              />
            </div>

            {courses.length > 0 ? (
              <>
                <p className="field-label">Or use questions from one of your PYQ courses:</p>
                <div className="chip-row" role="group" aria-label="PYQ courses">
                  {courses.map((course) => {
                    const active = selectedCourseId === course.id;
                    return (
                      <button
                        key={course.id}
                        type="button"
                        className="chip"
                        aria-pressed={active}
                        onClick={() => {
                          setSelectedCourseId(active ? "" : course.id);
                          setTopic("");
                        }}
                      >
                        {course.name}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : null}

            <div className="field">
              <p className="field-label">Difficulty</p>
              <div className="chip-toggle-row" role="group" aria-label="Viva difficulty">
                {(["easy", "moderate", "hard"] as const).map((level) => (
                  <button
                    key={level}
                    type="button"
                    className={`chip-toggle${difficulty === level ? " chip-toggle--active" : ""}`}
                    aria-pressed={difficulty === level}
                    onClick={() => setDifficulty(level)}
                  >
                    {level.charAt(0).toUpperCase() + level.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <div aria-live="polite">
              <ErrorNote message={setupError} />
            </div>

            <div className="mod-actions">
              <button type="submit" className="btn-primary" disabled={starting}>
                {starting ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Preparing questions…
                  </>
                ) : (
                  "Start viva"
                )}
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      {session && !grade ? (
        <Panel title={session.topic_name} subtitle={`${session.questions.length} question${session.questions.length === 1 ? "" : "s"} · answer each in your own words`}>
          <form onSubmit={handleGrade} noValidate>
            <ol className="mod-list mod-numbered">
              {session.questions.map((question, index) => (
                <li key={index} className="card panel-print mod-item">
                  <div className="mod-item-head">
                    <div className="mod-item-title">Q{index + 1}</div>
                    {canSpeak() ? (
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => {
                          setSpeakingIndex(index);
                          speakText(question.question_text);
                        }}
                      >
                        {speakingIndex === index ? "🔊 Reading…" : "🔊 Read aloud"}
                      </button>
                    ) : null}
                  </div>
                  <p className="mod-panel-sub">
                    {question.source === "pyq" ? "PYQ bank" : question.source === "llm" ? "AI generated" : "Generated"} · {question.marks} marks
                  </p>
                  <p className="mod-item-text">{question.question_text}</p>
                  <div className="field">
                    <label className="field-label" htmlFor={`viva-answer-${index}`}>
                      Your answer
                    </label>
                    <textarea
                      id={`viva-answer-${index}`}
                      className="input"
                      rows={4}
                      placeholder="Type your answer…"
                      value={answers[index] ?? ""}
                      onChange={(e) =>
                        setAnswers((prev) => prev.map((a, i) => (i === index ? e.target.value : a)))
                      }
                    />
                  </div>
                </li>
              ))}
            </ol>

            <div aria-live="polite">
              <ErrorNote message={gradeError} />
            </div>

            <div className="mod-actions">
              <button type="submit" className="btn-primary" disabled={grading}>
                {grading ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Grading your answers…
                  </>
                ) : (
                  "Submit answers"
                )}
              </button>
              <button type="button" className="btn-ghost" onClick={resetViva} disabled={grading}>
                Cancel
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      {grade ? (
        <>
          <Panel title="Overall score">
            <p className="mod-score-line">
              {grade.overall.percentage.toFixed(1)}% · {grade.overall.letter_grade}
            </p>
            <p className="mod-panel-sub">
              {grade.topic_name} · {grade.overall.overall_feedback}
              {grade.next_difficulty ? ` · Recommended next difficulty: ${grade.next_difficulty}` : ""}
            </p>
          </Panel>

          <ul className="mod-list">
            {grade.answers.map((answer, index) => (
              <li key={index} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <h3 className="mod-item-title">Q{index + 1}</h3>
                  <span className="badge">
                    {answer.result.percentage.toFixed(0)}% · {answer.result.letter_grade}
                  </span>
                </div>
                <p className="mod-item-text">{answer.question_text}</p>
                <p className="mod-panel-sub">
                  {answer.answer_text.trim() ? `Your answer: ${answer.answer_text}` : "You left this blank."}
                </p>

                <ul className="mod-list mod-criteria">
                  {answer.result.criterion_scores.map((criterion) => (
                    <li key={criterion.name} className="mod-criterion">
                      <div className="mod-likelihood-head">
                        <span className="mod-likelihood-name">{criterion.name}</span>
                        <span className="badge">
                          {criterion.points_awarded.toFixed(1)}/{criterion.max_points}
                        </span>
                      </div>
                      <p className="mod-panel-sub">{criterion.feedback}</p>
                    </li>
                  ))}
                </ul>

                {answer.key_terms.length > 0 ? (
                  <p className="mod-panel-sub">
                    Key terms: {answer.key_terms.join(", ")}
                    {answer.matched_terms.length > 0 ? ` · Matched: ${answer.matched_terms.join(", ")}` : ""}
                  </p>
                ) : null}
                <p className="mod-panel-sub">{answer.result.overall_feedback}</p>
                {answer.follow_up_prompt ? (
                  <p className="mod-hint">{answer.follow_up_prompt}</p>
                ) : null}
              </li>
            ))}
          </ul>

          <div className="mod-actions">
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                if (grade.next_difficulty) setDifficulty(grade.next_difficulty);
                setTopic("");
                resetViva();
              }}
            >
              {grade.next_difficulty ? `New ${grade.next_difficulty} viva` : "New viva session"}
            </button>
          </div>

          <ShareBlock shareType="viva_card" refId={grade.session_id} ownerId={user.id} label="Share viva card" />
        </>
      ) : null}

      {sessions.length > 0 ? (
        <Panel title="Past sessions">
          <ul className="mod-list">
            {sessions.map((item) => (
              <li key={item.id} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">{item.topic_name}</h3>
                    <p className="mod-panel-sub">{formatDate(item.created_at)}</p>
                  </div>
                  <span className="badge">
                    {Math.round(item.score)} · {item.letter_grade}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {!session && sessions.length === 0 ? (
        <Panel>
          <EmptyBlock icon="🎓" title="No viva sessions yet">
            <p>Start your first viva above — you'll get graded on relevance, depth and clarity.</p>
          </EmptyBlock>
        </Panel>
      ) : null}

      {grade ? <SuccessNote message="Viva graded and saved to your history." /> : null}
    </div>
  );
}
