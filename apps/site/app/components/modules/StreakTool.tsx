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
  const nextLevelXp = status.xp + Math.max(0, status.xp_to_next_level);
  const baseXp = status.level <= 1 ? 0 : Math.max(0, nextLevelXp - 100);
  const span = Math.max(1, nextLevelXp - baseXp);
  const xpPct = Math.min(100, Math.max(0, Math.round(((status.xp - baseXp) / span) * 100)));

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

      {/* Streak calendar heatmap — filled days come from the backend check-in history */}
      <Panel title="Activity calendar" subtitle="Last 90 days — filled days are days you checked in.">
        <StreakCalendar checkinDates={status.checkin_dates ?? []} />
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

/* ── Streak activity calendar (backend check-in history) ───────────────────── */

function StreakCalendar({ checkinDates }: { checkinDates: string[] }) {
  // Check-in dates are recorded in UTC by the API, so the calendar grid uses
  // UTC day boundaries too — otherwise the highlighted cell can be off by one
  // for users whose local midnight differs from UTC midnight.
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const isoUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  // Build the last 90 days, oldest first.
  const days: number[] = [];
  for (let i = 89; i >= 0; i--) {
    days.push(todayUtc - i * 86400000);
  }

  const checkedDates = new Set(checkinDates.map((s) => s.slice(0, 10)));
  const checkedInWindow = days.filter((d) => checkedDates.has(isoUtc(d))).length;

  const weekdayLabel = (ms: number) =>
    new Date(ms).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });
  const weeks = 14; // 14 week columns × 7 rows = 98 slots, 90 filled

  return (
    <div className="mod-streak-calendar">
      <div
        className="mod-streak-calendar-grid"
        style={{ gridTemplateColumns: `auto repeat(${weeks}, 20px)` }}
      >
        {/* weekday labels — first column, one per row */}
        {days.slice(0, 7).map((d) => (
          <div key={`label-${new Date(d).getUTCDay()}`} className="mod-streak-calendar-day-label" aria-hidden="true">
            {weekdayLabel(d)}
          </div>
        ))}
        {/* day cells — chronological order fills each week column top to bottom */}
        {days.map((d) => {
          const iso = isoUtc(d);
          const checked = checkedDates.has(iso);
          const isToday = d === todayUtc;
          return (
            <div
              key={iso}
              className={`mod-streak-calendar-day level-${checked ? 3 : 0}${isToday ? " today" : ""}`}
              title={`${iso} · ${checked ? "checked in" : "no check-in"}`}
            />
          );
        })}
      </div>
      <p className="mod-panel-sub" style={{ marginTop: "0.5rem" }}>
        {checkedInWindow > 0
          ? `${checkedInWindow} check-in day${checkedInWindow === 1 ? "" : "s"} in the last 90 days.`
          : "No check-ins in the last 90 days yet."}
      </p>
    </div>
  );
}
