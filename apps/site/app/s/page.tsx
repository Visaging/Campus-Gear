"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchShare, type ShareResponse } from "@/lib/share";
import { ShareLayout } from "./components/ShareLayout";
import { ShareRenderer } from "./components/ShareRenderer";

type ShareState =
  | { status: "loading" }
  | { status: "ready"; share: ShareResponse }
  | { status: "missing" }
  | { status: "error"; message: string };

/**
 * Resolve the share slug from the browser URL.
 *
 * Cloudflare Pages rewrites `/s/*` to this static `/s/` shell (see
 * `public/_redirects`), and local dev rewrites `/s/:slug` here too, so the
 * browser address bar keeps the canonical `/s/<slug>` path.
 */
function slugFromLocation(): string | null {
  if (typeof window === "undefined") return null;

  const fromQuery = new URLSearchParams(window.location.search).get("slug");
  if (fromQuery) return fromQuery.trim() || null;

  const match = window.location.pathname.match(/\/s\/([^/]+)\/?$/);
  if (!match) return null;

  try {
    return decodeURIComponent(match[1]).trim() || null;
  } catch {
    return match[1].trim() || null;
  }
}

export default function SharePage() {
  const [state, setState] = useState<ShareState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    const slug = slugFromLocation();

    if (!slug) {
      setState({ status: "missing" });
      return;
    }

    fetchShare(slug)
      .then((share) => {
        if (!cancelled) setState({ status: "ready", share });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setState(message.includes("404") ? { status: "missing" } : { status: "error", message });
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === "loading") {
    return (
      <div className="share-layout">
        <p className="share-meta">Loading shared item…</p>
      </div>
    );
  }

  if (state.status === "missing") {
    return (
      <div className="not-found">
        <h1>Share not found</h1>
        <p>This link may have expired or the slug is incorrect.</p>
        <Link href="/" className="btn-primary">
          Back to Campus Gear
        </Link>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="not-found">
        <h1>Could not load share</h1>
        <p>{state.message}</p>
        <Link href="/" className="btn-primary">
          Back to Campus Gear
        </Link>
      </div>
    );
  }

  return (
    <ShareLayout share={state.share}>
      <ShareRenderer share={state.share} />
    </ShareLayout>
  );
}
