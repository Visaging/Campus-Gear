"use client";

// Streak — daily check-in, XP levels and the shareable streak card.

import { useCallback, useEffect, useState } from "react";
import {
  buyStreakFreeze,
  claimStreakPerk,
  getStreak,
  streakCheckin,
  type StreakCheckinResult,
  type StreakPerk,
  type StreakStatus,
} from "@/lib/api";
import { ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatDate, messageFrom, type ModuleViewProps } from "./_ui";

export default function StreakTool({ token, user }: ModuleViewProps) {
  const [status, setStatus] = useState<StreakStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [result, setResult] = useState<StreakCheckinResult | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [perkMessage, setPerkMessage] = useState<string | null>(null);
  const [perkError, setPerkError] = useState<string | null>(null);
  const [buyingFreeze, setBuyingFreeze] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await getStreak(token));
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your streak."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCheckin = useCallback(async () => {
    if (checking) return;
    setChecking(true);
    setCheckError(null);
    try {
      const res = await streakCheckin(token);
      setResult(res);
      setStatus(res.status);
    } catch (err) {
      setCheckError(messageFrom(err, "Couldn't check you in. Try again."));
    } finally {
      setChecking(false);
    }
  }, [checking, token]);

  const handleClaimPerk = useCallback(
    async (perk: StreakPerk) => {
      if (claimingId || perk.claimed || (status?.level ?? 0) < perk.level_required) return;
      setClaimingId(perk.id);
      setPerkError(null);
      setPerkMessage(null);
      try {
        const res = await claimStreakPerk(token, perk.id);
        setStatus(res.status);
        if (res.claimed) {
          setPerkMessage(`Claimed "${perk.title}" (+${res.xp_gained} XP)!`);
        } else {
          setPerkMessage("Perk could not be claimed right now.");
        }
      } catch (err) {
        setPerkError(messageFrom(err, "Couldn't claim perk. Try again."));
      } finally {
        setClaimingId(null);
      }
    },
    [claimingId, status?.level, token]
  );

  const handleBuyFreeze = useCallback(async () => {
    if (buyingFreeze || !status || status.xp < 100) return;
    setBuyingFreeze(true);
    setPerkError(null);
    setPerkMessage(null);
    try {
      const res = await buyStreakFreeze(token);
      setStatus(res.status);
      setPerkMessage(`Bought a streak freeze! You now have ${res.freeze_tokens} token${res.freeze_tokens === 1 ? "" : "s"}.`);
    } catch (err) {
      setPerkError(messageFrom(err, "Couldn't buy a streak freeze right now."));
    } finally {
      setBuyingFreeze(false);
    }
  }, [buyingFreeze, status, token]);

  if (loading) return <Loading label="Loading your streak…" />;

  if (error || !status) {
    return (
      <Panel title="Streak">
        <ErrorNote message={error ?? "Couldn't load your streak."} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const checkedFromResult = result ? result.already_checked_in || result.xp_gained > 0 : false;
  const checkedFromStatus = (status.last_activity_date ?? "").slice(0, 10) === todayIso;
  const checkedIn = checkedFromResult || checkedFromStatus;
  const daysLabel = `${status.current_streak} day${status.current_streak === 1 ? "" : "s"}`;
  const xpTotal = Math.max(0, status.xp + Math.max(0, status.xp_to_next_level));
  const xpPct = xpTotal > 0 ? Math.min(100, Math.round((status.xp / xpTotal) * 100)) : 0;

  return (
    <div className="mod-stack">
      <Panel className="mod-streak-hero">
        <div className="mod-streak-big">
          <span className="mod-streak-flame" aria-hidden="true">
            🔥
          </span>
          <div>
            <p className="mod-streak-count">{daysLabel}</p>
            <p className="mod-panel-sub">Current streak</p>
          </div>
          <span className={`artifact-pill ${status.active ? "artifact-pill--ok" : ""}`}>
            {status.active ? "● Active" : "● Inactive"}
          </span>
        </div>
        <p className="mod-streak-meta">
          Best: {status.best_streak} day{status.best_streak === 1 ? "" : "s"} · Last check-in:{" "}
          {status.last_activity_date ? formatDate(status.last_activity_date) : "—"}
        </p>
        <div className="chip-row" style={{ marginTop: "0.5rem" }}>
          <span className="badge">🧊 Freezes: {status.freeze_tokens ?? 0}</span>
          <span className="badge">⚡ Multiplier: {(status.xp_multiplier ?? 1).toFixed(2)}×</span>
          {status.current_streak > 0 && status.current_streak % 7 === 0 ? (
            <span className="artifact-pill artifact-pill--ok">⚔️ Weekly boss active</span>
          ) : (
            <span className="badge">⚔️ Boss in {7 - (status.current_streak % 7)}d</span>
          )}
        </div>
      </Panel>

      <Panel title={`Level ${status.level}`}>
        <p className="mod-score-line">{status.xp} XP total</p>
        <div className="artifact-progress" role="progressbar" aria-label="Progress to next level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={xpPct}>
          <span className="artifact-progress-fill" style={{ width: `${xpPct}%` }} />
        </div>
        <p className="mod-panel-sub">
          {Math.max(0, status.xp_to_next_level)} XP to next level
        </p>
      </Panel>

      <Panel>
        {result ? (
          <div className="mod-result" aria-live="polite">
            {result.already_checked_in ? (
              <p className="mod-result-line">Already checked in today — come back tomorrow to keep the streak alive.</p>
            ) : (
              <p className="mod-result-line">
                +{result.xp_gained} XP · Streak {result.status.current_streak} day
                {result.status.current_streak === 1 ? "" : "s"}!
              </p>
            )}
            {result.streak_broken ? (
              <p className="mod-result-line mod-result-muted">Your streak had lapsed — it restarted today.</p>
            ) : null}
            {result.level_up ? <p className="mod-result-line">🎉 Level up! You&apos;re now level {result.status.level}.</p> : null}
            {result.boss_fight_due ? <p className="mod-result-line">⚔️ Boss fight unlocked — a new challenge awaits!</p> : null}
          </div>
        ) : null}

        <div className="mod-actions">
          <button type="button" className="btn-primary" onClick={() => void handleCheckin()} disabled={checking || checkedIn}>
            {checking ? (
              <>
                <span className="spinner" aria-hidden="true" /> Checking in…
              </>
            ) : checkedIn ? (
              "Checked in today ✓"
            ) : (
              "Check in today"
            )}
          </button>
          <button
            type="button"
            className="btn-outline"
            onClick={() => void handleBuyFreeze()}
            disabled={buyingFreeze || status.xp < 100}
            title="Costs 100 XP — protects your streak if you miss a day"
          >
            {buyingFreeze ? "Buying…" : "🧊 Buy freeze (100 XP)"}
          </button>
        </div>
        <ErrorNote message={checkError} />
        {result && !result.already_checked_in && result.xp_gained > 0 ? (
          <SuccessNote message={`Streak saved — ${result.xp_gained} XP added.`} />
        ) : null}
      </Panel>

      {/* Streak calendar heatmap — client-side visual of check-ins per day */}
      <Panel title="Activity calendar" subtitle="Fill in days by checking in. Darker = more activity this year.">
        <StreakCalendar />
      </Panel>

      {status.perks && status.perks.length > 0 ? (
        <Panel title="XP Perks">
          <p className="mod-panel-sub">Level up through daily check-ins and modules to unlock bonus XP perks.</p>
          <ErrorNote message={perkError} />
          <SuccessNote message={perkMessage} />
          <div className="mod-stack" style={{ marginTop: "0.75rem" }}>
            {status.perks.map((perk) => {
              const unlocked = status.level >= perk.level_required;
              const isClaiming = claimingId === perk.id;
              return (
                <div
                  key={perk.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                    padding: "0.65rem 0.75rem",
                    borderRadius: "0.5rem",
                    border: "1px solid var(--border, rgba(128,128,128,0.25))",
                  }}
                >
                  <div>
                    <p style={{ margin: 0, fontWeight: 600 }}>
                      {perk.title}{" "}
                      <span className="artifact-pill" style={{ marginLeft: "0.35rem" }}>
                        +{perk.xp_reward} XP
                      </span>
                    </p>
                    <p className="mod-panel-sub" style={{ margin: "0.15rem 0 0" }}>
                      {perk.description} (Requires Lv {perk.level_required})
                    </p>
                  </div>
                  <button
                    type="button"
                    className={perk.claimed ? "btn-outline" : "btn-primary"}
                    disabled={perk.claimed || !unlocked || isClaiming}
                    onClick={() => void handleClaimPerk(perk)}
                  >
                    {perk.claimed ? "Claimed ✓" : isClaiming ? "Claiming…" : unlocked ? "Claim" : `Lv ${perk.level_required}`}
                  </button>
                </div>
              );
            })}
          </div>
        </Panel>
      ) : null}

      <ShareBlock shareType="streak_card" refId={user.id} ownerId={user.id} label="Share streak card" />
    </div>
  );
}

/* ── Streak activity calendar (client-side heatmap) ────────────────────────── */

function StreakCalendar() {
  const [checkedDates, setCheckedDates] = useState<Set<string>>(new Set());
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Build the last 90 days.
  const days: Date[] = [];
  for (let i = 89; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    days.push(d);
  }

  // Seed from localStorage best-effort — real check-ins come from the backend status.
  useEffect(() => {
    try {
      const raw = localStorage.getItem("campusgear_streak_dates");
      if (raw) setCheckedDates(new Set(JSON.parse(raw)));
    } catch {
      // best-effort only
    }
  }, []);

  // Intensity buckets 0-4 (no data to darkest).
  const intensity = (date: Date): number => {
    const iso = date.toISOString().slice(0, 10);
    if (checkedDates.has(iso)) return 3;
    return 0;
  };

  const weekdayLabel = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short" });
  const monthLabel = (d: Date) => d.toLocaleDateString(undefined, { month: "short" });

  const cols = 14; // weeks
  const rows = 7;

  return (
    <div className="mod-streak-calendar">
      <div className="mod-streak-calendar-grid" style={{ gridTemplateColumns: `repeat(${cols}, 20px)` }}>
        {/* weekday labels */}
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="mod-streak-calendar-day-label" aria-hidden="true">
            {weekdayLabel(new Date(2024, 0, i + 1))}
          </div>
        ))}
        {/* day cells */}
        {days.map((d) => {
          const iso = d.toISOString().slice(0, 10);
          const level = intensity(d);
          const isToday = d.getTime() === today.getTime();
          const isMonthStart = d.getDate() === 1;
          return (
            <div
              key={iso}
              className={`mod-streak-calendar-day level-${level} ${isToday ? "today" : ""}`}
              title={`${iso} · ${level > 0 ? "checked in" : "no activity"}`}
            >
              {isMonthStart ? (
                <span className="mod-streak-calendar-month-label">{monthLabel(d)}</span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
