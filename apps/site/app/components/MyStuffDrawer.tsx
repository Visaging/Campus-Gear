"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getPortalSnapshot,
  getSprints,
  getStreak,
  listPyqCourses,
  type PortalSnapshotResponse,
  type PyqCourseSummary,
  type SprintDto,
  type StreakStatus,
} from "@/lib/api";

interface MyStuffDrawerProps {
  token: string;
  open: boolean;
  onClose: () => void;
  displayName: string;
}

const PINNED_KEY = "cg_pinned_pyq_courses";

export default function MyStuffDrawer({ token, open, onClose, displayName }: MyStuffDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [portal, setPortal] = useState<PortalSnapshotResponse | null>(null);
  const [streak, setStreak] = useState<StreakStatus | null>(null);
  const [sprints, setSprints] = useState<SprintDto[]>([]);
  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(PINNED_KEY);
      if (raw) setPinnedIds(JSON.parse(raw) as string[]);
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const togglePin = useCallback((id: string) => {
    setPinnedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        window.localStorage.setItem(PINNED_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!open || !token) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.allSettled([
      getPortalSnapshot(token),
      getStreak(token),
      getSprints(token),
      listPyqCourses(token),
    ])
      .then(([p, st, sp, pyq]) => {
        if (cancelled) return;
        if (p.status === "fulfilled") setPortal(p.value);
        if (st.status === "fulfilled") setStreak(st.value);
        if (sp.status === "fulfilled") setSprints(sp.value.sprints);
        if (pyq.status === "fulfilled") setCourses(pyq.value.courses);
        if (
          p.status === "rejected" &&
          st.status === "rejected" &&
          sp.status === "rejected" &&
          pyq.status === "rejected"
        ) {
          setError("Could not load your synced snapshot right now.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, token]);

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prevFocusRef.current?.focus();
    };
  }, [open, onClose]);

  if (!open || !mounted) return null;

  const activeSprint = sprints.find((s) => !s.is_completed) ?? sprints[0] ?? null;
  const sortedCourses = [...courses].sort((a, b) => {
    const ap = pinnedIds.includes(a.id) ? 0 : 1;
    const bp = pinnedIds.includes(b.id) ? 0 : 1;
    return ap - bp;
  });

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="My Stuff quick launch"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(5, 6, 15, 0.56)",
        display: "flex",
        justifyContent: "flex-end",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(420px, 94vw)",
          height: "100%",
          overflowY: "auto",
          background: "var(--bg)",
          color: "var(--text)",
          borderLeft: "2px solid var(--ink)",
          padding: "1.25rem",
          display: "flex",
          flexDirection: "column",
          gap: "1rem",
          boxShadow: "-6px 0 0 var(--ink)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "1.15rem" }}>My Stuff</h2>
            <p className="muted" style={{ margin: "0.15rem 0 0", fontSize: "0.85rem" }}>{displayName}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="btn-outline"
            onClick={onClose}
            aria-label="Close My Stuff drawer"
          >
            Close
          </button>
        </div>

        {loading ? <p className="muted" style={{ fontSize: "0.9rem" }}>Loading your snapshot…</p> : null}
        {error ? <p style={{ fontSize: "0.9rem", color: "var(--error)" }}>{error}</p> : null}

        <section className="card" style={{ padding: "0.85rem 1rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
            <strong style={{ fontSize: "0.95rem" }}>CUIMS Snapshot</strong>
            <span className="badge">{portal?.credential_health || portal?.account?.sync_status || "not synced"}</span>
          </div>
          <p style={{ margin: "0.4rem 0 0.6rem", fontSize: "0.85rem", opacity: 0.8 }}>
            {portal?.snapshots?.length
              ? `${portal.snapshots.length} synced record${portal.snapshots.length === 1 ? "" : "s"}`
              : "No snapshots synced yet."}
            {portal?.diff_summary ? ` · ${portal.diff_summary}` : ""}
          </p>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <Link href="/portal" className="btn-outline" onClick={onClose}>
              Open portal
            </Link>
            <Link href="/modules/portal-feeder" className="btn-outline" onClick={onClose}>
              PortalFeeder
            </Link>
          </div>
        </section>

        <section className="card" style={{ padding: "0.85rem 1rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
            <strong style={{ fontSize: "0.95rem" }}>Daily Streak</strong>
            {streak ? (
              <span className="badge">
                Lv {streak.level} · {streak.xp} XP
              </span>
            ) : null}
          </div>
          <p style={{ margin: "0.4rem 0 0.6rem", fontSize: "0.85rem", opacity: 0.8 }}>
            {streak
              ? `${streak.current_streak} day streak (best ${streak.best_streak}) · ${streak.freeze_tokens ?? 0} freeze${(streak.freeze_tokens ?? 0) === 1 ? "" : "s"} · ${(streak.xp_multiplier ?? 1).toFixed(2)}× XP`
              : "Check in daily to build XP and unlock perks."}
          </p>
          <Link href="/modules/streak" className="btn-outline" onClick={onClose}>
            Open Streak
          </Link>
        </section>

        <section className="card" style={{ padding: "0.85rem 1rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
            <strong style={{ fontSize: "0.95rem" }}>BuildSprint</strong>
            {activeSprint ? (
              <span className="badge">
                Day {activeSprint.day_completed}/{activeSprint.total_days}
              </span>
            ) : null}
          </div>
          <p style={{ margin: "0.4rem 0 0.6rem", fontSize: "0.85rem", opacity: 0.8 }}>
            {activeSprint
              ? `${activeSprint.challenge_name}${activeSprint.is_completed ? " (completed)" : ""}`
              : "No active sprint yet. Join one to log daily progress."}
          </p>
          <Link href="/modules/buildsprint" className="btn-outline" onClick={onClose}>
            Open BuildSprint
          </Link>
        </section>

        <section className="card" style={{ padding: "0.85rem 1rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", marginBottom: "0.5rem" }}>
            <strong style={{ fontSize: "0.95rem" }}>PYQ Courses</strong>
            <Link href="/modules/pyq-oracle" style={{ fontSize: "0.8rem" }} onClick={onClose}>
              View all →
            </Link>
          </div>
          {sortedCourses.length === 0 ? (
            <p style={{ margin: 0, fontSize: "0.85rem", opacity: 0.78 }}>
              No courses yet. Upload past papers inside PYQ Oracle.
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              {sortedCourses.slice(0, 6).map((course) => {
                const isPinned = pinnedIds.includes(course.id);
                return (
                  <li
                    key={course.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "0.5rem",
                      fontSize: "0.85rem",
                    }}
                  >
                    <Link
                      href={`/modules/pyq-oracle?course=${encodeURIComponent(course.id)}`}
                      onClick={onClose}
                      style={{ flex: 1, minWidth: 0, textDecoration: "none", color: "inherit" }}
                    >
                      <strong>{course.code || course.name}</strong>
                      <span style={{ opacity: 0.7 }}> · {course.papers} paper{course.papers === 1 ? "" : "s"}</span>
                    </Link>
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={() => togglePin(course.id)}
                      aria-label={isPinned ? `Unpin ${course.name}` : `Pin ${course.name}`}
                      style={{ padding: "0.18rem 0.45rem", fontSize: "0.75rem" }}
                    >
                      {isPinned ? "Pinned ★" : "Pin"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", paddingTop: "0.25rem" }}>
          <Link href="/modules/gapmap" className="btn-outline" onClick={onClose}>GapMap</Link>
          <Link href="/modules/first-resume" className="btn-outline" onClick={onClose}>FirstResume</Link>
          <Link href="/modules/opportunity-radar" className="btn-outline" onClick={onClose}>Radar</Link>
          <Link href="/modules/campuscal" className="btn-outline" onClick={onClose}>CampusCal</Link>
        </section>
      </div>
    </div>,
    document.body,
  );
}
