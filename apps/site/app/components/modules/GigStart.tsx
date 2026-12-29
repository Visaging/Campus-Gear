"use client";

// GigStart — turn a skill into a service profile and get starter gig ideas.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  createGigProfile,
  estimateGigRate,
  getGigs,
  toggleGigBookmark,
  type GigEstimateResult,
  type GigIdea,
  type GigProfile,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, lines, messageFrom, type ModuleViewProps } from "./_ui";

export default function GigStart({ token, user }: ModuleViewProps) {
  const [profiles, setProfiles] = useState<GigProfile[]>([]);
  const [ideas, setIdeas] = useState<GigIdea[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [skill, setSkill] = useState("");
  const [packages, setPackages] = useState("");
  const [pricing, setPricing] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [ideaQuery, setIdeaQuery] = useState("");
  const [ideaCategory, setIdeaCategory] = useState("all");
  const [shuffling, setShuffling] = useState(false);
  const [estCategory, setEstCategory] = useState("Web");
  const [estHours, setEstHours] = useState("4");
  const [estLevel, setEstLevel] = useState("intermediate");
  const [estimate, setEstimate] = useState<GigEstimateResult | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [bookmarkingId, setBookmarkingId] = useState<string | null>(null);

  const load = useCallback(async (opts?: { category?: string; q?: string; shuffle?: boolean }) => {
    if (opts?.shuffle) setShuffling(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await getGigs(token, opts);
      setProfiles(res.profiles);
      setIdeas(res.ideas);
    } catch (err) {
      setError(messageFrom(err, "Couldn't load GigStart."));
    } finally {
      setLoading(false);
      setShuffling(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleBookmark = useCallback(
    async (profileId: string) => {
      if (bookmarkingId) return;
      setBookmarkingId(profileId);
      try {
        const res = await toggleGigBookmark(token, profileId);
        setProfiles((prev) =>
          prev
            .map((p) => (p.id === res.profile_id ? { ...p, is_bookmarked: res.is_bookmarked } : p))
            .sort((a, b) => Number(Boolean(b.is_bookmarked)) - Number(Boolean(a.is_bookmarked))),
        );
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't toggle bookmark."));
      } finally {
        setBookmarkingId(null);
      }
    },
    [bookmarkingId, token],
  );

  const handleEstimate = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (estimating) return;
      const hours = Math.max(1, Number.parseFloat(estHours) || 1);
      setEstimating(true);
      try {
        setEstimate(await estimateGigRate(token, { category: estCategory, hours, experience: estLevel }));
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't estimate gig rate."));
      } finally {
        setEstimating(false);
      }
    },
    [estCategory, estHours, estLevel, estimating, token],
  );

  const handleCreate = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (saving) return;
      const cleanSkill = skill.trim();
      if (!cleanSkill) {
        setFormError("Enter the skill you want to offer.");
        return;
      }
      setSaving(true);
      setFormError(null);
      setNotice(null);
      try {
        const res = await createGigProfile(token, {
          skill: cleanSkill,
          packages: lines(packages),
          pricing: pricing.trim(),
        });
        setProfiles((prev) => [res.profile, ...prev]);
        setSkill("");
        setPackages("");
        setPricing("");
        setNotice(`Gig profile created for "${res.profile.skill}".`);
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't create your gig profile. Try again."));
      } finally {
        setSaving(false);
      }
    },
    [packages, pricing, saving, skill, token],
  );

  if (loading) return <Loading label="Loading GigStart…" />;

  if (error) {
    return (
      <Panel title="GigStart">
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
      <Panel title="Create a gig profile" subtitle="Package your skill into services with clear prices.">
        <form onSubmit={handleCreate} noValidate>
          <div className="field">
            <label className="field-label" htmlFor="gig-skill">
              Skill
            </label>
            <input
              id="gig-skill"
              className="input"
              type="text"
              placeholder="Skill — e.g. Poster design, Python tutoring"
              value={skill}
              onChange={(e) => setSkill(e.target.value)}
              maxLength={120}
              required
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="gig-packages">
              Packages
            </label>
            <textarea
              id="gig-packages"
              className="input"
              rows={3}
              placeholder={"Packages — one per line (e.g. 1 poster: ₹200)"}
              value={packages}
              onChange={(e) => setPackages(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="gig-pricing">
              Pricing note
            </label>
            <input
              id="gig-pricing"
              className="input"
              type="text"
              placeholder="Pricing note (optional) — e.g. ₹200–500 per task"
              value={pricing}
              onChange={(e) => setPricing(e.target.value)}
              maxLength={160}
            />
          </div>
          <div aria-live="polite">
            <ErrorNote message={formError} />
          </div>
          <div className="mod-actions">
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Saving…
                </>
              ) : (
                "Create gig profile"
              )}
            </button>
          </div>
          <SuccessNote message={notice} />
        </form>
      </Panel>

      <Panel title="Your gig profiles">
        {profiles.length === 0 ? (
          <EmptyBlock title="No gig profiles yet">
            <p>Add your first skill above to build a profile you can share.</p>
          </EmptyBlock>
        ) : (
          <ul className="mod-list">
            {profiles.map((profile) => (
              <li key={profile.id} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <h3 className="mod-item-title">
                    {profile.is_bookmarked ? "★ " : ""}
                    {profile.skill}
                  </h3>
                  <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
                    {profile.pricing ? <span className="badge">{profile.pricing}</span> : null}
                    <button
                      type="button"
                      className={profile.is_bookmarked ? "btn-primary" : "btn-ghost"}
                      aria-pressed={Boolean(profile.is_bookmarked)}
                      disabled={bookmarkingId === profile.id}
                      onClick={() => void handleToggleBookmark(profile.id)}
                    >
                      {profile.is_bookmarked ? "Saved ★" : "Save ☆"}
                    </button>
                  </div>
                </div>
                {profile.packages.length > 0 ? (
                  <ul className="artifact-bullets">
                    {profile.packages.map((pkg, index) => (
                      <li key={index}>{pkg}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Rate estimator" subtitle="Estimate fair student freelance pricing by category, hours, and level.">
        <form onSubmit={handleEstimate} noValidate>
          <div className="mod-field-row">
            <div className="field">
              <label className="field-label" htmlFor="est-cat">Category</label>
              <select id="est-cat" className="input" value={estCategory} onChange={(e) => setEstCategory(e.target.value)}>
                {["Web", "Design", "Tutoring", "Writing", "Video", "Data", "Social", "Automation"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="est-hours">Hours</label>
              <input id="est-hours" className="input" type="number" min={1} max={100} value={estHours} onChange={(e) => setEstHours(e.target.value)} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="est-lvl">Experience</label>
              <select id="est-lvl" className="input" value={estLevel} onChange={(e) => setEstLevel(e.target.value)}>
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="experienced">Experienced</option>
              </select>
            </div>
          </div>
          <div className="mod-actions">
            <button type="submit" className="btn-outline" disabled={estimating}>
              {estimating ? "Calculating…" : "Estimate rate"}
            </button>
          </div>
        </form>
        {estimate ? (
          <div className="mod-result" style={{ marginTop: "0.75rem" }}>
            <p className="mod-score-line">₹{Math.round(estimate.suggested_low)} – ₹{Math.round(estimate.suggested_high)}</p>
            <p className="mod-panel-sub">~₹{Math.round(estimate.hourly_rate)}/hr · {estimate.note}</p>
          </div>
        ) : null}
      </Panel>

      <Panel title="Gig ideas" subtitle="16+ starter services — search, filter by category, or shuffle.">
        <div className="mod-field-row" style={{ marginBottom: "0.75rem" }}>
          <input
            className="input"
            type="search"
            placeholder="Search skills or ideas…"
            value={ideaQuery}
            onChange={(e) => setIdeaQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void load({ category: ideaCategory, q: ideaQuery });
              }
            }}
          />
          <button
            type="button"
            className="btn-outline"
            onClick={() => void load({ category: ideaCategory, q: ideaQuery })}
          >
            Search
          </button>
          <select
            className="input"
            value={ideaCategory}
            onChange={(e) => {
              const next = e.target.value;
              setIdeaCategory(next);
              void load({ category: next, q: ideaQuery });
            }}
          >
            <option value="all">All categories</option>
            {["Design", "Web", "Tutoring", "Writing", "Video", "Data", "Social", "Automation"].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <button
            type="button"
            className="btn-outline"
            disabled={shuffling}
            onClick={() => void load({ category: ideaCategory, q: ideaQuery, shuffle: true })}
          >
            {shuffling ? "Shuffling…" : "↻ Shuffle ideas"}
          </button>
        </div>
        {ideas.length > 0 ? (
          <ul className="mod-list">
            {ideas.map((idea) => (
              <li key={`${idea.category}-${idea.title}`} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">{idea.title}</h3>
                    <p className="mod-panel-sub">
                      {idea.category} · {idea.price_range}
                    </p>
                  </div>
                </div>
                {idea.first_steps.length > 0 ? (
                  <ol className="mod-steps">
                    {idea.first_steps.map((step, index) => (
                      <li key={index}>{step}</li>
                    ))}
                  </ol>
                ) : null}
                {idea.platforms.length > 0 ? (
                  <div className="chip-row">
                    {idea.platforms.map((platform) => (
                      <span key={platform} className="badge">
                        {platform}
                      </span>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyBlock title="No matching gig ideas">
            <p>Try a different search term or reset the category filter.</p>
          </EmptyBlock>
        )}
      </Panel>

      {profiles.length > 0 ? (
        <ShareBlock shareType="gig_card" refId={profiles[0].id} ownerId={user.id} label="Share gig card" />
      ) : null}
    </div>
  );
}
