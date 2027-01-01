"use client";

import Link from "next/link";
import { FC, ReactNode, useEffect, useState } from "react";
import { ShareResponse, shareDisplayTitle, shareTypeLabel } from "@/lib/share";
import { payloadOf } from "@/lib/shareFormat";

interface ShareLayoutProps {
  share: ShareResponse;
  children: ReactNode;
}

export const ShareLayout: FC<ShareLayoutProps> = ({ share, children }) => {
  const [copied, setCopied] = useState(false);
  // window is unavailable during SSR/pre-render; resolve the origin after mount.
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // A legacy reference alone is not a published private artifact.
  const isPublic = share.share_type === "campus_map" || share.share_type === "cal_card";
  const payload = payloadOf(share);
  if (!isPublic && (!payload || Object.keys(payload).length === 0)) {
    return (
      <main className="not-found">
        <h1>Shared content unavailable</h1>
        <p>Older private links may need to be shared again by their owner.</p>
        <Link href="/" className="btn-primary">Back to Campus Gear</Link>
      </main>
    );
  }

  const shareUrl = origin ? `${origin}/s/${share.slug}` : `/s/${share.slug}`;
  const badge = shareTypeLabel(share.share_type).toUpperCase();
  const title = shareDisplayTitle(share);
  const ownerPrefix = share.owner_name ? `Shared by ${share.owner_name} · ` : "";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="share-layout">
      <header className="share-header">
        <div className="share-badge">{badge}</div>
        <h1 className="share-title">{title}</h1>
        <p className="share-meta">
          {ownerPrefix}
          {share.views} view{share.views !== 1 ? "s" : ""} • Slug: <code>{share.slug}</code>
        </p>
      </header>
      <main className="share-content">{children}</main>
      <footer className="share-footer">
        <button
          onClick={handleCopy}
          className="share-copy-btn"
          disabled={copied}
        >
          {copied ? "Copied!" : "Copy link"}
        </button>
        <a href={shareUrl} className="share-link" target="_blank" rel="noreferrer">
          Open link
        </a>
      </footer>
      <div className="share-make-own">
        <p className="share-make-own-text">
          Made with Campus Gear — your college companion.
        </p>
        <Link href="/portal-connect" className="btn-primary">
          Make your own
        </Link>
        <Link href="/" className="share-link">
          Campus Gear home
        </Link>
      </div>
    </div>
  );
};
