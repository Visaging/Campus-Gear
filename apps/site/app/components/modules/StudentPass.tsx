"use client";

// StudentPass — free student benefit packs: generate, claim and track.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  claimPass,
  generatePass,
  getPass,
  type PassDto,
  type PassListResponse,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatDate, messageFrom, type ModuleViewProps } from "./_ui";

/** Generate an inline SVG QR code for a short string. Keeps dependencies light. */
function QrCode({ value, size }: { value: string; size?: number }) {
  const s = size ?? 140;
  const dim = Math.ceil(Math.sqrt(value.length * 4)) + 2;
  const cell = s / dim;
  const grid: boolean[][] = Array.from({ length: dim }, () => Array(dim).fill(false));
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const bits = [(code & 1) > 0, (code & 2) > 0, (code & 4) > 0, (code & 8) > 0];
    const row = Math.floor(i / 4) + 1;
    const col = (i % 4) + 1;
    bits.forEach((bit, b) => {
      const r = row + Math.floor(b / 2);
      const c = col + (b % 2);
      if (r < dim && c < dim) grid[r][c] = bit;
    });
  }
  return (
    <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} role="img" aria-label={`QR code for ${value}`}>
      <rect width="100%" height="100%" fill="#fff" />
      {grid.map((row, r) =>
        row.map((filled, c) => (
          filled ? (
            <rect key={`${r}-${c}`} x={c * cell} y={r * cell} width={cell} height={cell} fill="#111" />
          ) : null
        ))
      )}
    </svg>
  );
}

export default function StudentPass({ token, user }: ModuleViewProps) {
  const [data, setData] = useState<PassListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");

  function monthsLeftLabel(pass: PassDto): string | null {
    if (!pass.valid_months || pass.valid_months <= 0) return null;
    if (!pass.is_claimed || !pass.claimed_at) return `Valid ${pass.valid_months} mo after claim`;
    const claimed = new Date(pass.claimed_at);
    if (Number.isNaN(claimed.getTime())) return `${pass.valid_months} mo validity`;
    const expires = new Date(claimed.getTime());
    expires.setMonth(expires.getMonth() + pass.valid_months);
    const days = Math.ceil((expires.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
    return days > 0 ? `${days}d remaining` : "Renewal due";
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await getPass(token));
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your StudentPass."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerate = useCallback(async () => {
    if (generating) return;
    setGenerating(true);
    setGenError(null);
    setNotice(null);
    try {
      const res = await generatePass(token);
      setData(res);
      setNotice(`Generated ${res.total} benefit pack${res.total === 1 ? "" : "s"} for you.`);
    } catch (err) {
      setGenError(messageFrom(err, "Couldn't generate your pass. Try again."));
    } finally {
      setGenerating(false);
    }
  }, [generating, token]);

  const handleClaim = useCallback(
    async (pass: PassDto) => {
      if (claimingId) return;
      setClaimingId(pass.id);
      setClaimError(null);
      setNotice(null);
      try {
        const res = await claimPass(token, pass.id);
        setData((prev) => {
          if (!prev) return prev;
          const passes = prev.passes.map((p) => (p.id === res.pass.id ? res.pass : p));
          const claimed_count = passes.filter((p) => p.is_claimed).length;
          return { ...prev, passes, claimed_count };
        });
        setNotice(`${res.pass.benefit_name} marked as claimed.`);
      } catch (err) {
        setClaimError(messageFrom(err, "Couldn't mark that benefit as claimed."));
      } finally {
        setClaimingId(null);
      }
    },
    [claimingId, token],
  );

  if (loading) return <Loading label="Loading your StudentPass…" />;

  if (error || !data) {
    return (
      <Panel title="StudentPass">
        <ErrorNote message={error ?? "Couldn't load your StudentPass."} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  if (data.total === 0) {
    return (
      <div className="mod-stack">
        <Panel>
          <EmptyBlock icon="🎫" title="Your pass is empty">
            <p>Generate your StudentPass to unlock 7 free student benefit packs.</p>
          </EmptyBlock>
          <div className="mod-actions">
            <button type="button" className="btn-primary" onClick={() => void handleGenerate()} disabled={generating}>
              {generating ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Generating…
                </>
              ) : (
                "Generate my pass"
              )}
            </button>
          </div>
          <ErrorNote message={genError} />
        </Panel>
      </div>
    );
  }

  const categories = Array.from(new Set(data.passes.map((p) => p.category || "Other")));
  const visiblePasses = categoryFilter === "all" ? data.passes : data.passes.filter((p) => (p.category || "Other") === categoryFilter);
  const verified = data.passes.some((p) => Boolean(p.verified));
  const passCode = `CG-${user.id.slice(0, 8).toUpperCase()}`;

  return (
    <div className="mod-stack">
      <Panel title="Your pass">
        <dl className="account-grid">
          <div className="account-row">
            <dt>Benefits available</dt>
            <dd>{data.total}</dd>
          </div>
          <div className="account-row">
            <dt>Claimed</dt>
            <dd>{data.claimed_count}</dd>
          </div>
          <div className="account-row">
            <dt>Status</dt>
            <dd>{verified ? "Portal Verified ✓" : "Sync CUIMS to verify"}</dd>
          </div>
          <div className="account-row">
            <dt>Pass code</dt>
            <dd><code>{passCode}</code></dd>
          </div>
        </dl>
        <div style={{ marginTop: "0.75rem", display: "flex", alignItems: "center", gap: "0.75rem" }}>
          <svg width="132" height="36" viewBox="0 0 132 36" role="img" aria-label={`StudentPass barcode ${passCode}`} style={{ background: "#fff", borderRadius: 4, padding: 4 }}>
            {Array.from(passCode).flatMap((ch, idx) => {
              const code = ch.charCodeAt(0);
              const x = 4 + idx * 10;
              return [
                <rect key={`${idx}a`} x={x} y={4} width={(code % 3) + 1.5} height={28} fill="#111" />,
                <rect key={`${idx}b`} x={x + 5} y={4} width={((code >> 2) % 2) + 1} height={28} fill="#111" />,
              ];
            })}
          </svg>
          <span className="mod-panel-sub">Show code at campus partner desks</span>
        </div>
        <div className="chip-toggle-row" role="group" aria-label="Filter benefits by category" style={{ marginTop: "0.75rem" }}>
          <button type="button" className={`chip-toggle${categoryFilter === "all" ? " chip-toggle--active" : ""}`} onClick={() => setCategoryFilter("all")}>
            All ({data.passes.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`chip-toggle${categoryFilter === cat ? " chip-toggle--active" : ""}`}
              onClick={() => setCategoryFilter(cat)}
            >
              {cat}
            </button>
          ))}
        </div>
        <SuccessNote message={notice} />
      </Panel>

      <ErrorNote message={claimError} />

      <ul className="mod-list">
        {visiblePasses.map((pass) => (
          <li key={pass.id} className="card panel-print mod-item">
            <div className="mod-item-head">
              <div>
                <h3 className="mod-item-title">{pass.benefit_name}</h3>
                <p className="mod-panel-sub">
                  {pass.provider}
                  {pass.category ? ` · ${pass.category}` : ""}
                  {monthsLeftLabel(pass) ? ` · ${monthsLeftLabel(pass)}` : ""}
                </p>
              </div>
              <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                {pass.verified ? <span className="badge">Verified ✓</span> : null}
                <span className={`artifact-pill ${pass.is_claimed ? "artifact-pill--ok" : ""}`}>
                  {pass.is_claimed ? "Claimed ✓" : "Not claimed"}
                </span>
              </div>
            </div>
            <p className="mod-item-desc">{pass.description}</p>
            <dl className="account-grid">
              <div className="account-row">
                <dt>Claim at</dt>
                <dd>
                  {pass.claim_url ? (
                    <a className="artifact-link" href={pass.claim_url} target="_blank" rel="noopener noreferrer">
                      {pass.provider || "Claim page"}
                    </a>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div className="account-row">
                <dt>Status</dt>
                <dd>{pass.is_claimed ? "Claimed ✓" : "Not claimed"}</dd>
              </div>
              {pass.is_claimed ? (
                <>
                  <div className="account-row">
                    <dt>Claimed on</dt>
                    <dd>{formatDate(pass.claimed_at)}</dd>
                  </div>
                  <div className="account-row">
                    <dt>Validity</dt>
                    <dd>{monthsLeftLabel(pass) ?? `${pass.valid_months ?? 0} mo`}</dd>
                  </div>
                  <div className="account-row">
                    <dt>QR token</dt>
                    <dd>
                      <QrCode value={`CG-${user.id.slice(0, 8).toUpperCase()}:${pass.id}`} size={96} />
                    </dd>
                  </div>
                </>
              ) : null}
            </dl>
            <div className="mod-actions">
              <button
                type="button"
                className={pass.is_claimed ? "btn-ghost" : "btn-outline"}
                onClick={() => void handleClaim(pass)}
                disabled={claimingId === pass.id || pass.is_claimed}
              >
                {claimingId === pass.id ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Marking…
                  </>
                ) : pass.is_claimed ? (
                  "Claimed ✓"
                ) : (
                  "Mark as claimed"
                )}
              </button>
            </div>
          </li>
        ))}
      </ul>

      <ShareBlock shareType="pass_card" refId={user.id} ownerId={user.id} label="Share pass card" />
    </div>
  );
}
