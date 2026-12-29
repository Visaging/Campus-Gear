"use client";

// ShellQuest — terminal-style quest tracks with answers, hints and XP.

import { useCallback, useEffect, useState } from "react";
import {
  completeQuest,
  listQuests,
  type QuestCompleteResult,
  type QuestDto,
  type QuestTrack,
  type QuestsOverview,
} from "@/lib/api";
import { ErrorNote, EmptyBlock, Loading, Panel, ShareBlock, SuccessNote, messageFrom, type ModuleViewProps } from "./_ui";

export default function ShellQuest({ token, user }: ModuleViewProps) {
  const [data, setData] = useState<QuestsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [hintOpen, setHintOpen] = useState<Record<string, boolean>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [questErrors, setQuestErrors] = useState<Record<string, string | null>>({});
  const [results, setResults] = useState<Record<string, QuestCompleteResult>>({});
  const [trackFilter, setTrackFilter] = useState<string>("all");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await listQuests(token));
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your quests."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleComplete = useCallback(
    async (quest: QuestDto) => {
      if (submittingId) return;
      const answer = (answers[quest.id] ?? "").trim();
      if (!answer) {
        setQuestErrors((prev) => ({ ...prev, [quest.id]: "Type an answer first." }));
        return;
      }
      setSubmittingId(quest.id);
      setQuestErrors((prev) => ({ ...prev, [quest.id]: null }));
      try {
        const res = await completeQuest(token, quest.id, answer);
        setResults((prev) => ({ ...prev, [quest.id]: res }));
        setData((prev) => {
          if (!prev) return prev;
          const newlyCompleted = res.correct && !res.already_completed;
          const tracks = prev.tracks.map((t) => (t.track_name === res.track.track_name ? res.track : t));
          return {
            ...prev,
            tracks,
            total_xp: prev.total_xp + (newlyCompleted ? res.xp_gained : 0),
            completed_total: prev.completed_total + (newlyCompleted ? 1 : 0),
          };
        });
        if (res.correct) {
          setAnswers((prev) => ({ ...prev, [quest.id]: "" }));
        }
      } catch (err) {
        setQuestErrors((prev) => ({
          ...prev,
          [quest.id]: messageFrom(err, "Couldn't check your answer. Try again."),
        }));
      } finally {
        setSubmittingId(null);
      }
    },
    [answers, submittingId, token],
  );

  if (loading) return <Loading label="Loading quests…" />;

  if (error || !data) {
    return (
      <Panel title="ShellQuest">
        <ErrorNote message={error ?? "Couldn't load your quests."} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  const normalizedQuery = query.trim().toLowerCase();
  const trackMatches = (track: QuestTrack) =>
    Boolean(normalizedQuery) &&
    (track.title.toLowerCase().includes(normalizedQuery) ||
      track.description.toLowerCase().includes(normalizedQuery));
  const matchesQuery = (quest: QuestDto) =>
    !normalizedQuery ||
    quest.title.toLowerCase().includes(normalizedQuery) ||
    quest.description.toLowerCase().includes(normalizedQuery) ||
    quest.prompt.toLowerCase().includes(normalizedQuery) ||
    quest.hint.toLowerCase().includes(normalizedQuery);
  const visibleTracks = data.tracks
    .filter((track) => trackFilter === "all" || track.track_name === trackFilter)
    .map((track) => ({
      track,
      quests: trackMatches(track) ? track.quests : track.quests.filter(matchesQuery),
    }))
    .filter((entry) => entry.quests.length > 0 || !normalizedQuery);
  const visibleQuestCount = visibleTracks.reduce((sum, entry) => sum + entry.quests.length, 0);

  const renderTrack = (track: QuestTrack, quests: QuestDto[]) => {
    const xpTotal = Math.max(0, track.xp + Math.max(0, track.xp_to_next_level));
    const xpPct = xpTotal > 0 ? Math.min(100, Math.round((track.xp / xpTotal) * 100)) : 0;
    return (
      <Panel key={track.track_name} title={track.title} subtitle={track.description}>
        <div className="mod-track-meta">
          <span className="badge">Level {track.current_level}</span>
          {track.mastery ? <span className="artifact-pill">{track.mastery}</span> : null}
          {track.next_difficulty && track.next_difficulty !== "Mastered" ? (
            <span className="muted">Next: {track.next_difficulty}</span>
          ) : null}
          <span className="muted">
            {track.xp} XP · {Math.max(0, track.xp_to_next_level)} XP to next level
          </span>
          <span className="muted">
            {track.completed_count}/{track.total_count} complete
          </span>
        </div>
        <div className="artifact-progress" role="progressbar" aria-label={`${track.title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={xpPct}>
          <span className="artifact-progress-fill" style={{ width: `${xpPct}%` }} />
        </div>

        {quests.length === 0 ? (
          <EmptyBlock icon="🔍" title="No quests match your search in this track">
            <p>Try a different keyword or switch back to “All tracks”.</p>
          </EmptyBlock>
        ) : (
        <ul className="mod-list">
          {quests.map((quest) => {
            const res = results[quest.id];
            const done = quest.completed || res?.correct === true;
            const hintShown = hintOpen[quest.id] === true || Boolean(res?.hint);
            const hintText = res?.hint ?? quest.hint;
            const busy = submittingId === quest.id;
            return (
              <li key={quest.id} className={`card panel-print mod-item${done ? " mod-item--done" : ""}`}>
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">
                      <span className="mod-quest-level">L{quest.level}</span> {quest.title}{" "}
                      {quest.difficulty ? <span className="badge">{quest.difficulty}</span> : null}{" "}
                      {quest.recommended && !done ? <span className="artifact-pill artifact-pill--ok">Up next</span> : null}
                    </h3>
                    <p className="mod-panel-sub">{quest.description}</p>
                  </div>
                  <span className={`artifact-pill ${done ? "artifact-pill--ok" : ""}`}>
                    {done ? "Completed ✓" : `+${quest.xp_reward} XP`}
                  </span>
                </div>

                <pre className="mod-terminal" aria-label="Quest prompt">
                  {quest.prompt}
                </pre>

                {res ? (
                  <p className={res.correct ? "success-text mod-live" : "error-text mod-live"} role={res.correct ? "status" : "alert"}>
                    {res.message}
                  </p>
                ) : null}

                <div className="mod-actions mod-inline-form">
                  <label className="sr-only" htmlFor={`quest-answer-${quest.id}`}>
                    Answer for {quest.title}
                  </label>
                  <input
                    id={`quest-answer-${quest.id}`}
                    className="input"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Type the exact command or answer…"
                    value={answers[quest.id] ?? ""}
                    onChange={(e) => setAnswers((prev) => ({ ...prev, [quest.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleComplete(quest);
                      }
                    }}
                    disabled={busy || (done && !res)}
                  />
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void handleComplete(quest)}
                    disabled={busy || (done && !res)}
                  >
                    {busy ? (
                      <>
                        <span className="spinner" aria-hidden="true" /> Checking…
                      </>
                    ) : done ? (
                      "Completed ✓"
                    ) : (
                      "Submit answer"
                    )}
                  </button>
                  {quest.hint ? (
                    <button
                      type="button"
                      className="btn-ghost"
                      aria-expanded={hintShown}
                      onClick={() => setHintOpen((prev) => ({ ...prev, [quest.id]: !hintShown }))}
                    >
                      {hintShown ? "Close" : "Show hint"}
                    </button>
                  ) : null}
                </div>

                {hintShown && hintText ? <p className="mod-hint">Hint: {hintText}</p> : null}
                <ErrorNote message={questErrors[quest.id] ?? null} />
              </li>
            );
          })}
        </ul>
        )}
      </Panel>
    );
  };

  return (
    <div className="mod-stack">
      <Panel title="Your progress">
        <dl className="account-grid">
          <div className="account-row">
            <dt>Total XP</dt>
            <dd>{data.total_xp}</dd>
          </div>
          <div className="account-row">
            <dt>Quests completed</dt>
            <dd>
              {data.completed_total}/{data.quests_total}
            </dd>
          </div>
        </dl>
        <SuccessNote
          message={
            Object.values(results).some((r) => r.level_up)
              ? "🎉 Level up! A new tier of quests is waiting."
              : null
          }
        />
      </Panel>

      <Panel title="Browse quests" subtitle="Pick a track or search across every quest.">
        <div className="field">
          <label className="field-label" htmlFor="quest-search">
            Search quests
          </label>
          <input
            id="quest-search"
            className="input"
            type="search"
            placeholder="Search by title, description or command…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="chip-toggle-row" role="group" aria-label="Filter by track">
          <button
            type="button"
            className={`chip-toggle${trackFilter === "all" ? " chip-toggle--active" : ""}`}
            aria-pressed={trackFilter === "all"}
            onClick={() => setTrackFilter("all")}
          >
            All tracks ({data.tracks.length})
          </button>
          {data.tracks.map((track) => (
            <button
              key={track.track_name}
              type="button"
              className={`chip-toggle${trackFilter === track.track_name ? " chip-toggle--active" : ""}`}
              aria-pressed={trackFilter === track.track_name}
              onClick={() => setTrackFilter(track.track_name)}
            >
              {track.title}
            </button>
          ))}
        </div>
        <p className="mod-panel-sub">
          Showing {visibleQuestCount} of {data.quests_total} quests across {visibleTracks.length} of {data.tracks.length} tracks.
        </p>
      </Panel>

      {visibleTracks.length === 0 ? (
        <Panel>
          <EmptyBlock icon="🔍" title="No quests match your search">
            <p>Try a different keyword, or clear the search to see every quest.</p>
          </EmptyBlock>
          <div className="mod-actions">
            <button type="button" className="btn-outline" onClick={() => setQuery("")}>
              Clear search
            </button>
          </div>
        </Panel>
      ) : (
        visibleTracks.map(({ track, quests }) => renderTrack(track, quests))
      )}

      <ShareBlock shareType="quest_card" refId={user.id} ownerId={user.id} label="Share quest card" />
    </div>
  );
}
