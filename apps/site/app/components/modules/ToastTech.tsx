"use client";

// ToastTech — paste a speech transcript and get WPM, filler words and a Toast Score.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  getToastMetrics,
  recordToast,
  type ToastMetrics,
  type ToastRecordResult,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatDate, messageFrom, type ModuleViewProps } from "./_ui";

/** Download filler-word breakdown as a plain-text file. */
function exportFillerBreakdown(breakdown: Record<string, number>): void {
  const lines = Object.entries(breakdown)
    .sort((a, b) => b[1] - a[1])
    .map(([word, count]) => `${word} × ${count}`);
  const blob = new Blob([`Filler word breakdown\n===================\n${lines.join("\n")}\n`], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "toast-filler-breakdown.txt";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const TOPIC_PROMPTS = [
  "Pitch your semester project in 60 seconds like a hackathon demo.",
  "Explain recursion vs iteration to a first-year student.",
  "Describe one debugging disaster and how you recovered from it.",
  "Argue for or against mandatory 75% college attendance.",
  "Summarize the last technical article or video you learned from.",
];

export default function ToastTech({ token, user }: ModuleViewProps) {
  const [metrics, setMetrics] = useState<ToastMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState("");
  const [transcript, setTranscript] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<ToastRecordResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMetrics(await getToastMetrics(token));
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your ToastTech stats."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRecord = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (saving) return;
      const cleanTranscript = transcript.trim();
      if (!cleanTranscript) {
        setFormError("Paste your speech transcript first.");
        return;
      }
      const seconds = Number.parseInt(duration.trim(), 10);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        setFormError("Enter how long you spoke, in seconds — e.g. 45.");
        return;
      }
      setSaving(true);
      setFormError(null);
      setResult(null);
      try {
        const res = await recordToast(token, {
          title: title.trim() || undefined,
          duration_seconds: seconds,
          transcript: cleanTranscript,
        });
        setResult(res);
        setTitle("");
        setDuration("");
        setTranscript("");
        setSaving(false);
        try {
          setMetrics(await getToastMetrics(token));
        } catch {
          // Metrics refresh is best-effort; the result is already shown.
        }
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't score that speech. Try again."));
      } finally {
        setSaving(false);
      }
    },
    [duration, saving, title, token, transcript],
  );

  if (loading) return <Loading label="Loading ToastTech…" />;

  if (error) {
    return (
      <Panel title="ToastTech">
        <ErrorNote message={error} />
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
      <Panel title="Score a speech" subtitle="Paste what you said and how long it took — we'll do the rest.">
        <form onSubmit={handleRecord} noValidate>
          <div className="mod-field-row">
            <div className="field">
              <label className="field-label" htmlFor="toast-title">
                Title
              </label>
              <input
                id="toast-title"
                className="input"
                type="text"
                placeholder="Title (optional) — e.g. Tech club intro"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="toast-duration">
                Duration (seconds)
              </label>
              <input
                id="toast-duration"
                className="input"
                type="number"
                inputMode="numeric"
                placeholder="Duration in seconds — e.g. 45"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                min={1}
                required
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="toast-transcript">
              Transcript
            </label>
            <textarea
              id="toast-transcript"
              className="input"
              rows={6}
              placeholder="Type or paste your speech transcript here…"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              required
            />
          </div>
          <div aria-live="polite">
            <ErrorNote message={formError} />
          </div>
          <div className="mod-actions">
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Scoring…
                </>
              ) : (
                "Score my speech"
              )}
            </button>
            <button
              type="button"
              className="btn-outline"
              onClick={() => {
                const prompt = TOPIC_PROMPTS[Math.floor(Math.random() * TOPIC_PROMPTS.length)];
                setTitle(prompt);
                if (!duration) setDuration("60");
              }}
            >
              Random topic prompt
            </button>
          </div>
        </form>
      </Panel>

      {result ? (
        <Panel title={result.title || "Speech result"}>
          <div className="mod-stat-grid">
            <div className="mod-stat">
              <span className="mod-stat-value">{Math.round(result.toast_score)}</span>
              <span className="mod-stat-label">Toast Score</span>
            </div>
            <div className="mod-stat">
              <span className="mod-stat-value">{Math.round(result.wpm)}</span>
              <span className="mod-stat-label">Words / min</span>
            </div>
            <div className="mod-stat">
              <span className="mod-stat-value">{result.filler_word_count}</span>
              <span className="mod-stat-label">Filler words</span>
            </div>
            <div className="mod-stat">
              <span className="mod-stat-value">{result.filler_rate_pct.toFixed(1)}%</span>
              <span className="mod-stat-label">Filler rate</span>
            </div>
            {typeof result.pause_estimate_sec === "number" ? (
              <div className="mod-stat">
                <span className="mod-stat-value">{result.pause_estimate_sec.toFixed(1)}s</span>
                <span className="mod-stat-label">Est. pauses</span>
              </div>
            ) : null}
          </div>
          <p className="mod-panel-sub">
            {result.word_count} words · {result.duration_seconds}s
          </p>

          {Object.keys(result.filler_breakdown).length > 0 ? (
            <>
              <h3 className="mod-subhead">Filler breakdown</h3>
              <div className="chip-row">
                {Object.entries(result.filler_breakdown).map(([word, count]) => (
                  <span key={word} className="badge">
                    {word} × {count}
                  </span>
                ))}
              </div>
              <div className="mod-actions" style={{ marginTop: "0.5rem" }}>
                <button type="button" className="btn-outline" onClick={() => exportFillerBreakdown(result.filler_breakdown)}>
                  Export filler breakdown (.txt)
                </button>
              </div>
            </>
          ) : null}

          {result.tips.length > 0 ? (
            <>
              <h3 className="mod-subhead">Tips</h3>
              <ul className="artifact-bullets">
                {result.tips.map((tip, index) => (
                  <li key={index}>{tip}</li>
                ))}
              </ul>
            </>
          ) : null}

          {/* Pace meter gauge */}
          {typeof result.wpm === "number" ? (
            <div className="pace-meter-wrap" style={{ marginTop: "0.75rem" }}>
              <h3 className="mod-subhead">Pace meter</h3>
              <div className="pace-meter">
                <svg viewBox="0 0 200 140" width="200" height="140" role="img" aria-label="Speaking pace gauge">
                  <defs>
                    <linearGradient id="paceGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#c0392b" />
                      <stop offset="50%" stopColor="#ffd84d" />
                      <stop offset="100%" stopColor="#0fd6b2" />
                    </linearGradient>
                  </defs>
                  <path d="M 20,120 A 100,100 0 0,1 180,120" fill="none" stroke="#ddd" strokeWidth="12" />
                  <path d="M 20,120 A 100,100 0 0,1 180,120" fill="none" stroke="url(#paceGrad)" strokeWidth="12" strokeDasharray="628" strokeDashoffset={628 * Math.min(1, Math.max(0, (result.wpm ?? 0) / 160))} />
                  <text x="100" y="100" textAnchor="middle" fontSize="16" fill="#05060f">{Math.round(result.wpm)} WPM</text>
                  <text x="100" y="125" textAnchor="middle" fontSize="12" fill="#666">Too slow · Target · Too fast</text>
                  <text x="40" y="138" fontSize="11" fill="#666">60</text>
                  <text x="100" y="138" fontSize="11" fill="#666" textAnchor="middle">110</text>
                  <text x="160" y="138" fontSize="11" fill="#666">160</text>
                </svg>
                <p className="mod-panel-sub" style={{ marginTop: "0.25rem" }}>
                  {result.wpm < 80
                    ? "A bit slow — try speaking with more energy."
                    : result.wpm > 140
                      ? "A bit fast — slow down for clarity."
                      : "Great pace for public speaking."}
                </p>
              </div>
            </div>
          ) : null}

          <SuccessNote message="Speech saved to your history." />
        </Panel>
      ) : null}

      {metrics && metrics.sessions.length > 0 ? (
        <>
          <Panel title="Your speaking stats">
            <div className="mod-stat-grid">
              <div className="mod-stat">
                <span className="mod-stat-value">{metrics.sessions_count}</span>
                <span className="mod-stat-label">Sessions</span>
              </div>
              <div className="mod-stat">
                <span className="mod-stat-value">{Math.round(metrics.avg_wpm)}</span>
                <span className="mod-stat-label">Avg WPM</span>
              </div>
              <div className="mod-stat">
                <span className="mod-stat-value">{metrics.avg_filler_rate_pct.toFixed(1)}%</span>
                <span className="mod-stat-label">Avg filler rate</span>
              </div>
              <div className="mod-stat">
                <span className="mod-stat-value">{Math.round(metrics.best_toast_score)}</span>
                <span className="mod-stat-label">Best Toast Score</span>
              </div>
            </div>
            {metrics.sessions.length >= 2 ? (() => {
              const ordered = [...metrics.sessions].slice(0, 12).reverse();
              const maxWpm = Math.max(180, ...ordered.map((s) => s.wpm));
              const pts = ordered
                .map((s, i) => {
                  const x = ordered.length === 1 ? 100 : (i / (ordered.length - 1)) * 200;
                  const y = 44 - Math.min(40, Math.max(4, (s.wpm / maxWpm) * 40));
                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(" ");
              return (
                <div style={{ marginTop: "0.75rem" }}>
                  <p className="mod-panel-sub" style={{ marginBottom: "0.25rem" }}>Pace trend (WPM over recent {ordered.length} sessions)</p>
                  <svg viewBox="0 0 200 48" width="100%" height="48" role="img" aria-label="Speaking pace WPM sparkline">
                    <polyline fill="none" stroke="currentColor" strokeWidth="2" points={pts} opacity={0.85} />
                  </svg>
                </div>
              );
            })() : null}
          </Panel>

          <Panel title="Past sessions">
            <ul className="mod-list">
              {metrics.sessions.map((session) => (
                <li key={session.id} className="card panel-print mod-item">
                  <div className="mod-item-head">
                    <div>
                      <h3 className="mod-item-title">{session.title || "Untitled speech"}</h3>
                      <p className="mod-panel-sub">
                        {formatDate(session.created_at)} · {session.duration_seconds}s · {Math.round(session.wpm)} WPM ·{" "}
                        {session.filler_rate_pct.toFixed(1)}% fillers
                      </p>
                    </div>
                    <span className="badge">Score {Math.round(session.toast_score)}</span>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </>
      ) : (
        <Panel>
          <EmptyBlock icon="🎤" title="No scored speeches yet">
            <p>Paste a speech transcript above to see your pace, fillers and Toast Score.</p>
          </EmptyBlock>
        </Panel>
      )}

      {result ? (
        <ShareBlock shareType="toast_card" refId={result.session_id} ownerId={user.id} label="Share toast card" />
      ) : null}
    </div>
  );
}
