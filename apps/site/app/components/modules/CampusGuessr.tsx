"use client";

// Campus Guessr — see a campus spot, guess the building, score up to 1000 points.

import { useCallback, useEffect, useState } from "react";
import {
  getCampusBuildings,
  getGuessrLeaderboard,
  playGuessrRound,
  type CampusBuilding,
  type GuessrLeaderboardEntry,
  type GuessrMeStats,
  type GuessrPhoto,
  type GuessrResult,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, messageFrom, type ModuleViewProps } from "./_ui";
import CampusOsmMap, { type MapPin } from "./CampusOsmMap";

export default function CampusGuessr({ token, user }: ModuleViewProps) {
  const [buildings, setBuildings] = useState<CampusBuilding[]>([]);
  const [leaderboard, setLeaderboard] = useState<GuessrLeaderboardEntry[]>([]);
  const [me, setMe] = useState<GuessrMeStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [photo, setPhoto] = useState<GuessrPhoto | null>(null);
  const [droppedPin, setDroppedPin] = useState<MapPin | null>(null);
  const [result, setResult] = useState<GuessrResult | null>(null);
  const [starting, setStarting] = useState(false);
  const [guessing, setGuessing] = useState(false);
  const [roundError, setRoundError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [roundHistory, setRoundHistory] = useState<GuessrResult[]>([]);
  const [streakDays, setStreakDays] = useState<number>(0);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);

  const loadLeaderboard = useCallback(async () => {
    try {
      const res = await getGuessrLeaderboard(token);
      setLeaderboard(res.leaderboard);
      setMe(res.me);
      setLeaderboardError(null);
    } catch (err) {
      // Leaderboard refresh is best-effort; the round flow still works.
      setLeaderboardError(messageFrom(err, "Couldn't load the leaderboard."));
    }
  }, [token]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [buildingRes] = await Promise.all([getCampusBuildings(), loadLeaderboard()]);
      setBuildings(buildingRes.buildings);
    } catch (err) {
      setError(messageFrom(err, "Couldn't load Campus Guessr."));
    } finally {
      setLoading(false);
    }
  }, [loadLeaderboard]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    try {
      const lastPlayed = window.localStorage.getItem("guessr_last_played");
      const stored = Number.parseInt(window.localStorage.getItem("guessr_streak_days") ?? "0", 10) || 0;
      const today = new Date().toDateString();
      const yesterday = new Date(Date.now() - 86400000).toDateString();
      setStreakDays(lastPlayed === today || lastPlayed === yesterday ? stored : 0);
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, []);

  const startRound = useCallback(async () => {
    if (starting) return;
    setStarting(true);
    setRoundError(null);
    setNotice(null);
    setResult(null);
    setPhoto(null);
    setDroppedPin(null);
    try {
      const res = await playGuessrRound(token, {});
      setStarted(true);
      if (res.result) {
        setResult(res.result);
      } else if (res.photo) {
        setPhoto(res.photo);
      } else {
        setRoundError("No campus photos available to guess right now.");
      }
    } catch (err) {
      setRoundError(messageFrom(err, "Couldn't start a round. Try again."));
    } finally {
      setStarting(false);
    }
  }, [starting, token]);

  const submitCoords = useCallback(
    async (lat: number, lng: number, label: string) => {
      if (!photo || guessing) return;
      setGuessing(true);
      setRoundError(null);
      try {
        const res = await playGuessrRound(token, {
          photo_id: photo.id,
          guess_lat: lat,
          guess_lng: lng,
        });
        setPhoto(null);
        setDroppedPin(null);
        if (res.result) {
          setResult(res.result);
          setNotice(`Guessed ${label} — ${res.result.score} / 1000.`);
          void loadLeaderboard();
          setRoundHistory((prev) => [res.result!, ...prev]);
          try {
            const lastPlayed = window.localStorage.getItem("guessr_last_played");
            const stored = Number.parseInt(window.localStorage.getItem("guessr_streak_days") ?? "0", 10) || 0;
            const today = new Date().toDateString();
            const yesterday = new Date(Date.now() - 86400000).toDateString();
            const nextStreak =
              lastPlayed === yesterday ? stored + 1 : lastPlayed === today ? Math.max(stored, 1) : 1;
            setStreakDays(nextStreak);
            window.localStorage.setItem("guessr_last_played", today);
            window.localStorage.setItem("guessr_streak_days", String(nextStreak));
          } catch {
            // Ignore storage errors in private browsing.
          }
        } else {
          setRoundError("That round came back empty — try again.");
        }
      } catch (err) {
        setRoundError(messageFrom(err, "Couldn't submit that guess. Try again."));
      } finally {
        setGuessing(false);
      }
    },
    [guessing, loadLeaderboard, photo, token],
  );

  const submitGuess = useCallback(
    async (building: CampusBuilding) => submitCoords(building.lat, building.lng, building.name),
    [submitCoords],
  );

  if (loading) return <Loading label="Loading Campus Guessr…" />;

  if (error) {
    return (
      <Panel title="Campus Guessr">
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
      <Panel title="Play" subtitle="See a campus spot — guess the building. Closer guesses score more, up to 1000 points per round.">
        <ErrorNote message={roundError} />
        <SuccessNote message={notice} />

        {!photo && !result && started ? (
          <EmptyBlock icon="🎯" title="Ready for another round?">
            <p>We show you a campus spot — guess which building it is and score up to 1000 points.</p>
          </EmptyBlock>
        ) : null}

        {!photo && !result ? (
          <div className="mod-actions">
            <button type="button" className="btn-primary" onClick={() => void startRound()} disabled={starting}>
              {starting ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Loading a spot…
                </>
              ) : (
                "Start a round"
              )}
            </button>
          </div>
        ) : null}

        {photo ? (
          <>
            <div className="mod-guessr-card">
              <div className="mod-guessr-emoji" aria-hidden="true">
                {photo.emoji}
              </div>
              <p className="mod-item-title">Hint: {photo.hint}</p>
              <p className="mod-panel-sub">Drop a pin on the map or pick a building below.</p>
            </div>
            <div style={{ margin: "0.75rem 0" }}>
              <CampusOsmMap
                buildings={buildings}
                guessPin={droppedPin}
                onDropPin={setDroppedPin}
                onSelectBuilding={(b) => setDroppedPin({ lat: b.lat, lng: b.lng })}
                height={300}
                label="Drop a pin to guess this campus spot"
              />
              {droppedPin ? (
                <div className="mod-actions" style={{ marginTop: "0.6rem" }}>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={guessing}
                    onClick={() => void submitCoords(droppedPin.lat, droppedPin.lng, "dropped pin")}
                  >
                    Lock in pin guess
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={guessing}
                    onClick={() => setDroppedPin(null)}
                  >
                    Clear pin
                  </button>
                </div>
              ) : null}
            </div>
            <ul className="mod-list mod-grid">
              {buildings.map((building) => (
                <li key={building.id}>
                  <button
                    type="button"
                    className="mod-pick"
                    onClick={() => void submitGuess(building)}
                    disabled={guessing}
                  >
                    <span className="mod-pick-title">{building.name}</span>
                    <span className="mod-pick-sub">{building.category}</span>
                  </button>
                </li>
              ))}
            </ul>
            {guessing ? <Loading label="Scoring your guess…" /> : null}
          </>
        ) : null}

        {result ? (
          <>
            <p className="mod-score-line">{result.score} / 1000</p>
            <p className="mod-panel-sub">{result.message}</p>
            <div style={{ margin: "0.75rem 0" }}>
              <CampusOsmMap
                buildings={buildings}
                guessPin={result.guess}
                actualPin={result.correct}
                height={260}
                label="Round result showing your guess and the actual spot"
              />
            </div>
            <dl className="account-grid">
              <div className="account-row">
                <dt>Distance off</dt>
                <dd>{Math.round(result.distance_meters)} m</dd>
              </div>
              <div className="account-row">
                <dt>Actual spot</dt>
                <dd>
                  {result.correct.lat.toFixed(4)}, {result.correct.lng.toFixed(4)}{" "}
                  <a
                    className="artifact-link"
                    href={`https://www.openstreetmap.org/?mlat=${result.correct.lat}&mlon=${result.correct.lng}#map=18/${result.correct.lat}/${result.correct.lng}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View on map ↗
                  </a>
                </dd>
              </div>
              <div className="account-row">
                <dt>Your guess</dt>
                <dd>
                  {result.guess.lat.toFixed(4)}, {result.guess.lng.toFixed(4)}
                </dd>
              </div>
            </dl>
            <div className="mod-actions">
              <button type="button" className="btn-primary" onClick={() => void startRound()} disabled={starting}>
                {starting ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Loading a spot…
                  </>
                ) : (
                  "Play again"
                )}
              </button>
            </div>
          </>
        ) : null}
      </Panel>

      {me ? (
        <Panel title="Your stats">
          <div className="mod-stat-grid">
            <div className="mod-stat">
              <span className="mod-stat-value">{me.total_score}</span>
              <span className="mod-stat-label">Total score</span>
            </div>
            <div className="mod-stat">
              <span className="mod-stat-value">{me.rounds}</span>
              <span className="mod-stat-label">Rounds</span>
            </div>
            <div className="mod-stat">
              <span className="mod-stat-value">{me.best_score}</span>
              <span className="mod-stat-label">Best round</span>
            </div>
            <div className="mod-stat">
              <span className="mod-stat-value">{me.rank ? `#${me.rank}` : "—"}</span>
              <span className="mod-stat-label">Rank</span>
            </div>
          </div>
        </Panel>
      ) : null}

      <Panel title="Streak">
        <div className="mod-stat-grid">
          <div className="mod-stat">
            <span className="mod-stat-value">{streakDays}</span>
            <span className="mod-stat-label">day streak 🔥</span>
          </div>
        </div>
        <p className="mod-panel-sub">Play a round every day to keep your streak alive.</p>
      </Panel>

      {roundHistory.length > 0 ? (
        <Panel title="Round history">
          <ul className="mod-list">
            {roundHistory.slice(0, 5).map((r, index) => (
              <li key={`${r.photo_id}-${index}`} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">{r.score} / 1000</h3>
                    <p className="mod-panel-sub">{r.message}</p>
                  </div>
                  <span className={`artifact-pill${r.score >= 800 ? " artifact-pill--ok" : ""}`}>
                    {Math.round(r.distance_meters)} m off
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Panel title="Leaderboard">
        {leaderboardError ? (
          <>
            <ErrorNote message={leaderboardError} />
            <div className="mod-actions">
              <button type="button" className="btn-outline" onClick={() => void loadLeaderboard()}>
                Try again
              </button>
            </div>
          </>
        ) : leaderboard.length === 0 ? (
          <p className="muted">No rounds played yet — be the first to score!</p>
        ) : (
          <ol className="mod-list mod-numbered">
            {leaderboard.map((entry, index) => (
              <li key={entry.user_id} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">
                      #{index + 1} {entry.name || "Student"}
                      {entry.user_id === user.id ? " (you)" : ""}
                    </h3>
                    <p className="mod-panel-sub">
                      {entry.total_score} pts · {entry.rounds} round{entry.rounds === 1 ? "" : "s"}
                    </p>
                  </div>
                  <span className="badge">Best {entry.best_score}</span>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <ShareBlock shareType="guessr_challenge" refId={user.id} ownerId={user.id} label="Share challenge" />
    </div>
  );
}
