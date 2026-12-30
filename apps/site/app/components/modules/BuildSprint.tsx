"use client";

// BuildSprint — join a challenge and log one day of building at a time.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  getSprints,
  joinSprint,
  logSprintDay,
  type SprintChallenge,
  type SprintDto,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatDate, messageFrom, type ModuleViewProps } from "./_ui";

const LEVELS = [
  { id: "beginner", label: "Beginner" },
  { id: "intermediate", label: "Intermediate" },
  { id: "experienced", label: "Experienced" },
  { id: "hacker", label: "Hacker" },
] as const;

function levelLabel(level: string): string {
  const match = LEVELS.find((item) => item.id === level.toLowerCase());
  if (match) return match.label;
  return level ? level.charAt(0).toUpperCase() + level.slice(1) : "";
}

export default function BuildSprint({ token, user }: ModuleViewProps) {
  const [sprints, setSprints] = useState<SprintDto[]>([]);
  const [challenges, setChallenges] = useState<SprintChallenge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [joiningName, setJoiningName] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [openLogId, setOpenLogId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [projectUrl, setProjectUrl] = useState("");
  const [logging, setLogging] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [levelFilter, setLevelFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getSprints(token);
      setSprints(res.sprints);
      setChallenges(res.challenges);
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your sprints."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleJoin = useCallback(
    async (challenge: SprintChallenge) => {
      if (joiningName) return;
      setJoiningName(challenge.name);
      setJoinError(null);
      setNotice(null);
      try {
        const res = await joinSprint(token, {
          challenge_name: challenge.name,
          total_days: challenge.total_days,
        });
        setSprints((prev) => [res.sprint, ...prev]);
        setNotice(`Joined "${challenge.name}" — log Day 1 today.`);
        setOpenLogId(res.sprint.id);
      } catch (err) {
        setJoinError(messageFrom(err, "Couldn't join that sprint. Try again."));
      } finally {
        setJoiningName(null);
      }
    },
    [joiningName, token],
  );

  const handleLog = useCallback(
    async (event: FormEvent<HTMLFormElement>, sprintId: string) => {
      event.preventDefault();
      if (logging) return;
      setLogging(true);
      setLogError(null);
      setNotice(null);
      try {
        const res = await logSprintDay(token, {
          sprint_id: sprintId,
          note: note.trim() || undefined,
          project_url: projectUrl.trim() || undefined,
        });
        setSprints((prev) => prev.map((s) => (s.id === res.sprint.id ? res.sprint : s)));
        setNote("");
        setProjectUrl("");
        setOpenLogId(null);
        const hashPart = res.proof_hash ? ` · Proof ${res.proof_hash.slice(0, 8)}` : "";
        const feedbackPart = res.feedback ? ` — ${res.feedback}` : "";
        setNotice(
          res.just_completed
            ? `Day ${res.day_logged} logged — sprint complete! 🎉${hashPart}${feedbackPart}`
            : `Day ${res.day_logged} logged.${hashPart}${feedbackPart}`,
        );
      } catch (err) {
        setLogError(messageFrom(err, "Couldn't log that day. Try again."));
      } finally {
        setLogging(false);
      }
    },
    [logging, note, projectUrl, token],
  );

  if (loading) return <Loading label="Loading BuildSprint…" />;

  if (error) {
    return (
      <Panel title="BuildSprint">
        <ErrorNote message={error} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  const categories = Array.from(new Set(challenges.map((c) => c.category).filter(Boolean)));
  const normalizedQuery = query.trim().toLowerCase();
  const visibleChallenges = challenges.filter((challenge) => {
    if (levelFilter !== "all" && challenge.level.toLowerCase() !== levelFilter) return false;
    if (categoryFilter !== "all" && challenge.category !== categoryFilter) return false;
    if (
      normalizedQuery &&
      !challenge.name.toLowerCase().includes(normalizedQuery) &&
      !challenge.description.toLowerCase().includes(normalizedQuery) &&
      !challenge.category.toLowerCase().includes(normalizedQuery) &&
      !(challenge.skills ?? []).some((skill) => skill.toLowerCase().includes(normalizedQuery))
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="mod-stack">
      <SuccessNote message={notice} />

      <Panel title="Your sprints">
        {sprints.length === 0 ? (
          <EmptyBlock icon="🚀" title="No sprints yet">
            <p>Join a challenge below — consistency builds proof.</p>
          </EmptyBlock>
        ) : (
          <ul className="mod-list">
            {sprints.map((sprint) => {
              const pct =
                sprint.total_days > 0
                  ? Math.max(0, Math.min(100, Math.round((sprint.day_completed / sprint.total_days) * 100)))
                  : 0;
              const isOpen = openLogId === sprint.id;
              const meta = challenges.find((c) => c.name === sprint.challenge_name);
              return (
                <li key={sprint.id} className={`card panel-print mod-item${sprint.is_completed ? " mod-item--done" : ""}`}>
                  <div className="mod-item-head">
                    <div>
                      <h3 className="mod-item-title">{sprint.challenge_name}</h3>
                      <p className="mod-panel-sub">
                        {meta ? `${levelLabel(meta.level)} · ${meta.category} · ` : ""}
                        Started {formatDate(sprint.created_at)}
                        {sprint.is_completed && sprint.completed_at ? ` · Completed ${formatDate(sprint.completed_at)}` : ""}
                      </p>
                    </div>
                    <span className={`artifact-pill${sprint.is_completed ? " artifact-pill--ok" : ""}`}>
                      {sprint.is_completed ? "Completed ✓" : `${sprint.day_completed}/${sprint.total_days} days`}
                    </span>
                  </div>
                  <div className="artifact-progress" role="progressbar" aria-label={`${sprint.challenge_name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                    <span className="artifact-progress-fill" style={{ width: `${pct}%` }} />
                  </div>

                  {sprint.logs.length > 0 ? (
                    <ul className="artifact-bullets">
                      {sprint.logs.map((log) => (
                        <li key={log.id}>
                          Day {log.day}
                          {log.note ? ` — ${log.note}` : ""}
                          {log.project_url ? (
                            <>
                              {" "}
                              <a className="artifact-link" href={log.project_url} target="_blank" rel="noopener noreferrer">
                                proof
                              </a>
                            </>
                          ) : null}
                          {log.proof_hash ? (
                            <>
                              {" "}
                              <span className="badge" title={`Proof hash: ${log.proof_hash}`}>
                                #{log.proof_hash.slice(0, 8)}
                              </span>
                            </>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {!sprint.is_completed ? (
                    <>
                      <div className="mod-actions">
                        <button
                          type="button"
                          className={isOpen ? "btn-ghost" : "btn-primary"}
                          aria-expanded={isOpen}
                          onClick={() => {
                            setLogError(null);
                            setNote("");
                            setProjectUrl("");
                            setOpenLogId(isOpen ? null : sprint.id);
                          }}
                        >
                          {isOpen ? "Close" : `Log day ${sprint.day_completed + 1}`}
                        </button>
                      </div>

                      {isOpen ? (
                        <form onSubmit={(event) => void handleLog(event, sprint.id)} noValidate>
                          <div className="field">
                            <label className="field-label" htmlFor={`sprint-note-${sprint.id}`}>
                              What did you do today?
                            </label>
                            <textarea
                              id={`sprint-note-${sprint.id}`}
                              className="input"
                              rows={2}
                              placeholder="What did you do today?"
                              value={note}
                              onChange={(e) => setNote(e.target.value)}
                            />
                          </div>
                          <div className="field">
                            <label className="field-label" htmlFor={`sprint-url-${sprint.id}`}>
                              Project / proof URL
                            </label>
                            <input
                              id={`sprint-url-${sprint.id}`}
                              className="input"
                              type="url"
                              placeholder="Project / proof URL (optional)"
                              value={projectUrl}
                              onChange={(e) => setProjectUrl(e.target.value)}
                            />
                          </div>
                          <div aria-live="polite">
                            <ErrorNote message={logError} />
                          </div>
                          <div className="mod-actions">
                            <button type="submit" className="btn-primary" disabled={logging}>
                              {logging ? (
                                <>
                                  <span className="spinner" aria-hidden="true" /> Logging…
                                </>
                              ) : (
                                `Log day ${sprint.day_completed + 1}`
                              )}
                            </button>
                          </div>
                        </form>
                      ) : null}
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {challenges.length > 0 ? (
        <Panel title="Start a sprint" subtitle="Pick a level, then a challenge — log one day at a time.">
          <ErrorNote message={joinError} />
          <div className="field">
            <label className="field-label" htmlFor="sprint-search">
              Search challenges
            </label>
            <input
              id="sprint-search"
              className="input"
              type="search"
              placeholder="Search by name, skill or category…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="chip-toggle-row" role="group" aria-label="Filter by level">
            <button
              type="button"
              className={`chip-toggle${levelFilter === "all" ? " chip-toggle--active" : ""}`}
              aria-pressed={levelFilter === "all"}
              onClick={() => setLevelFilter("all")}
            >
              All levels ({challenges.length})
            </button>
            {LEVELS.map((level) => {
              const count = challenges.filter((c) => c.level.toLowerCase() === level.id).length;
              return (
                <button
                  key={level.id}
                  type="button"
                  className={`chip-toggle${levelFilter === level.id ? " chip-toggle--active" : ""}`}
                  aria-pressed={levelFilter === level.id}
                  onClick={() => setLevelFilter(level.id)}
                >
                  {level.label} ({count})
                </button>
              );
            })}
          </div>
          {categories.length > 0 ? (
            <div className="chip-toggle-row" role="group" aria-label="Filter by category">
              <button
                type="button"
                className={`chip-toggle${categoryFilter === "all" ? " chip-toggle--active" : ""}`}
                aria-pressed={categoryFilter === "all"}
                onClick={() => setCategoryFilter("all")}
              >
                All categories
              </button>
              {categories.map((category) => (
                <button
                  key={category}
                  type="button"
                  className={`chip-toggle${categoryFilter === category ? " chip-toggle--active" : ""}`}
                  aria-pressed={categoryFilter === category}
                  onClick={() => setCategoryFilter(category)}
                >
                  {category}
                </button>
              ))}
            </div>
          ) : null}
          <p className="mod-panel-sub">
            Showing {visibleChallenges.length} of {challenges.length} challenges.
          </p>
          {visibleChallenges.length === 0 ? (
            <EmptyBlock icon="🔍" title="No challenges match those filters">
              <p>Try a different level, category or search term.</p>
            </EmptyBlock>
          ) : (
          <ul className="mod-list">
            {visibleChallenges.map((challenge) => (
              <li key={challenge.name} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">{challenge.name}</h3>
                    <p className="mod-panel-sub">{challenge.description}</p>
                  </div>
                  <span className="badge">{challenge.total_days} days</span>
                </div>
                <div className="mod-track-meta">
                  <span className="badge">{levelLabel(challenge.level)}</span>
                  <span className="badge">{challenge.category}</span>
                  {(challenge.skills ?? []).length > 0 ? (
                    <span className="muted">{(challenge.skills ?? []).join(" · ")}</span>
                  ) : null}
                </div>
                <div className="mod-actions">
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() => void handleJoin(challenge)}
                    disabled={joiningName !== null}
                  >
                    {joiningName === challenge.name ? (
                      <>
                        <span className="spinner" aria-hidden="true" /> Joining…
                      </>
                    ) : (
                      "Join sprint"
                    )}
                  </button>
                  {challenge.resource_url ? (
                    <a
                      className="btn-ghost"
                      href={challenge.resource_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Curated guide ↗
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          )}
        </Panel>
      ) : null}

      {sprints.length > 0 ? (
        <>
          {sprints.some((s) => s.is_completed) ? (
            <Panel title="Completed projects" subtitle="Finished sprints — share your proof card.">)
            <ul className="mod-list">
              {sprints.filter((s) => s.is_completed).map((sprint) => (
                <li key={sprint.id} className="card panel-print mod-item">
                  <div className="mod-item-head">
                    <div>
                      <h3 className="mod-item-title">{sprint.challenge_name}</h3>
                      <p className="mod-panel-sub">
                        Completed {formatDate(sprint.completed_at || sprint.created_at)} · {sprint.total_days} days
                      </p>
                    </div>
                    <span className="artifact-pill artifact-pill--ok">Completed ✓</span>
                  </div>
                  {sprint.logs.length > 0 ? (
                    <ul className="artifact-bullets">
                      {sprint.logs.map((log) => (
                        <li key={log.id}>
                          Day {log.day}
                          {log.note ? ` — ${log.note}` : ""}
                          {log.project_url ? (
                            <>
                              {" "}
                              <a className="artifact-link" href={log.project_url} target="_blank" rel="noopener noreferrer">
                                View proof
                              </a>
                            </>
                          ) : null}
                          {log.proof_hash ? (
                            <>
                              {" "}
                              <span className="badge" title={`Proof hash: ${log.proof_hash}`}>
                                #{log.proof_hash.slice(0, 8)}
                              </span>
                            </>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="mod-actions">
                    <a
                      className="btn-primary"
                      href={window.location.origin + `/sprint/${sprint.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Share project card ↗
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
        <ShareBlock shareType="sprint_card" refId={sprints[0].id} ownerId={user.id} label="Share sprint card" />
      </>
      ) : null}
    </div>
  );
}
