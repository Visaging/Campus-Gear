// apps/site/app/s/[slug]/components/renderers/ShareParts.tsx
// Shared building blocks for the public share renderers.

import Link from "next/link";
import { ReactNode } from "react";
import { ShareResponse, shareDisplayTitle } from "@/lib/share";

export function RendererShell({ kind, children }: { kind: string; children: ReactNode }) {
  return (
    <div className={`renderer ${kind}`}>
      <div className="renderer-card">{children}</div>
    </div>
  );
}

export function FallbackCard({ share, heading }: { share: ShareResponse; heading?: string }) {
  return (
    <RendererShell kind="fallback">
      <h2>{heading ?? shareDisplayTitle(share)}</h2>
      <p className="artifact-note">
        This share link is live, but the item behind it isn&apos;t available to preview right now.
      </p>
      <p className="artifact-actions">
        <Link href="/modules" className="artifact-link">
          Explore the toolkit →
        </Link>
      </p>
    </RendererShell>
  );
}

export function ArtifactMeta({ items }: { items: Array<string | null | undefined | false> }) {
  const clean = items.filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0
  );
  if (clean.length === 0) return null;
  return <p className="artifact-meta">{clean.join(" · ")}</p>;
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="artifact-stats">{children}</div>;
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="artifact-stat">
      <span className="artifact-stat-label">{label}</span>
      <span className="artifact-stat-value">{value}</span>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="artifact-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function ChipList({ items, label }: { items: string[]; label?: string }) {
  if (items.length === 0) return null;
  return (
    <ul className="artifact-chips" aria-label={label}>
      {items.map((item, index) => (
        <li key={`${item}-${index}`} className="artifact-chip">
          {item}
        </li>
      ))}
    </ul>
  );
}

export function BulletList({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="artifact-list">
      {items.map((item, index) => (
        <li key={`${item}-${index}`}>{item}</li>
      ))}
    </ul>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="artifact-note">{children}</p>;
}

export function Pill({
  children,
  tone,
}: {
  children: ReactNode;
  tone?: "accent" | "ok";
}) {
  return <span className={`artifact-pill${tone ? ` artifact-pill--${tone}` : ""}`}>{children}</span>;
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, Math.round((value / max) * 100))) : 0;
  return (
    <div
      className="artifact-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <span className="artifact-progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function ExternalLink({ href, children }: { href: unknown; children: ReactNode }) {
  const url = typeof href === "string" && /^https?:\/\//i.test(href.trim()) ? href.trim() : null;
  if (!url) return null;
  return (
    <a href={url} className="artifact-link" target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export function Row({ name, meta }: { name: ReactNode; meta?: ReactNode }) {
  return (
    <li className="artifact-row">
      <span className="artifact-row-name">{name}</span>
      {meta ? <span className="artifact-row-meta">{meta}</span> : null}
    </li>
  );
}
