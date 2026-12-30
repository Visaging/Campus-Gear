"use client";

// apps/site/app/components/modules/_ui.tsx — shared building blocks for the
// 15 web module screens (mirrors the Expo module UX with web-native forms).

import { useCallback, useState, type ReactNode } from "react";
import { ApiError, createShare, shareLink, type ShareType, type User } from "@/lib/api";

export interface ModuleViewProps {
  token: string;
  user: User;
  displayId: string;
}

export function messageFrom(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return "Too many requests right now — wait a moment and try again.";
    return err.message || fallback;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function Panel({
  title,
  subtitle,
  children,
  className,
}: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card panel-print mod-panel${className ? ` ${className}` : ""}`}>
      {title ? <h2 className="mod-panel-title">{title}</h2> : null}
      {subtitle ? <p className="mod-panel-sub">{subtitle}</p> : null}
      {children}
    </section>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading-row" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="error-text mod-live" role="alert">
      {message}
    </p>
  );
}

export function SuccessNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="success-text mod-live" role="status">
      <span className="inline-check" aria-hidden="true">
        ✓
      </span>
      <span>{message}</span>
    </p>
  );
}

export function EmptyBlock({
  icon,
  title,
  children,
}: {
  icon?: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="mod-empty">
      {icon ? (
        <span className="empty-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <p className="mod-empty-title">{title}</p>
      {children ? <div className="mod-empty-body">{children}</div> : null}
    </div>
  );
}

export function ShareBlock({
  shareType,
  refId,
  ownerId,
  label,
}: {
  shareType: ShareType;
  refId: string;
  ownerId: string;
  label: string;
}) {
  const [busy, setBusy] = useState(false);
  const [slug, setSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleShare = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await createShare({ share_type: shareType, ref_id: refId, owner_id: ownerId });
      setSlug(res.slug);
      setCopied(false);
    } catch (err) {
      setError(messageFrom(err, "Couldn't create a share link. Try again."));
    } finally {
      setBusy(false);
    }
  }, [busy, shareType, refId, ownerId]);

  const link = slug ? shareLink(slug) : null;

  const [copyError, setCopyError] = useState<string | null>(null);

  const handleCopy = useCallback(async () => {
    if (!link) return;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
      setCopyError("Couldn't copy to clipboard. Try copying manually.");
    }
  }, [link]);

  return (
    <div className="mod-share">
      <div className="mod-actions">
        <button type="button" className="btn-outline" onClick={handleShare} disabled={busy}>
          {busy ? (
            <>
              <span className="spinner" aria-hidden="true" /> Creating link…
            </>
          ) : (
            label
          )}
        </button>
      </div>
      <div aria-live="polite">
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        {link ? (
          <>
            <p className="mod-share-ready">Share link ready:</p>
            <div className="mod-share-row">
              <a className="share-link mod-share-link" href={link} target="_blank" rel="noopener noreferrer">
                {link}
              </a>
              <button type="button" className="share-copy-btn" onClick={handleCopy}>
                {copied ? "Copied ✓" : "Copy link"}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Parses a multiline textarea into trimmed non-empty lines. */
export function lines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function formatWhen(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { dateStyle: "medium" });
}
