"use client";

// Opportunity Radar — matched internships, scholarships and events.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  applyOpportunity,
  getOpportunities,
  saveProfile,
  type OpportunitiesResponse,
  type OpportunityDto,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatDate, messageFrom, type ModuleViewProps } from "./_ui";

/** The API stores eligibility as a comma-separated string ("ALL", "CSE,IT,ECE"). */
function formatList(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "All";
  if (trimmed.toUpperCase() === "ALL") return "All";
  const parts = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "All";
}

/** Friendly label for an opportunity_type value ("open-source" -> "Open Source"). */
function typeLabel(value: string): string {
  const key = value.trim().toLowerCase();
  switch (key) {
    case "internship":
      return "Internship";
    case "hackathon":
      return "Hackathon";
    case "scholarship":
      return "Scholarship";
    case "fellowship":
      return "Fellowship";
    case "open-source":
      return "Open Source";
    case "competition":
      return "Competition";
    default:
      return key ? key.charAt(0).toUpperCase() + key.slice(1) : "Opportunity";
  }
}

export default function OpportunityRadar({ token, user }: ModuleViewProps) {
  const [data, setData] = useState<OpportunitiesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [form, setForm] = useState({ branch: "", year: "", semester: "", cgpa: "" });
  const [savedOnly, setSavedOnly] = useState(false);
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (opts?: { type?: string; refresh?: boolean }) => {
    if (opts?.refresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await getOpportunities(token, opts);
      setData(res);
      if (opts?.refresh) {
        const count = res.live_refreshed ?? 0;
        const sources = res.live_sources_ok ?? [];
        setNotice(
          count > 0
            ? `Refreshed ${count} live listing${count === 1 ? "" : "s"} from ${sources.join(", ")}.`
            : "Live sources unavailable right now — showing cached catalog.",
        );
      }
    } catch (err) {
      setError(messageFrom(err, "Couldn't load opportunities."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => {
    void load({ type: typeFilter });
  }, [load, typeFilter]);

  const startEdit = useCallback(() => {
    if (!data) return;
    const p = data.profile;
    setForm({
      branch: p.branch ?? "",
      year: p.year == null ? "" : String(p.year),
      semester: p.semester == null ? "" : String(p.semester),
      cgpa: p.cgpa == null ? "" : String(p.cgpa),
    });
    setProfileError(null);
    setEditing(true);
  }, [data]);

  const handleSaveProfile = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (savingProfile) return;
      setSavingProfile(true);
      setProfileError(null);
      setNotice(null);
      try {
        await saveProfile(token, {
          branch: form.branch.trim(),
          year: Number(form.year) || 0,
          semester: Number(form.semester) || 0,
          cgpa: Number(form.cgpa) || 0,
        });
        setEditing(false);
        await load();
        setNotice("Profile updated — your matches were refreshed.");
      } catch (err) {
        setProfileError(messageFrom(err, "Couldn't save your profile. Try again."));
      } finally {
        setSavingProfile(false);
      }
    },
    [form, load, savingProfile, token],
  );

  const handleApply = useCallback(
    async (opp: OpportunityDto) => {
      if (busyId) return;
      setBusyId(opp.id);
      setActionError(null);
      setNotice(null);
      try {
        const res = await applyOpportunity(token, opp.id, !opp.saved);
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            opportunities: prev.opportunities.map((o) =>
              o.id === res.opportunity_id ? { ...o, saved: res.saved } : o,
            ),
          };
        });
        setNotice(res.saved ? `Saved "${res.title}" to your list.` : `Removed "${res.title}" from your list.`);
      } catch (err) {
        setActionError(messageFrom(err, "Couldn't update that opportunity."));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, token],
  );

  if (loading) return <Loading label="Loading opportunities…" />;

  if (error || !data) {
    return (
      <Panel title="Opportunity Radar">
        <ErrorNote message={error ?? "Couldn't load opportunities."} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  const { profile, opportunities } = data;
  const profileIncomplete = !profile.branch || profile.year == null || profile.semester == null || profile.cgpa == null;
  const savedCount = opportunities.filter((opp) => opp.saved).length;
  const visible = savedOnly ? opportunities.filter((opp) => opp.saved) : opportunities;

  return (
    <div className="mod-stack">
      <Panel title="Your profile">
        <dl className="account-grid">
          <div className="account-row">
            <dt>Branch</dt>
            <dd>{profile.branch || "—"}</dd>
          </div>
          <div className="account-row">
            <dt>Year</dt>
            <dd>{profile.year || "—"}</dd>
          </div>
          <div className="account-row">
            <dt>Semester</dt>
            <dd>{profile.semester || "—"}</dd>
          </div>
          <div className="account-row">
            <dt>CGPA</dt>
            <dd>{profile.cgpa}</dd>
          </div>
        </dl>

        {profileIncomplete && !editing ? (
          <p className="profile-hint">
            Some academic details are missing — eligibility and match scores are computed from your branch, year and CGPA. Add them so the matches are accurate.
          </p>
        ) : null}

        <div className="mod-actions">
          <button
            type="button"
            className={editing ? "btn-ghost" : "btn-outline"}
            aria-expanded={editing}
            onClick={() => (editing ? setEditing(false) : startEdit())}
          >
            {editing ? "Close" : "Edit profile"}
          </button>
        </div>

        {editing ? (
          <form className="profile-form" onSubmit={handleSaveProfile} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="opp-branch">
                Branch
              </label>
              <input
                id="opp-branch"
                className="input"
                type="text"
                placeholder="e.g. CSE, IT, ECE"
                value={form.branch}
                onChange={(e) => setForm((prev) => ({ ...prev, branch: e.target.value }))}
                maxLength={60}
              />
            </div>
            <div className="profile-form-row">
              <div className="field">
                <label className="field-label" htmlFor="opp-year">
                  Year
                </label>
                <input
                  id="opp-year"
                  className="input"
                  type="number"
                  min={0}
                  max={6}
                  placeholder="1-6"
                  value={form.year}
                  onChange={(e) => setForm((prev) => ({ ...prev, year: e.target.value }))}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="opp-semester">
                  Semester
                </label>
                <input
                  id="opp-semester"
                  className="input"
                  type="number"
                  min={0}
                  max={12}
                  placeholder="1-12"
                  value={form.semester}
                  onChange={(e) => setForm((prev) => ({ ...prev, semester: e.target.value }))}
                />
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="opp-cgpa">
                CGPA
              </label>
              <input
                id="opp-cgpa"
                className="input"
                type="number"
                min={0}
                max={10}
                step={0.01}
                placeholder="e.g. 8.5"
                value={form.cgpa}
                onChange={(e) => setForm((prev) => ({ ...prev, cgpa: e.target.value }))}
              />
            </div>
            <ErrorNote message={profileError} />
            <div className="mod-actions">
              <button type="submit" className="btn-primary" disabled={savingProfile}>
                {savingProfile ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Saving…
                  </>
                ) : (
                  "Save profile"
                )}
              </button>
            </div>
          </form>
        ) : null}

        <SuccessNote message={notice} />
      </Panel>

      <ErrorNote message={actionError} />

      {opportunities.length > 0 || typeFilter !== "all" ? (
        <div className="mod-stack" style={{ gap: "0.5rem" }}>
          <div className="chip-toggle-row" role="group" aria-label="Filter by opportunity type">
            {[
              { id: "all", label: "All types" },
              { id: "internship", label: "Internships" },
              { id: "scholarship", label: "Scholarships" },
              { id: "hackathon", label: "Hackathons" },
              { id: "fellowship", label: "Fellowships" },
              { id: "open-source", label: "Open Source" },
              { id: "competition", label: "Competitions" },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                className={`chip-toggle${typeFilter === item.id ? " chip-toggle--active" : ""}`}
                aria-pressed={typeFilter === item.id}
                onClick={() => setTypeFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              className="btn-outline"
              disabled={refreshing}
              onClick={() => void load({ type: typeFilter, refresh: true })}
            >
              {refreshing ? "Refreshing…" : "↻ Refresh"}
            </button>
          </div>
          <div className="chip-toggle-row" role="group" aria-label="Filter saved opportunities">
            <button
              type="button"
              className={`chip-toggle${savedOnly ? "" : " chip-toggle--active"}`}
              aria-pressed={!savedOnly}
              onClick={() => setSavedOnly(false)}
            >
              All ({opportunities.length})
            </button>
            <button
              type="button"
              className={`chip-toggle${savedOnly ? " chip-toggle--active" : ""}`}
              aria-pressed={savedOnly}
              onClick={() => setSavedOnly(true)}
            >
              Saved ({savedCount})
            </button>
          </div>
        </div>
      ) : null}

      {opportunities.length === 0 ? (
        <Panel>
          <EmptyBlock icon="🎯" title="No opportunities yet">
            <p>The opportunity catalog will show up here once it is seeded.</p>
          </EmptyBlock>
        </Panel>
      ) : visible.length === 0 ? (
        <Panel>
          <EmptyBlock icon="⭐" title="Nothing saved yet">
            <p>Tap “Save to my list” on an opportunity and it will show up here.</p>
          </EmptyBlock>
        </Panel>
      ) : (
        <ul className="mod-list">
          {visible.map((opp) => {
            const busy = busyId === opp.id;
            return (
              <li key={opp.id} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">{opp.title}</h3>
                    <p className="mod-panel-sub">
                      {typeLabel(opp.opportunity_type)} · Match {Math.round(opp.match_score)}%
                    </p>
                  </div>
                  <span className={`artifact-pill ${opp.eligible ? "artifact-pill--ok" : ""}`}>
                    {opp.eligible ? "Eligible ✓" : "Not eligible"}
                  </span>
                  {opp.days_left !== null && opp.days_left >= 0 && opp.days_left <= 7 ? (
                    <span className="artifact-pill artifact-pill--urgent">
                      {opp.days_left === 0 ? "Closes today" : `Closes in ${opp.days_left}d`}
                    </span>
                  ) : null}
                </div>

                <p className="mod-item-desc">{opp.description}</p>

                <dl className="account-grid">
                  <div className="account-row">
                    <dt>Deadline</dt>
                    <dd>
                      {formatDate(opp.deadline)}{" "}
                      <span className="muted">
                        ({opp.days_left === null
                          ? "deadline unknown"
                          : opp.days_left < 0
                            ? "deadline passed"
                            : opp.days_left === 0
                              ? "closes today"
                              : `${opp.days_left} day${opp.days_left === 1 ? "" : "s"} left`})
                      </span>
                    </dd>
                  </div>
                  <div className="account-row">
                    <dt>Min CGPA</dt>
                    <dd>{opp.min_cgpa}</dd>
                  </div>
                  <div className="account-row">
                    <dt>Eligible branches</dt>
                    <dd>{formatList(opp.eligible_branches)}</dd>
                  </div>
                  <div className="account-row">
                    <dt>Eligible years</dt>
                    <dd>{formatList(opp.eligible_years)}</dd>
                  </div>
                </dl>

                <div className="mod-actions">
                  {opp.source_url ? (
                    <a className="btn-outline" href={opp.source_url} target="_blank" rel="noopener noreferrer">
                      View details
                    </a>
                  ) : null}
                  <button
                    type="button"
                    className={opp.saved ? "btn-ghost" : "btn-primary"}
                    aria-pressed={opp.saved}
                    onClick={() => void handleApply(opp)}
                    disabled={busy}
                  >
                    {busy ? (
                      <>
                        <span className="spinner" aria-hidden="true" /> {opp.saved ? "Removing…" : "Saving…"}
                      </>
                    ) : opp.saved ? (
                      "Saved ✓ (tap to remove)"
                    ) : (
                      "Save to my list"
                    )}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ShareBlock shareType="opp_list" refId={user.id} ownerId={user.id} label="Share opportunity list" />
    </div>
  );
}
